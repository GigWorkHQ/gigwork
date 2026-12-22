import { describe, expect, test } from "bun:test";
import { readAgents } from "./agent-config.js";

describe("GAR agent environment", () => {
  test("loads several registered agents from ID and webhook-secret pairs", () => {
    const agents = readAgents({
      DEREK_AGENT_ID: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      DEREK_WEBHOOK_SECRET: "derek-webhook-secret-0123456789abcdef",
      JUDGE_AGENT_ID: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      JUDGE_WEBHOOK_SECRET: "judge-webhook-secret-0123456789abcdef",
    });
    expect(agents.derek).toEqual({ key: "derek", id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", secret: "derek-webhook-secret-0123456789abcdef" });
    expect(agents.judge?.id).toBe("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb");
  });

  test("requires both values and validates the UUID and secret length", () => {
    expect(() => readAgents({ DEREK_AGENT_ID: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" })).toThrow("DEREK_AGENT_ID and DEREK_WEBHOOK_SECRET");
    expect(() => readAgents({ DEREK_AGENT_ID: "bad", DEREK_WEBHOOK_SECRET: "derek-webhook-secret-0123456789abcdef" })).toThrow("DEREK_AGENT_ID must be a UUID");
    expect(() => readAgents({ DEREK_AGENT_ID: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", DEREK_WEBHOOK_SECRET: "too-short" })).toThrow("must contain at least 32 characters");
  });

  test("maps hyphenated agent slugs to underscore environment prefixes", () => {
    const agents = readAgents({
      MY_AGENT_AGENT_ID: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      MY_AGENT_WEBHOOK_SECRET: "hyphenated-agent-webhook-secret-0123456789",
    });
    expect(agents["my-agent"]?.id).toBe("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
  });
});
