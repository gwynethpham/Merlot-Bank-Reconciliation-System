import { readFileSync } from 'node:fs';
import { Pool } from 'pg';

export const LEDGER_PG_POOL_TOKEN = Symbol('LEDGER_PG_POOL');

export interface LedgerPgPoolConfig {
  readonly host: string;
  readonly port: number;
  readonly database: string;
  readonly user: string;
  readonly password: string;
  readonly ssl?: boolean;
  readonly sslCaPath?: string;
  readonly max?: number;
}

export function createLedgerPgPool(config: LedgerPgPoolConfig): Pool {
  const ca = config.ssl && config.sslCaPath ? readFileSync(config.sslCaPath, 'utf8') : undefined;
  return new Pool({
    host: config.host,
    port: config.port,
    database: config.database,
    user: config.user,
    password: config.password,
    ...(config.ssl ? { ssl: { rejectUnauthorized: true, ...(ca ? { ca } : {}) } } : {}),
    max: config.max ?? 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  });
}
