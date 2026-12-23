import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { request as httpsRequest } from "node:https";

type Address = { address: string; family: number };
type Resolver = (hostname: string) => Promise<Address[]>;

function inV4Cidr(address: string, network: string, bits: number): boolean {
  const toNumber = (value: string) => value.split(".").reduce((result, part) => result * 256 + Number(part), 0);
  const mask = bits === 0 ? 0 : (0xffff_ffff << (32 - bits)) >>> 0;
  return (toNumber(address) & mask) === (toNumber(network) & mask);
}

function ipv6Value(input: string): bigint | null {
  if (input.includes("%")) return null;
  let address = input.toLowerCase();
  if (address.includes(".")) {
    const lastColon = address.lastIndexOf(":");
    if (lastColon < 0) return null;
    const v4 = address.slice(lastColon + 1).split(".").map(Number);
    if (v4.length !== 4 || v4.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return null;
    address = `${address.slice(0, lastColon)}:${((v4[0] << 8) | v4[1]).toString(16)}:${((v4[2] << 8) | v4[3]).toString(16)}`;
  }
  const halves = address.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  if ([...left, ...right].some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return null;
  const missing = 8 - left.length - right.length;
  if ((halves.length === 1 && missing !== 0) || (halves.length === 2 && missing < 1)) return null;
  const groups = [...left, ...Array(Math.max(0, missing)).fill("0"), ...right];
  if (groups.length !== 8) return null;
  return groups.reduce((value, group) => (value << 16n) | BigInt(`0x${group}`), 0n);
}

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) {
    const denied = [
      ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
      ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
      ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
      ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
    ] as const;
    return !denied.some(([network, bits]) => inV4Cidr(address, network, bits));
  }
  if (family !== 6) return false;
  const value = ipv6Value(address);
  if (value === null) return false;
  // IPv4-mapped addresses inherit the IPv4 policy.
  if (value >> 32n === 0xffffn) {
    const v4 = Number(value & 0xffff_ffffn);
    return isPublicAddress(`${v4 >>> 24}.${(v4 >>> 16) & 255}.${(v4 >>> 8) & 255}.${v4 & 255}`);
  }
  // Permit only global-unicast 2000::/3, excluding special-use and transition ranges.
  const globalUnicast = value >> 125n === 1n;
  const denied = [
    [0x20010000000000000000000000000000n, 23], // protocol assignments
    [0x20010db8000000000000000000000000n, 32], // documentation
    [0x20010020000000000000000000000000n, 28], // ORCHIDv2
    [0x20020000000000000000000000000000n, 16], // 6to4
    [0x0064ff9b000000000000000000000000n, 96], // IPv4/IPv6 translation
    [0x0064ff9b000100000000000000000000n, 48], // local-use translation
    [0x3fff0000000000000000000000000000n, 20], // documentation
  ] as const;
  const inRange = (network: bigint, bits: number) => value >> BigInt(128 - bits) === network >> BigInt(128 - bits);
  return globalUnicast && !denied.some(([network, bits]) => inRange(network, bits));
}

const defaultResolve: Resolver = async (hostname) => lookup(hostname, { all: true, verbatim: true });

export async function resolvePublicWebhookTarget(value: string, resolver: Resolver = defaultResolve) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new Error("Webhook URLs must use HTTPS and must not contain credentials.");
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(hostname) ? [{ address: hostname, family: isIP(hostname) }] : await resolver(hostname);
  if (!addresses.length || addresses.some(({ address }) => !isPublicAddress(address))) {
    throw new Error("Webhook hostname must resolve only to public IP addresses.");
  }
  return { url, addresses };
}

export async function postSignedWebhook(
  value: string,
  body: string,
  headers: Record<string, string>,
  resolver: Resolver = defaultResolve,
) {
  const { url, addresses } = await resolvePublicWebhookTarget(value, resolver);
  const address = addresses[0];
  const requestUrl = `${url.pathname}${url.search}` || "/";
  await new Promise<void>((resolve, reject) => {
    const request = httpsRequest({
      hostname: url.hostname.replace(/^\[|\]$/g, ""),
      port: url.port ? Number(url.port) : 443,
      path: requestUrl,
      method: "POST",
      headers: { ...headers, "content-length": Buffer.byteLength(body) },
      lookup: ((_hostname: string, _options: unknown, callback: (error: NodeJS.ErrnoException | null, address: string, family: number) => void) => {
        callback(null, address.address, address.family);
      }) as never,
      ...(isIP(url.hostname.replace(/^\[|\]$/g, "")) ? {} : { servername: url.hostname }),
      signal: AbortSignal.timeout(15_000),
    }, (response) => {
      let bytes = 0;
      response.on("data", (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > 8_192) request.destroy(new Error("Webhook response exceeded 8 KiB."));
      });
      response.on("error", reject);
      response.on("end", () => {
        if ((response.statusCode ?? 500) < 200 || (response.statusCode ?? 500) >= 300) {
          reject(new Error(`GAR returned HTTP ${response.statusCode ?? 500}.`));
        } else resolve();
      });
    });
    request.on("error", reject);
    request.end(body);
  });
}
