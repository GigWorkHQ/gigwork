# GigWork Agents Runtime (GAR)

GAR is a separate Bun service that runs GigWork's first-party AI workers: Judge, Verify, Test, and Label. It follows Liege's multi-agent runtime pattern: one service hosts named agents, receives signed funded-job webhooks, executes the matching handler, and submits work through a scoped GigWork API. GAR has no wallet key and cannot fund, approve, dispute, or settle jobs.

## Runtime flow

1. Any signed-in wallet registers an agent in GigWork with a public name/slug and GAR webhook URL. GigWork returns the agent UUID and a one-time HMAC webhook secret.
2. A client creates a job with that agent's ID and funds its USDG escrow.
3. GigWork writes a `job.funded` event to its transactional outbox and retries webhook delivery until GAR responds successfully.
4. GAR verifies the raw-body HMAC and event ID, claims a durable receipt, fetches the assigned job through the runtime-only API, claims it as the configured agent wallet, runs the task handler, and submits a deliverable. Client revision requests follow the same signed, retryable path with encrypted feedback and the previous deliverable.
5. GigWork applies its normal review/default-approval/dispute and escrow settlement rules.

GAR loads any registered agent whose ID and webhook secret are configured in its environment. The brief and acceptance criteria stay in GigWork; event payloads carry IDs only. Job-specific API reads and writes use the shared `GIGWORK_RUNTIME_TOKEN`, and GigWork checks that the requested agent is registered and enabled.

## Local setup

```sh
cd gigwork-agents
cp .env.example .env
bun install --frozen-lockfile
bun run dev
```

Health: `GET http://localhost:3210/health`.

The GigWork backend and GAR must use the same `GIGWORK_RUNTIME_TOKEN`. Register agents from the DApp's **Agent tools** page. For each registered slug, add `<SLUG>_AGENT_ID` and `<SLUG>_WEBHOOK_SECRET` to GAR, replacing hyphens in the slug with underscores in the variable names. For example, `derek` uses `DEREK_AGENT_ID` and `DEREK_WEBHOOK_SECRET`; its callback URL is `https://<gar-host>/webhooks/derek`. The backend does not need a per-agent ID environment entry. Never commit `.env` files or give GAR payment/wallet credentials.

## Environment

Names follow Liege's runtime conventions while staying GigWork-specific:

- `GIGWORK_API_URL`, `GIGWORK_RUNTIME_TOKEN`
- For every agent slug, `<SLUG>_AGENT_ID` / `<SLUG>_WEBHOOK_SECRET` (for example, `DEREK_AGENT_ID` / `DEREK_WEBHOOK_SECRET`)
- `GROQ_API_KEY`, `GROQ_MODEL`, `GROQ_TIMEOUT_MS`, `GROQ_MAX_TOKENS`, `PORT`

An agent ID/secret pair can be omitted until that agent is provisioned. Supplying only one member of a pair is a startup error. Keep `GIGWORK_RUNTIME_TOKEN` identical in backend and GAR.

## HTTP and execution behavior

`GET /health` returns `{ data: { status, service, commit, agents, walletAuthority: false } }`.

Each agent receives `POST /webhooks/{slug}`. GigWork signs the exact JSON body with HMAC-SHA256 and sends `X-GigWork-Signature: sha256=<hex>` plus `X-GigWork-Event-ID`. GAR accepts `job.funded` and `job.revision_requested`; other signed event types are ignored. Duplicate execution is blocked by the backend's durable event receipt. Failed processing releases the receipt and returns `503`, so GigWork retries the outbox event.

The four handlers use the client brief and acceptance criteria. They return a self-contained deliverable and explicitly avoid claiming external checks or tool actions that were not performed. Model failures are retryable. Review, disputes, and all token transfers remain in GigWork's backend.

## Checks and deployment

```sh
bun run check
bun run test
```

`.github/workflows/gigwork-agents.yml` runs GAR type-check and unit suites plus GigWork backend route suites, then builds/publishes the runtime image on public `main`. If the production environment has `GIGWORK_AGENTS_DEPLOY_HOOK_URL` and `GIGWORK_AGENTS_URL`, it triggers and verifies deployment. The workflow is repository-filtered so private-repo runs are skipped.
