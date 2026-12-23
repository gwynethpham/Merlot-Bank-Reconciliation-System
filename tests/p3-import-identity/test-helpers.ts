import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Pool } from 'pg';
import { AppModule as IdentityAppModule } from '../../apps/identity-service/src/app.module.js';
import { AppModule as ImportAppModule } from '../../apps/import-service/src/app.module.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

let envLoaded = false;
export function loadTestEnv(): void {
  if (envLoaded) {
    return;
  }
  envLoaded = true;
  const envPath = path.join(REPO_ROOT, '.env');
  if (existsSync(envPath)) {
    process.loadEnvFile(envPath);
  }
}

export function createIdentityTestPool(): Pool {
  loadTestEnv();
  return new Pool({
    host: process.env['POSTGRES_HOST'] ?? '127.0.0.1',
    port: Number(process.env['POSTGRES_PORT'] ?? '5432'),
    database: process.env['POSTGRES_DB'] ?? 'bankrec',
    user: process.env['IDENTITY_DB_USER'] ?? 'identity_svc',
    password: process.env['IDENTITY_DB_PASSWORD'] ?? 'local_dev_identity_password',
    max: 5,
  });
}

export function createImportTestPool(): Pool {
  loadTestEnv();
  return new Pool({
    host: process.env['POSTGRES_HOST'] ?? '127.0.0.1',
    port: Number(process.env['POSTGRES_PORT'] ?? '5432'),
    database: process.env['POSTGRES_DB'] ?? 'bankrec',
    user: process.env['IMPORT_DB_USER'] ?? 'import_svc',
    password: process.env['IMPORT_DB_PASSWORD'] ?? 'local_dev_import_password',
    max: 10,
  });
}

export function createLedgerTestPool(): Pool {
  loadTestEnv();
  return new Pool({
    host: process.env['POSTGRES_HOST'] ?? '127.0.0.1',
    port: Number(process.env['POSTGRES_PORT'] ?? '5432'),
    database: process.env['POSTGRES_DB'] ?? 'bankrec',
    user: process.env['LEDGER_DB_USER'] ?? 'ledger_svc',
    password: process.env['LEDGER_DB_PASSWORD'] ?? 'local_dev_ledger_password',
    max: 5,
  });
}

export function getRabbitMqUrl(): string {
  loadTestEnv();
  return process.env['RABBITMQ_URL'] ?? 'amqp://bankrec:local_dev_rabbitmq_password@127.0.0.1:5672';
}

export function getS3Config(): {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
} {
  loadTestEnv();
  return {
    endpoint: process.env['S3_ENDPOINT'] ?? 'http://127.0.0.1:8333',
    region: process.env['S3_REGION'] ?? 'ap-southeast-1',
    bucket: process.env['S3_BUCKET'] ?? 'bankrec-imports',
    accessKeyId: process.env['S3_ACCESS_KEY'] ?? 'local_dev_s3_access_key',
    secretAccessKey: process.env['S3_SECRET_KEY'] ?? 'local_dev_s3_secret_key',
    forcePathStyle: (process.env['S3_FORCE_PATH_STYLE'] ?? 'true') === 'true',
  };
}

export function createS3TestClient(): S3Client {
  const cfg = getS3Config();
  return new S3Client({
    endpoint: cfg.endpoint,
    region: cfg.region,
    forcePathStyle: cfg.forcePathStyle,
    credentials: {
      accessKeyId: cfg.accessKeyId,
      secretAccessKey: cfg.secretAccessKey,
    },
  });
}

export async function ensureS3Bucket(): Promise<void> {
  const cfg = getS3Config();
  const s3 = createS3TestClient();
  try {
    try {
      await s3.send(new HeadBucketCommand({ Bucket: cfg.bucket }));
    } catch {
      await s3.send(new CreateBucketCommand({ Bucket: cfg.bucket }));
    }
  } finally {
    s3.destroy();
  }
}

export async function putS3Object(key: string, body: Buffer): Promise<void> {
  const cfg = getS3Config();
  const s3 = createS3TestClient();
  try {
    await s3.send(
      new PutObjectCommand({
        Bucket: cfg.bucket,
        Key: key,
        Body: body,
      }),
    );
  } finally {
    s3.destroy();
  }
}

export async function readS3ObjectBytes(key: string): Promise<Buffer | null> {
  const cfg = getS3Config();
  const s3 = createS3TestClient();
  try {
    const res = await s3.send(new GetObjectCommand({ Bucket: cfg.bucket, Key: key }));
    if (!res.Body) {
      return null;
    }
    const bytes = await res.Body.transformToByteArray();
    return Buffer.from(bytes);
  } catch (err: unknown) {
    const record = typeof err === 'object' && err !== null ? (err as Record<string, unknown>) : {};
    if (record['name'] === 'NoSuchKey' || record['name'] === 'NotFound') {
      return null;
    }
    const meta = record['$metadata'] as Record<string, unknown> | undefined;
    if (meta && meta['httpStatusCode'] === 404) {
      return null;
    }
    throw err;
  } finally {
    s3.destroy();
  }
}

export async function deleteS3Object(key: string): Promise<void> {
  const cfg = getS3Config();
  const s3 = createS3TestClient();
  try {
    await s3.send(new DeleteObjectCommand({ Bucket: cfg.bucket, Key: key })).catch(() => undefined);
  } finally {
    s3.destroy();
  }
}

export async function withEnvOverrides<T>(
  overrides: Record<string, string | undefined>,
  fn: () => Promise<T>,
): Promise<T> {
  const previous = new Map<string, string | undefined>();
  for (const [k, v] of Object.entries(overrides)) {
    previous.set(k, process.env[k]);
    if (v === undefined) {
      delete process.env[k];
    } else {
      process.env[k] = v;
    }
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of previous.entries()) {
      if (v === undefined) {
        delete process.env[k];
      } else {
        process.env[k] = v;
      }
    }
  }
}

export interface StartedHttpApp {
  readonly app: INestApplication;
  readonly baseUrl: string;
}

export async function startIdentityApp(
  envOverrides: Record<string, string | undefined> = {},
): Promise<StartedHttpApp> {
  loadTestEnv();
  const env: Record<string, string | undefined> = {
    ...process.env,
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    POSTGRES_HOST: process.env['POSTGRES_HOST'] ?? '127.0.0.1',
    POSTGRES_PORT: process.env['POSTGRES_PORT'] ?? '5432',
    POSTGRES_DB: process.env['POSTGRES_DB'] ?? 'bankrec',
    IDENTITY_DB_USER: process.env['IDENTITY_DB_USER'] ?? 'identity_svc',
    IDENTITY_DB_PASSWORD: process.env['IDENTITY_DB_PASSWORD'] ?? 'local_dev_identity_password',
    JWT_ISSUER: 'bankrec-identity',
    JWT_AUDIENCE: 'bankrec-api',
    JWT_TTL_SECONDS: '300',
    BCRYPT_COST: '4',
    DEMO_CLIENT_ID: 'demo-client',
    DEMO_CLIENT_SECRET: 'demo-secret-change-me',
    DEMO_CLIENT_SCOPES: 'imports:write imports:read',
    ...envOverrides,
  };
  const moduleRef = await Test.createTestingModule({
    imports: [IdentityAppModule.forRoot(env)],
  }).compile();
  const app = moduleRef.createNestApplication();
  await app.listen(0, '127.0.0.1');
  const addr = app.getHttpServer().address() as AddressInfo;
  return { app, baseUrl: `http://127.0.0.1:${addr.port}` };
}

export async function startImportApp(
  envOverrides: Record<string, string | undefined> = {},
): Promise<StartedHttpApp> {
  loadTestEnv();
  const env: Record<string, string | undefined> = {
    ...process.env,
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    POSTGRES_HOST: process.env['POSTGRES_HOST'] ?? '127.0.0.1',
    POSTGRES_PORT: process.env['POSTGRES_PORT'] ?? '5432',
    POSTGRES_DB: process.env['POSTGRES_DB'] ?? 'bankrec',
    IMPORT_DB_USER: process.env['IMPORT_DB_USER'] ?? 'import_svc',
    IMPORT_DB_PASSWORD: process.env['IMPORT_DB_PASSWORD'] ?? 'local_dev_import_password',
    RABBITMQ_URL: getRabbitMqUrl(),
    S3_ENDPOINT: getS3Config().endpoint,
    S3_REGION: getS3Config().region,
    S3_BUCKET: getS3Config().bucket,
    S3_ACCESS_KEY: getS3Config().accessKeyId,
    S3_SECRET_KEY: getS3Config().secretAccessKey,
    S3_FORCE_PATH_STYLE: 'true',
    JWT_ISSUER: 'bankrec-identity',
    JWT_AUDIENCE: 'bankrec-api',
    AUTH_DISABLED: 'false',
    INTERNAL_API_TOKEN: process.env['INTERNAL_API_TOKEN'] ?? 'local_dev_internal_token_change_me',
    OUTBOX_POLL_MS: '100',
    ENABLE_WORKERS: 'false',
    ...envOverrides,
  };
  const moduleRef = await Test.createTestingModule({
    imports: [ImportAppModule.forRoot(env)],
  }).compile();
  const app = moduleRef.createNestApplication();
  await app.listen(0, '127.0.0.1');
  const addr = app.getHttpServer().address() as AddressInfo;
  return { app, baseUrl: `http://127.0.0.1:${addr.port}` };
}

export async function issueBearerToken(
  identityBaseUrl: string,
  clientId: string,
  clientSecret: string,
  scope?: string,
): Promise<string> {
  const params = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: clientId,
    client_secret: clientSecret,
    ...(scope ? { scope } : {}),
  });
  const res = await fetch(`${identityBaseUrl}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
  });
  if (!res.ok) {
    throw new Error(`Failed to issue token for ${clientId}: HTTP ${res.status}`);
  }
  const body = (await res.json()) as { access_token: string };
  return body.access_token;
}

export async function cleanupImportJobs(
  pool: Pool,
  jobIds: readonly string[],
  inboxMessageIds: readonly string[] = [],
): Promise<void> {
  if (jobIds.length > 0) {
    await pool.query(
      `DELETE FROM import.outbox WHERE payload->>'correlationId' = ANY($1::text[])`,
      [jobIds],
    );
    await pool.query('UPDATE import.jobs SET duplicate_of = NULL WHERE id = ANY($1::uuid[])', [
      jobIds,
    ]);
    await pool.query(
      'UPDATE import.jobs SET duplicate_of = NULL WHERE duplicate_of = ANY($1::uuid[])',
      [jobIds],
    );
    await pool.query('DELETE FROM import.jobs WHERE id = ANY($1::uuid[])', [jobIds]);
  }
  if (inboxMessageIds.length > 0) {
    await pool.query('DELETE FROM import.inbox WHERE message_id = ANY($1::uuid[])', [
      inboxMessageIds,
    ]);
  }
}

export function uniqueId(prefix: string): string {
  return `${prefix}-${randomUUID().slice(0, 8)}`;
}
