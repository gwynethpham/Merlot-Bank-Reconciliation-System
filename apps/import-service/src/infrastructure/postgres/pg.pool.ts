import { readFileSync } from 'node:fs';
import { Pool } from 'pg';

export const IMPORT_PG_POOL_TOKEN = Symbol('IMPORT_PG_POOL');

export interface ImportPgPoolOptions {
  readonly host: string;
  readonly port: number;
  readonly database: string;
  readonly user: string;
  readonly password: string;
  readonly max?: number;
  readonly ssl?: boolean;
  readonly sslCaPath?: string;
}

export function createImportPgPool(options: ImportPgPoolOptions): Pool {
  const ca = options.ssl && options.sslCaPath ? readFileSync(options.sslCaPath, 'utf8') : undefined;
  return new Pool({
    host: options.host,
    port: options.port,
    database: options.database,
    user: options.user,
    password: options.password,
    max: options.max ?? 15,
    ...(options.ssl ? { ssl: { rejectUnauthorized: true, ...(ca ? { ca } : {}) } } : {}),
  });
}
