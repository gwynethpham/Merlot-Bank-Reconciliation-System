import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { Client } from 'pg';
import { MigrationEnvSchema, runMigrations } from '../../scripts/migrate.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
dotenv.config({ path: path.join(REPO_ROOT, '.env') });

function loadConfig() {
  return MigrationEnvSchema.parse({
    ...process.env,
    POSTGRES_HOST: process.env['POSTGRES_HOST'] ?? '127.0.0.1',
    POSTGRES_PORT: process.env['POSTGRES_PORT'] ?? '5432',
    POSTGRES_DB: process.env['POSTGRES_DB'] ?? 'bankrec',
    POSTGRES_USER: process.env['POSTGRES_USER'] ?? 'postgres',
    POSTGRES_PASSWORD: process.env['POSTGRES_PASSWORD'] ?? 'local_dev_postgres_password',
    IDENTITY_DB_USER: process.env['IDENTITY_DB_USER'] ?? 'identity_svc',
    IDENTITY_DB_PASSWORD: process.env['IDENTITY_DB_PASSWORD'] ?? 'local_dev_identity_password',
    IMPORT_DB_USER: process.env['IMPORT_DB_USER'] ?? 'import_svc',
    IMPORT_DB_PASSWORD: process.env['IMPORT_DB_PASSWORD'] ?? 'local_dev_import_password',
    LEDGER_DB_USER: process.env['LEDGER_DB_USER'] ?? 'ledger_svc',
    LEDGER_DB_PASSWORD: process.env['LEDGER_DB_PASSWORD'] ?? 'local_dev_ledger_password',
  });
}

async function expectPgErrorCode(fn: () => Promise<unknown>, expectedCode: string): Promise<void> {
  let caught: unknown;
  try {
    await fn();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeDefined();
  expect((caught as { code?: string }).code).toBe(expectedCode);
}

describe('P1-04 SQL Migrations & Role Isolation (Postgres 18)', () => {
  const config = loadConfig();

  it('AC-13: creates all §6 schemas, tables, and indexes, is idempotent, and loads .env via CLI (R-1, R-10)', async () => {
    // R-1: running CLI on host with clean DB env must load repo .env automatically and exit 0
    const cleanEnv: NodeJS.ProcessEnv = {
      PATH: process.env['PATH'],
      HOME: process.env['HOME'],
    };
    const cliStdout = execFileSync(
      path.join(REPO_ROOT, 'node_modules/.bin/tsx'),
      [path.join(REPO_ROOT, 'scripts/migrate.ts')],
      {
        cwd: REPO_ROOT,
        env: cleanEnv,
        encoding: 'utf8',
      },
    ).trim();
    const cliOutput = JSON.parse(cliStdout) as {
      event: string;
      appliedCount: number;
      skippedCount: number;
    };
    expect(cliOutput.event).toBe('migrations_completed');
    expect(cliOutput.appliedCount).toBe(0);
    expect(cliOutput.skippedCount).toBe(4);

    const secondRun = await runMigrations(config, REPO_ROOT);
    expect(secondRun.applied).toEqual([]);
    expect(secondRun.skipped).toEqual([
      'identity:001_init_identity.sql',
      'import:001_init_import.sql',
      'import:002_upload_cleanup_and_rate_limits.sql',
      'ledger:001_init_ledger.sql',
    ]);

    const admin = new Client({
      host: config.POSTGRES_HOST,
      port: config.POSTGRES_PORT,
      database: config.POSTGRES_DB,
      user: config.POSTGRES_USER,
      password: config.POSTGRES_PASSWORD,
    });
    await admin.connect();

    try {
      const tables = await admin.query<{ schemaname: string; tablename: string }>(
        `SELECT schemaname, tablename
           FROM pg_tables
          WHERE schemaname IN ('identity', 'import', 'ledger')
          ORDER BY schemaname, tablename`,
      );
      expect(tables.rows.map((r) => `${r.schemaname}.${r.tablename}`)).toEqual([
        'identity.oauth_clients',
        'import.inbox',
        'import.jobs',
        'import.object_cleanups',
        'import.outbox',
        'import.upload_rate_limits',
        'ledger.outbox',
        'ledger.processing_jobs',
        'ledger.row_errors',
        'ledger.transactions',
      ]);

      const indexes = await admin.query<{ indexname: string; indexdef: string }>(
        `SELECT indexname, indexdef
           FROM pg_indexes
          WHERE schemaname IN ('import', 'ledger')`,
      );
      const indexMap = new Map(indexes.rows.map((r) => [r.indexname, r.indexdef]));
      expect(indexMap.get('idx_import_jobs_checksum')).toContain('(checksum)');
      expect(indexMap.get('idx_import_jobs_status_updated_at')).toContain('(status, updated_at)');
      expect(indexMap.get('idx_import_outbox_unpublished_created_at')).toContain(
        'WHERE (published_at IS NULL)',
      );
      expect(indexMap.get('idx_ledger_transactions_occurred_at')).toContain('(occurred_at)');
      expect(indexMap.get('idx_ledger_outbox_unpublished_created_at')).toContain(
        'WHERE (published_at IS NULL)',
      );
    } finally {
      await admin.end();
    }
  });

  it('AC-14: enforces per-schema DB role isolation and §5/§6 UNIQUE & CHECK constraints', async () => {
    const identityClient = new Client({
      host: config.POSTGRES_HOST,
      port: config.POSTGRES_PORT,
      database: config.POSTGRES_DB,
      user: config.IDENTITY_DB_USER,
      password: config.IDENTITY_DB_PASSWORD,
    });
    const importClient = new Client({
      host: config.POSTGRES_HOST,
      port: config.POSTGRES_PORT,
      database: config.POSTGRES_DB,
      user: config.IMPORT_DB_USER,
      password: config.IMPORT_DB_PASSWORD,
    });
    const ledgerClient = new Client({
      host: config.POSTGRES_HOST,
      port: config.POSTGRES_PORT,
      database: config.POSTGRES_DB,
      user: config.LEDGER_DB_USER,
      password: config.LEDGER_DB_PASSWORD,
    });

    await Promise.all([identityClient.connect(), importClient.connect(), ledgerClient.connect()]);

    const testClientId = `test-client-${randomUUID()}`;
    const job1 = randomUUID();
    const job2 = randomUUID();
    const job3 = randomUUID();
    const job4 = randomUUID();
    const ledgerJobId = randomUUID();

    try {
      // Cross-schema access must be denied (PostgreSQL 42501 = insufficient_privilege)
      await expectPgErrorCode(
        () => importClient.query('SELECT * FROM ledger.transactions LIMIT 1'),
        '42501',
      );
      await expectPgErrorCode(
        () => importClient.query('SELECT * FROM identity.oauth_clients LIMIT 1'),
        '42501',
      );
      await expectPgErrorCode(
        () => ledgerClient.query('SELECT * FROM import.jobs LIMIT 1'),
        '42501',
      );
      await expectPgErrorCode(
        () => identityClient.query('SELECT * FROM import.jobs LIMIT 1'),
        '42501',
      );

      // Own-schema read/write succeeds for identity_svc
      await identityClient.query(
        'INSERT INTO identity.oauth_clients (client_id, client_secret_hash, scopes) VALUES ($1, $2, $3)',
        [testClientId, 'hashed-secret', ['imports:read']],
      );
      const idRow = await identityClient.query(
        'SELECT client_id FROM identity.oauth_clients WHERE client_id = $1',
        [testClientId],
      );
      expect(idRow.rowCount).toBe(1);

      // UNIQUE (uploaded_by, idempotency_key): multiple NULLs allowed, duplicate non-NULL rejected
      const checksum = 'b'.repeat(64);
      const insertJobSql = `
        INSERT INTO import.jobs (id, file_name, file_size, checksum, storage_key, status, uploaded_by, idempotency_key)
        VALUES ($1, 'sample.csv', 100, $2, $3, 'QUEUED', 'staff-1', $4)
      `;
      await importClient.query(insertJobSql, [job1, checksum, `imports/${job1}/source`, null]);
      await importClient.query(insertJobSql, [job2, checksum, `imports/${job2}/source`, null]);
      await importClient.query(insertJobSql, [
        job3,
        checksum,
        `imports/${job3}/source`,
        'idem-key-1',
      ]);
      await expectPgErrorCode(
        () =>
          importClient.query(insertJobSql, [
            job4,
            checksum,
            `imports/${job4}/source`,
            'idem-key-1',
          ]),
        '23505',
      );

      // ledger_svc: valid transaction succeeds; CHECK rejects invalid sign/type; UNIQUE rejects duplicate position
      await ledgerClient.query(
        `INSERT INTO ledger.processing_jobs (job_id, file_name, status, command_message_id)
         VALUES ($1, 'sample.csv', 'PROCESSING', $2)`,
        [ledgerJobId, randomUUID()],
      );

      await ledgerClient.query(
        `INSERT INTO ledger.transactions (job_id, sheet_no, row_no, occurred_at, content, amount, type)
         VALUES ($1, 1, 2, '2020-03-21T10:20:11+07:00', 'Valid deposit', 100000, 'DEPOSIT')`,
        [ledgerJobId],
      );

      // Duplicate positional key (job_id, sheet_no, row_no) -> 23505
      await expectPgErrorCode(
        () =>
          ledgerClient.query(
            `INSERT INTO ledger.transactions (job_id, sheet_no, row_no, occurred_at, content, amount, type)
             VALUES ($1, 1, 2, '2020-03-21T10:20:11+07:00', 'Duplicate pos', 100000, 'DEPOSIT')`,
            [ledgerJobId],
          ),
        '23505',
      );

      // CHECK constraint: DEPOSIT with 0 or negative -> 23514; WITHDRAW with positive -> 23514
      await expectPgErrorCode(
        () =>
          ledgerClient.query(
            `INSERT INTO ledger.transactions (job_id, sheet_no, row_no, occurred_at, content, amount, type)
             VALUES ($1, 1, 3, '2020-03-21T10:20:11+07:00', 'Zero deposit', 0, 'DEPOSIT')`,
            [ledgerJobId],
          ),
        '23514',
      );
      await expectPgErrorCode(
        () =>
          ledgerClient.query(
            `INSERT INTO ledger.transactions (job_id, sheet_no, row_no, occurred_at, content, amount, type)
             VALUES ($1, 1, 4, '2020-03-21T10:20:11+07:00', 'Positive withdraw', 50000, 'WITHDRAW')`,
            [ledgerJobId],
          ),
        '23514',
      );
    } finally {
      await ledgerClient
        .query('DELETE FROM ledger.transactions WHERE job_id = $1', [ledgerJobId])
        .catch(() => undefined);
      await ledgerClient
        .query('DELETE FROM ledger.processing_jobs WHERE job_id = $1', [ledgerJobId])
        .catch(() => undefined);
      await importClient
        .query('DELETE FROM import.jobs WHERE id = ANY($1::uuid[])', [[job1, job2, job3, job4]])
        .catch(() => undefined);
      await identityClient
        .query('DELETE FROM identity.oauth_clients WHERE client_id = $1', [testClientId])
        .catch(() => undefined);

      await Promise.all([identityClient.end(), importClient.end(), ledgerClient.end()]);
    }
  });
});
