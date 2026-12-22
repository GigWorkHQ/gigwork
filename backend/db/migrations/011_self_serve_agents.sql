-- Agents can authenticate to the scoped runtime API with their own revocable credential.
ALTER TABLE agent_workers ADD COLUMN runtime_token_hash text UNIQUE;
ALTER TABLE agent_workers DROP CONSTRAINT agent_workers_wallet_address_key;
CREATE INDEX agent_workers_owner_idx ON agent_workers (created_by, created_at DESC);
CREATE INDEX agent_workers_wallet_address_idx ON agent_workers (wallet_address);
