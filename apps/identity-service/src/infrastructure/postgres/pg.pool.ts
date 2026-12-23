import { readFileSync } from 'node:fs';
import { Pool } from 'pg';

export const IDENTITY_PG_POOL_TOKEN = Symbol('IDENTITY_PG_POOL');

export interface IdentityPgPoolOptions {
  readonly host: string;
  readonly port: number;
  readonly database: string;
  readonly user: string;
  readonly password: string;
  readonly max?: number;
  readonly ssl?: boolean;
  readonly sslCaPath?: string;
}

export function createIdentityPgPool(options: IdentityPgPoolOptions): Pool {
  const ca = options.ssl && options.sslCaPath ? readFileSync(options.sslCaPath, 'utf8') : undefined;
  return new Pool({
    host: options.host,
    port: options.port,
    database: options.database,
    user: options.user,
    password: options.password,
    max: options.max ?? 10,
    ...(options.ssl ? { ssl: { rejectUnauthorized: true, ...(ca ? { ca } : {}) } } : {}),
  });
}
