import { createHmac, timingSafeEqual } from "node:crypto";

export function verifyWebhook(body: string, signature: string | null, secret: string) {
  if (!signature?.startsWith("sha256=")) return false;
  const received = Buffer.from(signature.slice("sha256=".length), "hex");
  const expected = createHmac("sha256", secret).update(body).digest();
  return received.length === expected.length && timingSafeEqual(received, expected);
}

export type GigWorkEvent = {
  id?: string;
  type?: string;
  jobId?: string;
  agentId?: string;
  [key: string]: unknown;
};

export function parseEvent(body: string): GigWorkEvent | null {
  try {
    const event: unknown = JSON.parse(body);
    if (!event || typeof event !== "object" || Array.isArray(event)) return null;
    const value = event as Record<string, unknown>;
    if (typeof value.type !== "string" || typeof value.jobId !== "string") return null;
    return value as GigWorkEvent;
  } catch {
    return null;
  }
}
