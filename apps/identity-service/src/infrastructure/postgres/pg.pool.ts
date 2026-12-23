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
}

export function createIdentityPgPool(options: IdentityPgPoolOptions): Pool {
  return new Pool({
    host: options.host,
    port: options.port,
    database: options.database,
    user: options.user,
    password: options.password,
    max: options.max ?? 10,
    ...(options.ssl ? { ssl: { rejectUnauthorized: true } } : {}),
  });
}
