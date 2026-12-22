import { createHmac } from "node:crypto";
import { describe, expect, test } from "bun:test";
import { parseEvent, verifyWebhook } from "../src/webhook.js";

describe("GigWork webhook verification", () => {
  const secret = "test-webhook-secret-0123456789abcdef";
  const body = JSON.stringify({ type: "job.funded", jobId: "job-1", agentId: "agent-1" });
  const signature = `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

  test("accepts a valid raw-body HMAC", () => {
    expect(verifyWebhook(body, signature, secret)).toBe(true);
  });

  test("rejects missing, malformed, tampered, or wrong-secret signatures", () => {
    expect(verifyWebhook(body, null, secret)).toBe(false);
    expect(verifyWebhook(body, "sha256=xyz", secret)).toBe(false);
    expect(verifyWebhook(`${body} `, signature, secret)).toBe(false);
    expect(verifyWebhook(body, signature, `${secret}-wrong`)).toBe(false);
  });
});

describe("webhook event parsing", () => {
  test("accepts an event with a string type and job ID", () => {
    expect(parseEvent(JSON.stringify({ type: "job.funded", jobId: "job-1", agentId: "agent-1" })))
      .toMatchObject({ type: "job.funded", jobId: "job-1" });
  });

  test("rejects malformed JSON and incomplete or non-object payloads", () => {
    for (const body of ["{", "null", "[]", JSON.stringify({ jobId: "job-1" }), JSON.stringify({ type: "job.funded" })])
      expect(parseEvent(body)).toBeNull();
  });
});
