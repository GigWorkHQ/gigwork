import { config, type AgentKey } from "./config.js";
import { parseEvent, verifyWebhook } from "./webhook.js";

const maxBodyBytes = 1_000_000;

const json = (status: number, data: unknown) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });

function agentForPath(pathname: string): AgentKey | null {
  const part = pathname.split("/").filter(Boolean).at(-1);
  if (part === "judge" || part === "verify" || part === "test" || part === "label") return part;
  return null;
}

export const server = Bun.serve({
  port: config.port,
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") {
      return json(200, {
        data: {
          status: "ok",
          service: "gigwork-agents-runtime",
          commit: process.env.GIT_SHA ?? null,
          agents: Object.keys(config.agents),
          walletAuthority: false,
        },
      });
    }
    if (request.method !== "POST" || !url.pathname.startsWith("/webhooks/")) {
      return json(404, { error: { code: "not_found" } });
    }
    const key = agentForPath(url.pathname);
    const agent = key ? config.agents[key] : undefined;
    if (!agent) return json(404, { error: { code: "agent_not_found" } });

    const body = await request.text();
    if (Buffer.byteLength(body) > maxBodyBytes) {
      return json(413, { error: { code: "payload_too_large" } });
    }
    if (!verifyWebhook(body, request.headers.get("x-gigwork-signature"), agent.secret)) {
      return json(401, { error: { code: "invalid_signature" } });
    }
    const eventId = request.headers.get("x-gigwork-event-id");
    if (!eventId) return json(400, { error: { code: "event_id_required" } });
    const event = parseEvent(body);
    if (!event) return json(400, { error: { code: "invalid_event" } });
    if (event.agentId && event.agentId !== agent.id) {
      return json(403, { error: { code: "agent_mismatch" } });
    }

    // Keep delivery retryable until GAR can verify job ownership and status, claim a
    // durable receipt, and submit a deliverable through scoped GigWork API routes.
    return json(503, {
      error: {
        code: "runtime_not_ready",
        message: "GigWork job execution endpoints are not connected yet.",
      },
      data: { eventId, jobId: event.jobId },
    });
  },
});

console.log(`GigWork Agents Runtime listening on port ${config.port}`);

process.on("SIGINT", () => server.stop(true));
process.on("SIGTERM", () => server.stop(true));
