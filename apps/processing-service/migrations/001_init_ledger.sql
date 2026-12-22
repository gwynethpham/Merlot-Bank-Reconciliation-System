CREATE SCHEMA IF NOT EXISTS ledger;

CREATE TABLE IF NOT EXISTS ledger.processing_jobs (
  job_id             uuid PRIMARY KEY,
  file_name          text NOT NULL,
  status             text NOT NULL,
  attempt            int  NOT NULL DEFAULT 1,
  command_message_id uuid NOT NULL,
  locked_by          text,
  lease_until        timestamptz,
  last_sheet_no      int    NOT NULL DEFAULT 0,
  last_row_no        bigint NOT NULL DEFAULT 0,
  valid_rows         bigint NOT NULL DEFAULT 0,
  invalid_rows       bigint NOT NULL DEFAULT 0,
  failure_reason     text
);

CREATE TABLE IF NOT EXISTS ledger.transactions (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  job_id      uuid   NOT NULL REFERENCES ledger.processing_jobs(job_id),
  sheet_no    int    NOT NULL,
  row_no      bigint NOT NULL,
  occurred_at timestamptz NOT NULL,
  content     text   NOT NULL,
  amount      bigint NOT NULL,
  type        text   NOT NULL,
  UNIQUE (job_id, sheet_no, row_no),
  CHECK ((type = 'DEPOSIT' AND amount > 0) OR (type = 'WITHDRAW' AND amount < 0))
);

CREATE INDEX IF NOT EXISTS idx_ledger_transactions_occurred_at
  ON ledger.transactions (occurred_at);

CREATE TABLE IF NOT EXISTS ledger.row_errors (
  job_id     uuid   NOT NULL REFERENCES ledger.processing_jobs(job_id),
  sheet_no   int    NOT NULL,
  sheet_name text,
  row_no     bigint NOT NULL,
  raw_data   jsonb  NOT NULL,
  errors     jsonb  NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (job_id, sheet_no, row_no)
);

-- Defined explicitly: a service never references another service's schema,
-- not even in DDL (no LIKE import.outbox).
CREATE TABLE IF NOT EXISTS ledger.outbox (
  id           uuid PRIMARY KEY,
  routing_key  text  NOT NULL,
  payload      jsonb NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_ledger_outbox_unpublished_created_at
  ON ledger.outbox (created_at)
  WHERE published_at IS NULL;
