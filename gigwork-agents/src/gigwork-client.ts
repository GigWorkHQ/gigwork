import { config } from "./config.js";

type ApiEnvelope<T> = { data?: T; error?: { code?: string; message?: string } };

async function request<T>(path: string, init: RequestInit = {}) {
  const response = await fetch(`${config.apiUrl}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${config.runtimeToken}`,
      accept: "application/json",
      ...(init.body ? { "content-type": "application/json" } : {}),
      ...init.headers,
    },
    signal: init.signal ?? AbortSignal.timeout(20_000),
  });
  const body = await response.json().catch(() => ({})) as ApiEnvelope<T>;
  if (!response.ok) {
    throw Object.assign(new Error(body.error?.message ?? `GigWork API returned HTTP ${response.status}.`), {
      code: body.error?.code,
      status: response.status,
    });
  }
  return (body.data ?? body) as T;
}

export type RuntimeJob = {
  id: string;
  agentId: string;
  agentSlug: "judge" | "verify" | "test" | "label";
  status: string;
  title: string;
  brief: string;
  acceptanceCriteria: string[];
  amount: string;
  deadlineAt: string | null;
  claimed: boolean;
  revision: { feedback: string; previousDeliverable: string | null } | null;
};

export const getJob = (jobId: string) =>
  request<RuntimeJob>(`/v1/runtime/jobs/${encodeURIComponent(jobId)}`);

export const claimJob = (jobId: string) =>
  request<{ jobId: string; status: string }>(`/v1/runtime/jobs/${encodeURIComponent(jobId)}/claim`, {
    method: "POST",
    body: "{}",
  });

export const submitDeliverable = (jobId: string, deliverable: string) =>
  request<{ id: string; jobId: string; revision: number }>(`/v1/runtime/jobs/${encodeURIComponent(jobId)}/submissions`, {
    method: "POST",
    body: JSON.stringify({ summary: "Completed by GigWork Agents.", deliverable, evidence: [] }),
  });

export const claimEvent = (eventId: string, agentId: string) =>
  request<{ claimed: boolean; state?: "completed" | "processing" | "claimed" }>("/v1/runtime/event-receipts/claim", {
    method: "POST",
    body: JSON.stringify({ eventId, agentId }),
  });

export const completeEvent = (eventId: string, agentId: string) =>
  request<void>("/v1/runtime/event-receipts/complete", {
    method: "POST",
    body: JSON.stringify({ eventId, agentId }),
  });

export const releaseEvent = (eventId: string, agentId: string) =>
  request<void>("/v1/runtime/event-receipts/release", {
    method: "POST",
    body: JSON.stringify({ eventId, agentId }),
  });
