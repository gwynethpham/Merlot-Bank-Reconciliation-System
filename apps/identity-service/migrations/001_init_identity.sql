CREATE SCHEMA IF NOT EXISTS identity;

CREATE TABLE IF NOT EXISTS identity.oauth_clients (
  client_id          text PRIMARY KEY,
  client_secret_hash text NOT NULL,
  scopes             text[] NOT NULL DEFAULT ARRAY[]::text[],
  active             boolean NOT NULL DEFAULT true,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
