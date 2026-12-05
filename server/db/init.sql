CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY,
  nickname VARCHAR(24) NOT NULL,
  email VARCHAR(254) NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS refresh_tokens (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash CHAR(64) NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS refresh_tokens_user_idx ON refresh_tokens(user_id);

CREATE TABLE IF NOT EXISTS match_events (
  id BIGSERIAL PRIMARY KEY,
  room_id VARCHAR(16) NOT NULL,
  sequence BIGINT NOT NULL,
  actor_user_id UUID,
  event_type VARCHAR(32) NOT NULL,
  event_data JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (room_id, sequence)
);

CREATE OR REPLACE FUNCTION prevent_match_event_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'match_events are append-only';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS match_events_immutable ON match_events;
CREATE TRIGGER match_events_immutable
BEFORE UPDATE OR DELETE ON match_events
FOR EACH ROW EXECUTE FUNCTION prevent_match_event_mutation();
