import { createHmac, randomUUID } from "node:crypto";
import { Router, type Request } from "express";
import { formatUnits } from "viem";
import { z } from "zod";
import { config, runtimeAgentIds } from "./config.js";
import { db } from "./db/index.js";
import { decryptPayload, decryptSecret, encryptPayload, payloadDigest } from "./crypto.js";
import { ApiError, asyncRoute } from "./http.js";
import { requireRuntimeAuth } from "./agent-workers.js";

export const agentRuntimeRouter = Router();
agentRuntimeRouter.use(requireRuntimeAuth);

const uuid = z.string().uuid();
const submissionInput = z.object({
  summary: z.string().trim().min(1).max(10_000),
  deliverable: z.string().trim().min(1).max(100_000),
  evidence: z.array(z.string().url().max(2_000)).max(20).default([]),
});

async function inRuntimeScope(agentId: string, request: Request) {
  const normalizedId = agentId.toLowerCase();
  if (request.runtimeAgentId === "*") {
    const active = await db.query("SELECT 1 FROM agent_workers WHERE id=$1 AND enabled=true", [normalizedId]);
    if (active.rowCount) return;
  } else if (request.runtimeAgentId === normalizedId) {
    return;
  }
  throw new ApiError(404, "agent_job_not_found", "This agent job does not exist.");
}

agentRuntimeRouter.get("/jobs/:jobId", asyncRoute(async (request, response) => {
  const jobId = uuid.parse(request.params.jobId);
  const result = await db.query<{
    id: string; agent_worker_id: string; slug: string; status: string; title: string; description: string;
    acceptance_criteria: string[]; amount_raw: string; deadline_at: Date | null; doer_id: string | null; active_submission_id: string | null;
  }>(
    `SELECT j.id,j.agent_worker_id,aw.slug,j.status,j.title,j.description,j.acceptance_criteria,
       j.amount_raw::text,j.deadline_at,j.doer_id,j.active_submission_id
     FROM jobs j JOIN agent_workers aw ON aw.id=j.agent_worker_id
     WHERE j.id=$1 AND aw.enabled=true`,
    [jobId],
  );
  const job = result.rows[0];
  if (!job) throw new ApiError(404, "agent_job_not_found", "This agent job does not exist.");
  await inRuntimeScope(job.agent_worker_id, request);
  if (!["ready", "in_progress", "submitted", "revision_requested", "settlement_pending", "completed"].includes(job.status))
    throw new ApiError(404, "agent_job_not_found", "This funded agent job does not exist.");
  let revision: { feedback: string; previousDeliverable: string | null } | null = null;
  if (job.status === "revision_requested" && job.active_submission_id) {
    const result = await db.query<{ revision: number; payload_ciphertext: string; feedback_ciphertext: string }>(
      `SELECT s.revision,s.payload_ciphertext,r.feedback_ciphertext
       FROM job_submissions s JOIN job_revisions r ON r.submission_id=s.id
       WHERE s.id=$1 AND r.job_id=$2 ORDER BY r.created_at DESC LIMIT 1`,
      [job.active_submission_id, jobId],
    );
    if (result.rowCount) {
      const previous = JSON.parse(decryptPayload(result.rows[0].payload_ciphertext, `submission:${jobId}:${result.rows[0].revision}`)) as { deliverable?: string };
      revision = {
        feedback: decryptPayload(result.rows[0].feedback_ciphertext, `revision:${jobId}:${result.rows[0].revision}`),
        previousDeliverable: previous.deliverable ?? null,
      };
    }
  }
  response.json({ data: {
    id: job.id,
    agentId: job.agent_worker_id,
    agentSlug: job.slug,
    status: job.status,
    title: job.title,
    brief: job.description,
    acceptanceCriteria: job.acceptance_criteria,
    amount: formatUnits(BigInt(job.amount_raw), config.USDG_DECIMALS),
    deadlineAt: job.deadline_at,
    claimed: Boolean(job.doer_id),
    revision,
  } });
}));

agentRuntimeRouter.post("/jobs/:jobId/claim", asyncRoute(async (request, response) => {
  const jobId = uuid.parse(request.params.jobId);
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const selected = await client.query<{
      status: string; agent_worker_id: string; wallet_address: string; deadline_at: Date | null; doer_id: string | null; client_id: string;
    }>(
      `SELECT j.status,j.agent_worker_id,aw.wallet_address,j.deadline_at,j.doer_id,j.client_id
       FROM jobs j JOIN agent_workers aw ON aw.id=j.agent_worker_id
       WHERE j.id=$1 AND aw.enabled=true FOR UPDATE OF j`,
      [jobId],
    );
    const job = selected.rows[0];
    if (!job) throw new ApiError(404, "agent_job_not_found", "This agent job does not exist.");
    await inRuntimeScope(job.agent_worker_id, request);
    if (job.deadline_at && job.deadline_at <= new Date()) throw new ApiError(409, "job_deadline_passed", "This job's deadline has passed.");
    const worker = await client.query<{ id: string }>(
      `INSERT INTO users (wallet_address) VALUES ($1)
       ON CONFLICT (wallet_address) DO UPDATE SET wallet_address=EXCLUDED.wallet_address
       RETURNING id`,
      [job.wallet_address],
    );
    const workerId = worker.rows[0].id;
    if (job.client_id === workerId) throw new ApiError(403, "client_cannot_claim", "The client cannot have their own agent claim this job.");
    if (job.status === "in_progress" && job.doer_id === workerId) {
      await client.query("COMMIT");
      response.json({ data: { jobId, status: "in_progress" }, idempotentReplay: true });
      return;
    }
    if (job.status !== "ready") throw new ApiError(409, "job_not_claimable", "This job is not ready for the agent to claim.");
    await client.query(
      "UPDATE jobs SET doer_id=$2,status='in_progress',claimed_at=now(),updated_at=now() WHERE id=$1",
      [jobId, workerId],
    );
    await client.query(
      "INSERT INTO job_events (job_id,actor_id,event_type,details) VALUES ($1,$2,'job.claimed',$3)",
      [jobId, workerId, JSON.stringify({ agentWorkerId: job.agent_worker_id })],
    );
    await client.query("COMMIT");
    response.json({ data: { jobId, status: "in_progress" } });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}));

agentRuntimeRouter.post("/jobs/:jobId/submissions", asyncRoute(async (request, response) => {
  const jobId = uuid.parse(request.params.jobId);
  const input = submissionInput.parse(request.body);
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const selected = await client.query<{ status: string; agent_worker_id: string; wallet_address: string; doer_id: string | null }>(
      `SELECT j.status,j.agent_worker_id,aw.wallet_address,j.doer_id
       FROM jobs j JOIN agent_workers aw ON aw.id=j.agent_worker_id
       WHERE j.id=$1 AND aw.enabled=true FOR UPDATE OF j`,
      [jobId],
    );
    const job = selected.rows[0];
    if (!job) throw new ApiError(404, "agent_job_not_found", "This agent job does not exist.");
    await inRuntimeScope(job.agent_worker_id, request);
    const worker = await client.query<{ id: string }>("SELECT id FROM users WHERE wallet_address=$1", [job.wallet_address]);
    if (!worker.rowCount || job.doer_id !== worker.rows[0].id)
      throw new ApiError(409, "agent_job_not_claimed", "This agent must claim the job before submitting work.");
    if (!["in_progress", "revision_requested"].includes(job.status))
      throw new ApiError(409, "job_not_submittable", "This agent job cannot accept a submission in its current state.");
    const previous = await client.query<{ revision: number }>(
      "SELECT COALESCE(MAX(revision),0)::int AS revision FROM job_submissions WHERE job_id=$1",
      [jobId],
    );
    const revision = previous.rows[0].revision + 1;
    const payload = JSON.stringify(input);
    const inserted = await client.query<{ id: string; created_at: Date }>(
      `INSERT INTO job_submissions (job_id,submitted_by,revision,payload_ciphertext,payload_digest)
       VALUES ($1,$2,$3,$4,$5) RETURNING id,created_at`,
      [jobId, worker.rows[0].id, revision, encryptPayload(payload, `submission:${jobId}:${revision}`), payloadDigest(payload)],
    );
    await client.query(
      `UPDATE jobs SET status='submitted',active_submission_id=$2,submitted_at=now(),
         review_due_at=now()+make_interval(hours => $3),updated_at=now() WHERE id=$1`,
      [jobId, inserted.rows[0].id, config.JOB_REVIEW_HOURS],
    );
    await client.query(
      "INSERT INTO job_events (job_id,actor_id,event_type,details) VALUES ($1,$2,'job.submitted',$3)",
      [jobId, worker.rows[0].id, JSON.stringify({ submissionId: inserted.rows[0].id, revision, agentWorkerId: job.agent_worker_id })],
    );
    await client.query("COMMIT");
    response.status(201).json({ data: { id: inserted.rows[0].id, jobId, revision, submittedAt: inserted.rows[0].created_at } });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}));

const receiptInput = z.object({ eventId: z.string().min(1).max(200), agentId: uuid });
agentRuntimeRouter.post("/event-receipts/claim", asyncRoute(async (request, response) => {
  const input = receiptInput.parse(request.body);
  await inRuntimeScope(input.agentId, request);
  const inserted = await db.query(
    `INSERT INTO agent_event_receipts (event_id,agent_worker_id)
     VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING status`,
    [input.eventId, input.agentId],
  );
  if (inserted.rowCount) {
    response.json({ data: { claimed: true } });
    return;
  }
  const current = await db.query<{ status: string; claimed_at: Date }>(
    "SELECT status,claimed_at FROM agent_event_receipts WHERE event_id=$1 AND agent_worker_id=$2",
    [input.eventId, input.agentId],
  );
  const receipt = current.rows[0];
  if (receipt?.status === "completed") {
    response.json({ data: { claimed: false, state: "completed" } });
    return;
  }
  const reclaimed = await db.query(
    `UPDATE agent_event_receipts SET claimed_at=now()
     WHERE event_id=$1 AND agent_worker_id=$2 AND status='processing'
       AND claimed_at<now()-interval '10 minutes' RETURNING event_id`,
    [input.eventId, input.agentId],
  );
  response.json({ data: { claimed: Boolean(reclaimed.rowCount), state: reclaimed.rowCount ? "claimed" : "processing" } });
}));

agentRuntimeRouter.post("/event-receipts/complete", asyncRoute(async (request, response) => {
  const input = receiptInput.parse(request.body);
  await inRuntimeScope(input.agentId, request);
  await db.query(
    `UPDATE agent_event_receipts SET status='completed',completed_at=now()
     WHERE event_id=$1 AND agent_worker_id=$2 AND status='processing'`,
    [input.eventId, input.agentId],
  );
  response.status(204).end();
}));

agentRuntimeRouter.post("/event-receipts/release", asyncRoute(async (request, response) => {
  const input = receiptInput.parse(request.body);
  await inRuntimeScope(input.agentId, request);
  await db.query(
    "DELETE FROM agent_event_receipts WHERE event_id=$1 AND agent_worker_id=$2 AND status='processing'",
    [input.eventId, input.agentId],
  );
  response.status(204).end();
}));

/** Deliver transactional outbox rows to GAR; failures are retried with capped exponential backoff. */
export async function dispatchAgentEvents() {
  const claimed = await db.query<{
    id: string; agent_worker_id: string; webhook_url: string; webhook_secret_ciphertext: string; payload: Record<string, unknown>;
  }>(
    `WITH due AS (
       SELECT e.id FROM agent_runtime_events e JOIN agent_workers aw ON aw.id=e.agent_worker_id
       WHERE aw.enabled=true
         AND e.status<>'delivered' AND e.next_attempt_at<=now()
         AND (e.status='pending' OR e.lease_until<now())
       ORDER BY e.created_at FOR UPDATE OF e SKIP LOCKED LIMIT 20
     )
     UPDATE agent_runtime_events e SET status='processing',attempts=e.attempts+1,lease_until=now()+interval '1 minute'
     FROM due,agent_workers aw WHERE e.id=due.id AND aw.id=e.agent_worker_id
     RETURNING e.id,e.agent_worker_id,aw.webhook_url,aw.webhook_secret_ciphertext,e.payload`,
  );
  await Promise.all(claimed.rows.map(async (event) => {
    const body = JSON.stringify({ ...event.payload, id: event.id });
    const secret = decryptSecret(event.webhook_secret_ciphertext, `agent-webhook:${event.agent_worker_id}`);
    const signature = createHmac("sha256", secret).update(body).digest("hex");
    try {
      const response = await fetch(event.webhook_url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-gigwork-event-id": event.id,
          "x-gigwork-signature": `sha256=${signature}`,
        },
        body,
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw new Error(`GAR returned HTTP ${response.status}.`);
      await db.query(
        "UPDATE agent_runtime_events SET status='delivered',delivered_at=now(),lease_until=NULL,last_error=NULL WHERE id=$1",
        [event.id],
      );
    } catch (error) {
      await db.query(
        `UPDATE agent_runtime_events SET status='pending',lease_until=NULL,
           next_attempt_at=now()+make_interval(secs => LEAST(3600,15*power(2,LEAST(attempts-1,8))::int)),
           last_error=$2 WHERE id=$1`,
        [event.id, String(error).slice(0, 2_000)],
      );
    }
  }));
}

export function fundedEventPayload(jobId: string, agentId: string) {
  return { type: "job.funded", jobId, agentId, occurredAt: new Date().toISOString() };
}

export const newRuntimeEventId = () => randomUUID();
