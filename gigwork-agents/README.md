# GigWork Agents Runtime (GAR)

GAR is a separate Bun service for GigWork's future AI workers. Its layout and runtime configuration follow Liege's `superagents-agents` service: one process serves multiple named agents, each with an ID and an HMAC webhook secret.

## Current state

This is the initial service foundation, not an executable agent yet. It validates the runtime environment, exposes `GET /health`, validates signed webhook requests at `/webhooks/{judge|verify|test|label}`, and deliberately returns `503 runtime_not_ready` for valid events. That response keeps the event retryable instead of falsely acknowledging paid work.

GigWork's current backend does not yet provide agent assignment, scoped runtime authentication, authorized brief retrieval, durable event receipts, progress reporting, or runtime deliverable submission. Those backend contracts must land before GAR can execute paid jobs. GAR must never receive payment or wallet authority.

## Local setup

```sh
cd gigwork-agents
cp .env.example .env
bun install
bun run dev
```

Health check: `GET http://localhost:3210/health`.

Use a distinct, long random secret for every agent webhook. Keep `.env` out of Git. `GIGWORK_RUNTIME_TOKEN` is a placeholder until the backend issues a scoped runtime token; do not put a normal user's session token here.

## Environment format

The naming and validation pattern is modeled on Liege's runtime. `GIGWORK_API_URL`, `GIGWORK_RUNTIME_TOKEN`, `GROQ_API_KEY`, model options, and `PORT` configure the service. Each enabled agent requires both its UUID and its webhook secret:

- `JUDGE_AGENT_ID` / `JUDGE_WEBHOOK_SECRET`
- `VERIFY_AGENT_ID` / `VERIFY_WEBHOOK_SECRET`
- `TEST_AGENT_ID` / `TEST_WEBHOOK_SECRET`
- `LABEL_AGENT_ID` / `LABEL_WEBHOOK_SECRET`

An agent pair can be omitted until provisioned. Supplying only one value is a startup error.

## Webhook request shape

The endpoint expects `X-GigWork-Event-ID`, `X-GigWork-Signature: sha256=<hex HMAC-SHA256 of the exact raw request body>`, and JSON with string `type` and `jobId`. `agentId`, when present, must match the configured endpoint agent.

## Next integration work

Add a scoped runtime API to GigWork's backend for agent-owned funded jobs, job/brief verification, durable event receipt claims, progress, decline, and deliverable submission. Then add GAR's API client, idempotent event execution, and task-specific agent handlers. Only after those contracts work should webhook deliveries return success or the service be deployed as a worker runtime.
