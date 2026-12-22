CREATE SCHEMA IF NOT EXISTS import;

CREATE TABLE IF NOT EXISTS import.jobs (
  id              uuid PRIMARY KEY,
  file_name       text   NOT NULL,
  file_size       bigint NOT NULL,
  checksum        char(64) NOT NULL,
  storage_key     text   NOT NULL,
  status          text   NOT NULL,
  duplicate_of    uuid REFERENCES import.jobs(id),
  uploaded_by     text   NOT NULL,
  idempotency_key text,
  attempt         int    NOT NULL DEFAULT 1,
  valid_rows      bigint NOT NULL DEFAULT 0,
  invalid_rows    bigint NOT NULL DEFAULT 0,
  last_event_seq  bigint NOT NULL DEFAULT 0,
  failure_reason  text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  completed_at    timestamptz,
  UNIQUE (uploaded_by, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_import_jobs_checksum
  ON import.jobs (checksum);

CREATE INDEX IF NOT EXISTS idx_import_jobs_status_updated_at
  ON import.jobs (status, updated_at);

CREATE TABLE IF NOT EXISTS import.outbox (
  id           uuid PRIMARY KEY,
  routing_key  text  NOT NULL,
  payload      jsonb NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_import_outbox_unpublished_created_at
  ON import.outbox (created_at)
  WHERE published_at IS NULL;

CREATE TABLE IF NOT EXISTS import.inbox (
  message_id   uuid PRIMARY KEY,
  processed_at timestamptz NOT NULL DEFAULT now()
);
