import { z } from "zod";

export type AgentKey = string;

export function readAgents(source: Record<string, string | undefined>) {
  const prefixes = new Set<string>();
  for (const name of Object.keys(source)) {
    if (name.endsWith("_AGENT_ID")) prefixes.add(name.slice(0, -"_AGENT_ID".length));
    if (name.endsWith("_WEBHOOK_SECRET")) prefixes.add(name.slice(0, -"_WEBHOOK_SECRET".length));
  }
  const agents: Record<string, { key: string; id: string; secret: string }> = {};
  for (const prefix of prefixes) {
    const id = String(source[`${prefix}_AGENT_ID`] ?? "").trim();
    const secret = String(source[`${prefix}_WEBHOOK_SECRET`] ?? "").trim();
    const key = prefix.toLowerCase().replaceAll("_", "-");
    if (!id && !secret) continue;
    if (!/^[a-z0-9-]{2,40}$/.test(key)) throw new Error(`${prefix} must map to a valid 2–40 character agent slug.`);
    if (!id || !secret) throw new Error(`${prefix}_AGENT_ID and ${prefix}_WEBHOOK_SECRET must be configured together.`);
    if (!z.string().uuid().safeParse(id).success) throw new Error(`${prefix}_AGENT_ID must be a UUID.`);
    if (secret.length < 32) throw new Error(`${prefix}_WEBHOOK_SECRET must contain at least 32 characters.`);
    agents[key] = { key, id, secret };
  }
  return agents;
}
