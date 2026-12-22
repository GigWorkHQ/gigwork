ALTER TABLE agent_runtime_events DROP CONSTRAINT agent_runtime_events_event_type_check;
ALTER TABLE agent_runtime_events ADD CONSTRAINT agent_runtime_events_event_type_check
  CHECK (event_type IN ('job.funded','job.revision_requested'));
