import { existsSync, readFileSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { z } from 'zod';

const PG_IDENTIFIER_REGEX = /^[a-z_][a-z0-9_]{0,62}$/;
const MIGRATION_LOCK_KEY = 83920144;

export const MigrationEnvSchema = z.object({
  POSTGRES_HOST: z.string().min(1).default('127.0.0.1'),
  POSTGRES_PORT: z.coerce.number().int().min(1).max(65535).default(5432),
  POSTGRES_DB: z.string().min(1).default('bankrec'),
  POSTGRES_USER: z.string().min(1).default('postgres'),
  POSTGRES_PASSWORD: z.string().min(1),
  POSTGRES_SSL: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  POSTGRES_SSL_CA_PATH: z
    .string()
    .optional()
    .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined)),
  IDENTITY_DB_USER: z.string().regex(PG_IDENTIFIER_REGEX).default('identity_svc'),
  IDENTITY_DB_PASSWORD: z.string().min(1),
  IMPORT_DB_USER: z.string().regex(PG_IDENTIFIER_REGEX).default('import_svc'),
  IMPORT_DB_PASSWORD: z.string().min(1),
  LEDGER_DB_USER: z.string().regex(PG_IDENTIFIER_REGEX).default('ledger_svc'),
  LEDGER_DB_PASSWORD: z.string().min(1),
});

export type MigrationConfig = z.infer<typeof MigrationEnvSchema>;
export type MigrationRunInput = Omit<MigrationConfig, 'POSTGRES_SSL' | 'POSTGRES_SSL_CA_PATH'> & {
  readonly POSTGRES_SSL?: boolean;
  readonly POSTGRES_SSL_CA_PATH?: string | undefined;
};

interface ServiceMigrationSpec {
  readonly schema: 'identity' | 'import' | 'ledger';
  readonly dirRelative: string;
}

const SERVICE_MIGRATIONS: readonly ServiceMigrationSpec[] = [
  { schema: 'identity', dirRelative: 'apps/identity-service/migrations' },
  { schema: 'import', dirRelative: 'apps/import-service/migrations' },
  { schema: 'ledger', dirRelative: 'apps/processing-service/migrations' },
];

export interface MigrationRunResult {
  readonly applied: readonly string[];
  readonly skipped: readonly string[];
  readonly rolesConfigured: readonly string[];
}

async function execFormattedDdl(
  client: Client,
  template: string,
  params: readonly string[],
): Promise<void> {
  const result = await client.query<{ ddl: string }>(
    `SELECT format($1, ${params.map((_p, idx) => `$${idx + 2}::text`).join(', ')}) AS ddl`,
    [template, ...params],
  );
  const row = result.rows[0];
  if (!row) {
    throw new Error('Failed to generate formatted DDL statement');
  }
  await client.query(row.ddl);
}

async function ensureRoleWithPassword(
  client: Client,
  roleName: string,
  password: string,
): Promise<void> {
  const exists = await client.query<{ exists: number }>(
    'SELECT 1 AS exists FROM pg_roles WHERE rolname = $1',
    [roleName],
  );
  if (exists.rowCount === 0) {
    await execFormattedDdl(client, 'CREATE ROLE %I LOGIN PASSWORD %L', [roleName, password]);
  } else {
    await execFormattedDdl(client, 'ALTER ROLE %I WITH LOGIN PASSWORD %L', [roleName, password]);
  }
}

async function configureSchemaRoleIsolation(
  client: Client,
  config: MigrationRunInput,
): Promise<string[]> {
  const roleMap: ReadonlyArray<{
    schema: 'identity' | 'import' | 'ledger';
    role: string;
    password: string;
  }> = [
    { schema: 'identity', role: config.IDENTITY_DB_USER, password: config.IDENTITY_DB_PASSWORD },
    { schema: 'import', role: config.IMPORT_DB_USER, password: config.IMPORT_DB_PASSWORD },
    { schema: 'ledger', role: config.LEDGER_DB_USER, password: config.LEDGER_DB_PASSWORD },
  ];

  await client.query('BEGIN');
  try {
    for (const entry of roleMap) {
      await ensureRoleWithPassword(client, entry.role, entry.password);
    }

    await client.query('REVOKE ALL ON TABLE public.schema_migrations FROM PUBLIC');

    for (const entry of roleMap) {
      await execFormattedDdl(client, 'REVOKE CREATE ON SCHEMA public FROM %I', [entry.role]);
      await execFormattedDdl(client, 'REVOKE ALL ON SCHEMA %I FROM PUBLIC', [entry.schema]);
      await execFormattedDdl(client, 'REVOKE ALL ON ALL TABLES IN SCHEMA %I FROM PUBLIC', [
        entry.schema,
      ]);
      await execFormattedDdl(client, 'REVOKE ALL ON ALL SEQUENCES IN SCHEMA %I FROM PUBLIC', [
        entry.schema,
      ]);

      for (const other of roleMap) {
        if (other.role !== entry.role) {
          await execFormattedDdl(client, 'REVOKE ALL ON SCHEMA %I FROM %I', [
            entry.schema,
            other.role,
          ]);
          await execFormattedDdl(client, 'REVOKE ALL ON ALL TABLES IN SCHEMA %I FROM %I', [
            entry.schema,
            other.role,
          ]);
          await execFormattedDdl(client, 'REVOKE ALL ON ALL SEQUENCES IN SCHEMA %I FROM %I', [
            entry.schema,
            other.role,
          ]);
        }
      }

      await execFormattedDdl(client, 'GRANT USAGE ON SCHEMA %I TO %I', [entry.schema, entry.role]);
      await execFormattedDdl(
        client,
        'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA %I TO %I',
        [entry.schema, entry.role],
      );
      await execFormattedDdl(client, 'GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA %I TO %I', [
        entry.schema,
        entry.role,
      ]);
      await execFormattedDdl(
        client,
        'ALTER DEFAULT PRIVILEGES IN SCHEMA %I GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO %I',
        [entry.schema, entry.role],
      );
      await execFormattedDdl(
        client,
        'ALTER DEFAULT PRIVILEGES IN SCHEMA %I GRANT USAGE, SELECT ON SEQUENCES TO %I',
        [entry.schema, entry.role],
      );
    }

    await client.query('COMMIT');
    return roleMap.map((entry) => entry.role);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

export async function runMigrations(
  config: MigrationRunInput,
  repoRoot: string,
): Promise<MigrationRunResult> {
  const ca =
    config.POSTGRES_SSL && config.POSTGRES_SSL_CA_PATH
      ? readFileSync(config.POSTGRES_SSL_CA_PATH, 'utf8')
      : undefined;

  const client = new Client({
    host: config.POSTGRES_HOST,
    port: config.POSTGRES_PORT,
    database: config.POSTGRES_DB,
    user: config.POSTGRES_USER,
    password: config.POSTGRES_PASSWORD,
    ...(config.POSTGRES_SSL ? { ssl: { rejectUnauthorized: true, ...(ca ? { ca } : {}) } } : {}),
  });

  await client.connect();

  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);

    await client.query(`
      CREATE TABLE IF NOT EXISTS public.schema_migrations (
        id         text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    const appliedRows = await client.query<{ id: string }>(
      'SELECT id FROM public.schema_migrations ORDER BY id ASC',
    );
    const alreadyApplied = new Set(appliedRows.rows.map((row) => row.id));

    const applied: string[] = [];
    const skipped: string[] = [];

    for (const service of SERVICE_MIGRATIONS) {
      const dirPath = path.join(repoRoot, service.dirRelative);
      const files = (await readdir(dirPath))
        .filter((file) => file.endsWith('.sql'))
        .sort((a, b) => a.localeCompare(b));

      for (const file of files) {
        const migrationId = `${service.schema}:${file}`;
        if (alreadyApplied.has(migrationId)) {
          skipped.push(migrationId);
          continue;
        }

        const sql = await readFile(path.join(dirPath, file), 'utf8');
        await client.query('BEGIN');
        try {
          await client.query(sql);
          await client.query('INSERT INTO public.schema_migrations (id) VALUES ($1)', [
            migrationId,
          ]);
          await client.query('COMMIT');
          applied.push(migrationId);
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        }
      }
    }

    const rolesConfigured = await configureSchemaRoleIsolation(client, config);
    return { applied, skipped, rolesConfigured };
  } finally {
    await client
      .query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY])
      .catch(() => undefined);
    await client.end();
  }
}

function isDirectExecution(): boolean {
  const currentFile = fileURLToPath(import.meta.url);
  const invokedFile = process.argv[1] ? path.resolve(process.argv[1]) : '';
  return invokedFile === currentFile;
}

async function main(): Promise<void> {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot =
    path.basename(currentDir) === 'dist'
      ? path.resolve(currentDir, '..', '..')
      : path.resolve(currentDir, '..');

  const envPath = path.join(repoRoot, '.env');
  if (existsSync(envPath) && typeof process.loadEnvFile === 'function') {
    process.loadEnvFile(envPath);
  }

  const parsed = MigrationEnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.map(String).join('.')}: ${issue.message}`)
      .join('; ');
    process.stderr.write(
      `${JSON.stringify({ level: 'error', event: 'migration_config_invalid', details })}\n`,
    );
    process.exit(1);
  }

  const result = await runMigrations(parsed.data, repoRoot);
  process.stdout.write(
    `${JSON.stringify({
      level: 'info',
      event: 'migrations_completed',
      appliedCount: result.applied.length,
      skippedCount: result.skipped.length,
      applied: result.applied,
      rolesConfigured: result.rolesConfigured,
    })}\n`,
  );
}

if (isDirectExecution()) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(
      `${JSON.stringify({ level: 'error', event: 'migrations_failed', message })}\n`,
    );
    process.exit(1);
  });
}
