-- Phase 7 (P7-15, P7-17): Retryable S3 cleanup intents and multi-replica shared upload rate limits.
-- Owned exclusively by import-service (import_svc role).

CREATE TABLE IF NOT EXISTS import.object_cleanups (
  storage_key   text        PRIMARY KEY,
  job_id        uuid        NOT NULL,
  attempts      int         NOT NULL DEFAULT 0,
  last_error    text,
  next_retry_at timestamptz NOT NULL DEFAULT now(),
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_import_object_cleanups_due
  ON import.object_cleanups (next_retry_at);

CREATE TABLE IF NOT EXISTS import.upload_rate_limits (
  client_id     text        NOT NULL,
  window_start  timestamptz NOT NULL,
  request_count int         NOT NULL DEFAULT 1,
  expires_at    timestamptz NOT NULL,
  PRIMARY KEY (client_id, window_start)
);

CREATE INDEX IF NOT EXISTS idx_import_upload_rate_limits_expires
  ON import.upload_rate_limits (expires_at);
