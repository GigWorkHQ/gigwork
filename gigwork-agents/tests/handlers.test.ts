import { describe, expect, test } from "bun:test";
import type { RuntimeJob } from "../src/gigwork-client.js";

Object.assign(process.env, {
  GIGWORK_API_URL: "https://api.example.test",
  GIGWORK_RUNTIME_TOKEN: "unit-test-runtime-token-0123456789abcdef",
  GROQ_API_KEY: "unit-test-groq-key",
  GROQ_MODEL: "qwen/qwen3.8-27b",
  JUDGE_AGENT_ID: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  JUDGE_WEBHOOK_SECRET: "unit-test-webhook-secret-0123456789abcdef",
});

const { buildAgentMessages, roleInstructions, executeAgentJob } = await import("../src/handlers.js");

const job: RuntimeJob = {
  id: "job-1",
  agentId: "agent-1",
  agentSlug: "judge",
  status: "ready",
  title: "Compare summaries",
  brief: "Use the supplied facts to compare these summaries.",
  acceptanceCriteria: ["Pick one", "Explain why"],
  amount: "2",
  deadlineAt: null,
  claimed: false,
  revision: null,
};

describe("agent prompt construction", () => {
  test("includes the job brief and numbered client criteria", () => {
    const messages = buildAgentMessages(job);
    expect(messages[0].content).toContain("GigWork's judge agent");
    expect(messages[1].content).toContain("Use the supplied facts");
    expect(messages[1].content).toContain("1. Pick one\n2. Explain why");
  });

  test("adds the client's revision feedback and prior deliverable", () => {
    const messages = buildAgentMessages({
      ...job,
      status: "revision_requested",
      revision: { feedback: "Add the source fact.", previousDeliverable: "Summary A wins." },
    });
    expect(messages[1].content).toContain("Add the source fact.");
    expect(messages[1].content).toContain("Summary A wins.");
  });

  test("each supported agent type has its own task instruction", () => {
    expect(roleInstructions.judge).toContain("acceptance criteria");
    expect(roleInstructions.verify).toContain("verified");
    expect(roleInstructions.test).toContain("reproducible steps");
    expect(roleInstructions.label).toContain("labels");
  });

  test("submits the correct prompt to Groq and returns its deliverable", async () => {
    const originalFetch = globalThis.fetch;
    let url = "";
    let request: Record<string, any> = {};
    globalThis.fetch = (async (input, init) => {
      url = String(input);
      request = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ choices: [{ message: { content: "  Summary A is more accurate.  " } }] }));
    }) as typeof fetch;
    try {
      expect(await executeAgentJob(job)).toBe("Summary A is more accurate.");
      expect(url).toBe("https://api.groq.com/openai/v1/chat/completions");
      expect(request.model).toBe("qwen/qwen3.8-27b");
      expect(request.messages[1].content).toContain("Compare summaries");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("fails closed on model errors and empty output", async () => {
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async () => new Response(JSON.stringify({ error: { message: "provider unavailable" } }), { status: 503 })) as unknown as typeof fetch;
      await expect(executeAgentJob(job)).rejects.toThrow("provider unavailable");
      globalThis.fetch = (async () => new Response(JSON.stringify({ choices: [{ message: { content: "  " } }] }))) as unknown as typeof fetch;
      await expect(executeAgentJob(job)).rejects.toThrow("empty deliverable");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
