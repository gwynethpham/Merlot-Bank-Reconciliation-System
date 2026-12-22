import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CreateBucketCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { Pool } from 'pg';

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

export function createLedgerTestPool(): Pool {
  loadTestEnv();
  return new Pool({
    host: process.env['POSTGRES_HOST'] ?? '127.0.0.1',
    port: Number(process.env['POSTGRES_PORT'] ?? '5432'),
    database: process.env['POSTGRES_DB'] ?? 'bankrec',
    user: process.env['LEDGER_DB_USER'] ?? 'ledger_svc',
    password: process.env['LEDGER_DB_PASSWORD'] ?? 'local_dev_ledger_password',
    max: 10,
  });
}

export function getRabbitMqUrl(): string {
  loadTestEnv();
  return process.env['RABBITMQ_URL'] ?? 'amqp://bankrec:local_dev_rabbitmq_password@127.0.0.1:5672';
}

export function getRabbitMqMgmtConfig(): { url: string; authHeader: string } {
  loadTestEnv();
  const host = process.env['RABBITMQ_HOST'] ?? '127.0.0.1';
  const port = process.env['RABBITMQ_MGMT_PORT'] ?? '15672';
  const user = process.env['RABBITMQ_USER'] ?? 'bankrec';
  const pass = process.env['RABBITMQ_PASSWORD'] ?? 'local_dev_rabbitmq_password';
  return {
    url: `http://${host}:${port}`,
    authHeader: `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`,
  };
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

export async function uploadTestObject(storageKey: string, body: Buffer): Promise<void> {
  const cfg = getS3Config();
  const s3 = new S3Client({
    endpoint: cfg.endpoint,
    region: cfg.region,
    forcePathStyle: cfg.forcePathStyle,
    credentials: {
      accessKeyId: cfg.accessKeyId,
      secretAccessKey: cfg.secretAccessKey,
    },
  });
  try {
    try {
      await s3.send(new HeadBucketCommand({ Bucket: cfg.bucket }));
    } catch {
      await s3.send(new CreateBucketCommand({ Bucket: cfg.bucket }));
    }
    await s3.send(
      new PutObjectCommand({
        Bucket: cfg.bucket,
        Key: storageKey,
        Body: body,
      }),
    );
  } finally {
    s3.destroy();
  }
}

export async function cleanupJobData(pool: Pool, jobIds: readonly string[]): Promise<void> {
  if (jobIds.length === 0) {
    return;
  }
  await pool.query('DELETE FROM ledger.transactions WHERE job_id = ANY($1::uuid[])', [jobIds]);
  await pool.query('DELETE FROM ledger.row_errors WHERE job_id = ANY($1::uuid[])', [jobIds]);
  await pool.query(`DELETE FROM ledger.outbox WHERE payload->>'correlationId' = ANY($1::text[])`, [
    jobIds,
  ]);
  await pool.query('DELETE FROM ledger.processing_jobs WHERE job_id = ANY($1::uuid[])', [jobIds]);
}

export function newJobId(): string {
  return randomUUID();
}
