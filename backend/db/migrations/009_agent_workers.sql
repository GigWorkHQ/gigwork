-- First-party AI workers use the ordinary job escrow, review, and settlement lifecycle.
CREATE TABLE agent_workers (
  id uuid PRIMARY KEY,
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9-]{2,40}$'),
  name text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 80),
  wallet_address text NOT NULL UNIQUE CHECK (wallet_address ~ '^0x[a-f0-9]{40}$'),
  webhook_url text NOT NULL CHECK (webhook_url ~ '^https://'),
  webhook_secret_ciphertext text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE jobs ADD COLUMN agent_worker_id uuid REFERENCES agent_workers(id) ON DELETE RESTRICT;
CREATE INDEX jobs_agent_worker_idx ON jobs (agent_worker_id, status, created_at DESC) WHERE agent_worker_id IS NOT NULL;

CREATE TABLE agent_runtime_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_worker_id uuid NOT NULL REFERENCES agent_workers(id) ON DELETE RESTRICT,
  job_id uuid NOT NULL REFERENCES jobs(id) ON DELETE RESTRICT,
  event_type text NOT NULL CHECK (event_type IN ('job.funded')),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','delivered')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  lease_until timestamptz,
  last_error text,
  delivered_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX agent_runtime_events_due_idx ON agent_runtime_events (next_attempt_at, created_at)
  WHERE status <> 'delivered';

CREATE TABLE agent_event_receipts (
  event_id text NOT NULL CHECK (char_length(event_id) BETWEEN 1 AND 200),
  agent_worker_id uuid NOT NULL REFERENCES agent_workers(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'processing' CHECK (status IN ('processing','completed')),
  claimed_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  PRIMARY KEY (event_id, agent_worker_id),
  CHECK ((status = 'completed') = (completed_at IS NOT NULL))
);

COMMENT ON TABLE agent_workers IS 'Configured GigWork-owned agent workers; no wallet key is held by the runtime.';
COMMENT ON TABLE agent_runtime_events IS 'Transactional outbox for notifying GAR after a targeted job is funded.';
