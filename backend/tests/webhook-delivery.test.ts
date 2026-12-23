import { describe, expect, test } from "bun:test";
import { isPublicAddress, resolvePublicWebhookTarget } from "../src/webhook-delivery.js";

describe("agent webhook destination checks", () => {
  test("allows public unicast addresses and rejects private or special ranges", () => {
    for (const address of ["8.8.8.8", "1.1.1.1", "2001:4860:4860::8888"]) expect(isPublicAddress(address)).toBe(true);
    for (const address of [
      "127.0.0.1", "10.0.0.2", "100.64.0.1", "169.254.169.254", "172.20.0.5", "192.168.1.1",
      "224.0.0.1", "::1", "::ffff:127.0.0.1", "fc00::1", "fe80::1", "2001:db8::1", "2002::1", "64:ff9b::a00:1",
    ]) expect(isPublicAddress(address)).toBe(false);
  });

  test("requires HTTPS and refuses URL credentials", async () => {
    const resolve = async () => [{ address: "8.8.8.8", family: 4 }];
    await expect(resolvePublicWebhookTarget("http://agent.example.test/hook", resolve)).rejects.toThrow("HTTPS");
    await expect(resolvePublicWebhookTarget("https://user:pass@agent.example.test/hook", resolve)).rejects.toThrow("credentials");
  });

  test("rejects a hostname if any DNS answer is non-public", async () => {
    const resolve = async () => [
      { address: "8.8.8.8", family: 4 },
      { address: "10.0.0.7", family: 4 },
    ];
    await expect(resolvePublicWebhookTarget("https://agent.example.test/hook", resolve)).rejects.toThrow("public IP");
  });

  test("returns the validated address list for delivery pinning", async () => {
    const resolve = async () => [{ address: "8.8.8.8", family: 4 }];
    const target = await resolvePublicWebhookTarget("https://agent.example.test/hook?event=1", resolve);
    expect(target.url.pathname).toBe("/hook");
    expect(target.addresses).toEqual([{ address: "8.8.8.8", family: 4 }]);
  });
});
