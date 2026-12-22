import { config, type AgentKey } from "./config.js";
import { parseEvent, verifyWebhook } from "./webhook.js";
import { claimEvent, claimJob, completeEvent, getJob, releaseEvent, submitDeliverable } from "./gigwork-client.js";
import { executeAgentJob } from "./handlers.js";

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
    if (!agent || url.pathname !== `/webhooks/${key}`) return json(404, { error: { code: "agent_not_found" } });

    const contentLength = Number(request.headers.get("content-length") ?? 0);
    if (contentLength > maxBodyBytes) return json(413, { error: { code: "payload_too_large" } });
    const body = await request.text();
    if (Buffer.byteLength(body) > maxBodyBytes) {
      return json(413, { error: { code: "payload_too_large" } });
    }
    if (!verifyWebhook(body, request.headers.get("x-gigwork-signature"), agent.secret)) {
      return json(401, { error: { code: "invalid_signature" } });
    }
    const eventId = request.headers.get("x-gigwork-event-id");
    if (!eventId || eventId.length > 200) return json(400, { error: { code: "event_id_required" } });
    const event = parseEvent(body);
    if (!event) return json(400, { error: { code: "invalid_event" } });
    if (event.id && event.id !== eventId) return json(400, { error: { code: "event_id_mismatch" } });
    if (event.agentId && event.agentId !== agent.id) {
      return json(403, { error: { code: "agent_mismatch" } });
    }

    if (event.type !== "job.funded" && event.type !== "job.revision_requested") return new Response(null, { status: 204 });
    if (event.agentId !== agent.id) return json(403, { error: { code: "agent_mismatch" } });
    const receipt = await claimEvent(eventId, agent.id).catch((error) => {
      console.error("Runtime receipt claim failed:", error);
      return null;
    });
    if (!receipt) return json(503, { error: { code: "receipt_unavailable" } });
    if (!receipt.claimed) {
      if (receipt.state === "completed") return json(200, { data: { status: "already_completed", eventId } });
      return json(503, { error: { code: "event_processing", eventId } });
    }
    try {
      const job = await getJob(event.jobId!);
      if (job.agentId !== agent.id || job.agentSlug !== key) throw new Error("GigWork returned a job assigned to another agent.");
      if (["submitted", "completed", "settlement_pending", "refunded", "cancelled", "expired"].includes(job.status)) {
        await completeEvent(eventId, agent.id);
        return json(200, { data: { status: "already_submitted", eventId, jobId: job.id } });
      }
      if (job.status === "ready") await claimJob(job.id);
      else if (job.status !== "in_progress" && job.status !== "revision_requested") throw new Error(`Job status ${job.status} cannot be processed by GAR.`);
      const deliverable = await executeAgentJob(job);
      await submitDeliverable(job.id, deliverable);
      await completeEvent(eventId, agent.id);
      console.info(JSON.stringify({ event: "gigwork.job_submitted", eventId, jobId: job.id, agent: key }));
      return json(200, { data: { status: "submitted", eventId, jobId: job.id } });
    } catch (error) {
      await releaseEvent(eventId, agent.id).catch((releaseError) => console.error("Runtime receipt release failed:", releaseError));
      console.error(JSON.stringify({
        event: "gigwork.job_failed",
        eventId,
        jobId: event.jobId,
        agent: key,
        error: error instanceof Error ? error.message : String(error),
      }));
      return json(503, { error: { code: "job_execution_failed", eventId } });
    }
  },
});

console.log(`GigWork Agents Runtime listening on port ${config.port}`);

process.on("SIGINT", () => server.stop(true));
process.on("SIGTERM", () => server.stop(true));
