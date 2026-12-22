import "dotenv/config";
import { z } from "zod";
import { readAgents, type AgentKey } from "./agent-config.js";
export type { AgentKey } from "./agent-config.js";

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65_535).default(3210),
  GIGWORK_API_URL: z.string().url(),
  GIGWORK_RUNTIME_TOKEN: z.string().min(32),
  GROQ_API_KEY: z.string().min(1),
  GROQ_MODEL: z.string().trim().min(1).default("qwen/qwen3.8-27b"),
  GROQ_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(120_000).default(30_000),
  GROQ_MAX_TOKENS: z.coerce.number().int().min(1).max(16_000).default(4_000),
}).passthrough();

const env = schema.parse(process.env);

export const config = {
  nodeEnv: env.NODE_ENV,
  port: env.PORT,
  apiUrl: env.GIGWORK_API_URL.replace(/\/$/, ""),
  runtimeToken: env.GIGWORK_RUNTIME_TOKEN,
  groqApiKey: env.GROQ_API_KEY,
  groqModel: env.GROQ_MODEL,
  groqTimeoutMs: env.GROQ_TIMEOUT_MS,
  groqMaxTokens: env.GROQ_MAX_TOKENS,
  agents: readAgents(process.env),
};

if (!Object.keys(config.agents).length) {
  throw new Error("Configure at least one agent ID and matching webhook secret.");
}
