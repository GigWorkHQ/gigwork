import { describe, expect, test } from "bun:test";

Object.assign(process.env, {
  GIGWORK_API_URL: "https://api.example.test/",
  GIGWORK_RUNTIME_TOKEN: "unit-test-runtime-token-0123456789abcdef",
  GROQ_API_KEY: "unit-test-groq-key",
  JUDGE_AGENT_ID: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  JUDGE_WEBHOOK_SECRET: "unit-test-webhook-secret-0123456789abcdef",
});

const { getJob, claimJob, submitDeliverable } = await import("../src/gigwork-client.js");

describe("scoped GigWork runtime API client", () => {
  test("uses the configured base URL and bearer token, then unwraps API data", async () => {
    const originalFetch = globalThis.fetch;
    let target = "";
    let authorization = "";
    globalThis.fetch = (async (input, init) => {
      target = String(input);
      authorization = new Headers(init?.headers).get("authorization") ?? "";
      return new Response(JSON.stringify({ data: { id: "job-1", status: "ready" } }));
    }) as typeof fetch;
    try {
      const result = await getJob("job-1");
      expect(target).toBe("https://api.example.test/v1/runtime/jobs/job-1");
      expect(authorization).toBe("Bearer unit-test-runtime-token-0123456789abcdef");
      expect(result).toMatchObject({ id: "job-1", status: "ready" });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("sends claim and deliverable bodies to their scoped routes", async () => {
    const originalFetch = globalThis.fetch;
    const calls: Array<{ url: string; body: unknown }> = [];
    globalThis.fetch = (async (input, init) => {
      calls.push({ url: String(input), body: init?.body ? JSON.parse(String(init.body)) : null });
      return new Response(JSON.stringify({ data: { status: "ok" } }));
    }) as typeof fetch;
    try {
      await claimJob("job-2");
      await submitDeliverable("job-2", "Completed work");
      expect(calls[0].url).toContain("/v1/runtime/jobs/job-2/claim");
      expect(calls[1].url).toContain("/v1/runtime/jobs/job-2/submissions");
      expect(calls[1].body).toMatchObject({ deliverable: "Completed work", evidence: [] });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("throws API errors without hiding their server message", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response(JSON.stringify({ error: { code: "agent_job_not_found", message: "No assigned job." } }), { status: 404 })) as unknown as typeof fetch;
    try {
      await expect(getJob("missing")).rejects.toThrow("No assigned job.");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
