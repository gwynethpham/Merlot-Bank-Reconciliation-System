import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CreateBucketCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Client, Pool } from 'pg';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { AppModule as IdentityAppModule } from '../../apps/identity-service/src/app.module.js';
import { AppModule as ImportAppModule } from '../../apps/import-service/src/app.module.js';
import { runMigrations } from '../../scripts/migrate.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export interface TestcontainersStack {
  readonly postgresHost: string;
  readonly postgresPort: number;
  readonly postgresDb: string;
  readonly identityDbUser: string;
  readonly identityDbPassword: string;
  readonly importDbUser: string;
  readonly importDbPassword: string;
  readonly ledgerDbUser: string;
  readonly ledgerDbPassword: string;
  readonly rabbitMqUrl: string;
  readonly s3Endpoint: string;
  readonly s3Region: string;
  readonly s3Bucket: string;
  readonly s3AccessKey: string;
  readonly s3SecretKey: string;
  readonly internalApiToken: string;
  readonly identityBaseUrl: string;
  readonly importBaseUrl: string;
  readonly identityPool: Pool;
  readonly importPool: Pool;
  readonly ledgerPool: Pool;
  readonly s3Client: S3Client;
  readonly identityApp: INestApplication;
  readonly importApp: INestApplication;
  issueToken(scope?: string): Promise<string>;
  uploadS3(key: string, body: Buffer): Promise<void>;
  stop(): Promise<void>;
}

async function waitForPostgresReady(params: {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
}): Promise<void> {
  const deadline = Date.now() + 30_000;
  let lastError: unknown;
  while (Date.now() < deadline) {
    const client = new Client(params);
    try {
      await client.connect();
      await client.query('SELECT 1');
      await client.end();
      return;
    } catch (err: unknown) {
      lastError = err;
      await client.end().catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  }
  throw new Error(`Postgres container did not become ready in time: ${String(lastError)}`);
}

async function waitForS3Bucket(s3: S3Client, bucket: string): Promise<void> {
  const deadline = Date.now() + 30_000;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      try {
        await s3.send(new HeadBucketCommand({ Bucket: bucket }));
      } catch {
        await s3.send(new CreateBucketCommand({ Bucket: bucket }));
      }
      return;
    } catch (err: unknown) {
      lastError = err;
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  }
  throw new Error(`SeaweedFS S3 did not become ready in time: ${String(lastError)}`);
}

export async function startTestcontainersStack(): Promise<TestcontainersStack> {
  const pgPassword = `tc_pg_${randomUUID().slice(0, 8)}`;
  const identityDbPassword = `tc_id_${randomUUID().slice(0, 8)}`;
  const importDbPassword = `tc_im_${randomUUID().slice(0, 8)}`;
  const ledgerDbPassword = `tc_le_${randomUUID().slice(0, 8)}`;
  const rmqPassword = `tc_rmq_${randomUUID().slice(0, 8)}`;
  const internalApiToken = `tc_internal_${randomUUID().slice(0, 12)}`;
  const s3Bucket = 'bankrec-imports';
  const s3Region = 'ap-southeast-1';
  const s3AccessKey = 'tc_s3_access';
  const s3SecretKey = 'tc_s3_secret';

  const containers: StartedTestContainer[] = [];

  try {
    const [pgContainer, rmqContainer, s3Container] = await Promise.all([
      new GenericContainer('postgres:18')
        .withEnvironment({
          POSTGRES_DB: 'bankrec',
          POSTGRES_USER: 'postgres',
          POSTGRES_PASSWORD: pgPassword,
        })
        .withExposedPorts(5432)
        .withWaitStrategy(Wait.forListeningPorts())
        .start(),
      new GenericContainer('rabbitmq:4.2-management')
        .withEnvironment({
          RABBITMQ_DEFAULT_USER: 'bankrec',
          RABBITMQ_DEFAULT_PASS: rmqPassword,
        })
        .withExposedPorts(5672, 15672)
        .withWaitStrategy(Wait.forLogMessage('Server startup complete'))
        .start(),
      new GenericContainer('chrislusf/seaweedfs:latest')
        .withCommand(['server', '-s3', '-dir=/data', '-s3.port=8333'])
        .withExposedPorts(8333)
        .withWaitStrategy(Wait.forListeningPorts())
        .start(),
    ]);
    containers.push(pgContainer, rmqContainer, s3Container);

    const postgresHost = pgContainer.getHost();
    const postgresPort = pgContainer.getMappedPort(5432);
    const rabbitMqUrl = `amqp://bankrec:${rmqPassword}@${rmqContainer.getHost()}:${rmqContainer.getMappedPort(5672)}`;
    const s3Endpoint = `http://${s3Container.getHost()}:${s3Container.getMappedPort(8333)}`;

    await waitForPostgresReady({
      host: postgresHost,
      port: postgresPort,
      database: 'bankrec',
      user: 'postgres',
      password: pgPassword,
    });

    await runMigrations(
      {
        POSTGRES_HOST: postgresHost,
        POSTGRES_PORT: postgresPort,
        POSTGRES_DB: 'bankrec',
        POSTGRES_USER: 'postgres',
        POSTGRES_PASSWORD: pgPassword,
        IDENTITY_DB_USER: 'identity_svc',
        IDENTITY_DB_PASSWORD: identityDbPassword,
        IMPORT_DB_USER: 'import_svc',
        IMPORT_DB_PASSWORD: importDbPassword,
        LEDGER_DB_USER: 'ledger_svc',
        LEDGER_DB_PASSWORD: ledgerDbPassword,
      },
      REPO_ROOT,
    );

    const s3Client = new S3Client({
      endpoint: s3Endpoint,
      region: s3Region,
      forcePathStyle: true,
      credentials: { accessKeyId: s3AccessKey, secretAccessKey: s3SecretKey },
    });
    await waitForS3Bucket(s3Client, s3Bucket);

    const identityEnv: Record<string, string | undefined> = {
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      IDENTITY_SERVICE_PORT: '3001',
      POSTGRES_HOST: postgresHost,
      POSTGRES_PORT: String(postgresPort),
      POSTGRES_DB: 'bankrec',
      POSTGRES_SSL: 'false',
      IDENTITY_DB_USER: 'identity_svc',
      IDENTITY_DB_PASSWORD: identityDbPassword,
      JWT_KEY_ID: 'tc-key-1',
      JWT_ISSUER: 'bankrec-identity',
      JWT_AUDIENCE: 'bankrec-api',
      JWT_TTL_SECONDS: '300',
      BCRYPT_COST: '4',
      DEMO_CLIENT_ID: 'tc-client',
      DEMO_CLIENT_SECRET: 'tc-client-secret',
      DEMO_CLIENT_SCOPES: 'imports:write imports:read',
    };
    const identityMod = await Test.createTestingModule({
      imports: [IdentityAppModule.forRoot(identityEnv)],
    }).compile();
    const identityApp = identityMod.createNestApplication();
    await identityApp.listen(0, '127.0.0.1');
    const identityAddr = identityApp.getHttpServer().address() as AddressInfo;
    const identityBaseUrl = `http://127.0.0.1:${identityAddr.port}`;

    const importEnv: Record<string, string | undefined> = {
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      IMPORT_SERVICE_PORT: '3002',
      POSTGRES_HOST: postgresHost,
      POSTGRES_PORT: String(postgresPort),
      POSTGRES_DB: 'bankrec',
      POSTGRES_SSL: 'false',
      IMPORT_DB_USER: 'import_svc',
      IMPORT_DB_PASSWORD: importDbPassword,
      RABBITMQ_URL: rabbitMqUrl,
      S3_ENDPOINT: s3Endpoint,
      S3_REGION: s3Region,
      S3_BUCKET: s3Bucket,
      S3_ACCESS_KEY: s3AccessKey,
      S3_SECRET_KEY: s3SecretKey,
      S3_FORCE_PATH_STYLE: 'true',
      JWKS_URI: `${identityBaseUrl}/.well-known/jwks.json`,
      JWT_ISSUER: 'bankrec-identity',
      JWT_AUDIENCE: 'bankrec-api',
      AUTH_DISABLED: 'false',
      PROCESSING_SERVICE_URL: 'http://127.0.0.1:1',
      INTERNAL_API_TOKEN: internalApiToken,
      OUTBOX_POLL_MS: '100',
      OUTBOX_BATCH: '50',
      ENABLE_WORKERS: 'true',
    };
    const importMod = await Test.createTestingModule({
      imports: [ImportAppModule.forRoot(importEnv)],
    }).compile();
    const importApp = importMod.createNestApplication();
    await importApp.listen(0, '127.0.0.1');
    const importAddr = importApp.getHttpServer().address() as AddressInfo;
    const importBaseUrl = `http://127.0.0.1:${importAddr.port}`;

    const identityPool = new Pool({
      host: postgresHost,
      port: postgresPort,
      database: 'bankrec',
      user: 'identity_svc',
      password: identityDbPassword,
      max: 5,
    });
    const importPool = new Pool({
      host: postgresHost,
      port: postgresPort,
      database: 'bankrec',
      user: 'import_svc',
      password: importDbPassword,
      max: 10,
    });
    const ledgerPool = new Pool({
      host: postgresHost,
      port: postgresPort,
      database: 'bankrec',
      user: 'ledger_svc',
      password: ledgerDbPassword,
      max: 10,
    });

    return {
      postgresHost,
      postgresPort,
      postgresDb: 'bankrec',
      identityDbUser: 'identity_svc',
      identityDbPassword,
      importDbUser: 'import_svc',
      importDbPassword,
      ledgerDbUser: 'ledger_svc',
      ledgerDbPassword,
      rabbitMqUrl,
      s3Endpoint,
      s3Region,
      s3Bucket,
      s3AccessKey,
      s3SecretKey,
      internalApiToken,
      identityBaseUrl,
      importBaseUrl,
      identityPool,
      importPool,
      ledgerPool,
      s3Client,
      identityApp,
      importApp,
      async issueToken(scope?: string): Promise<string> {
        const body = new URLSearchParams({
          grant_type: 'client_credentials',
          client_id: 'tc-client',
          client_secret: 'tc-client-secret',
          ...(scope ? { scope } : {}),
        });
        const res = await fetch(`${identityBaseUrl}/oauth/token`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: body.toString(),
        });
        if (!res.ok) {
          throw new Error(`Token request failed: HTTP ${res.status}`);
        }
        const json = (await res.json()) as { access_token: string };
        return json.access_token;
      },
      async uploadS3(key: string, body: Buffer): Promise<void> {
        await s3Client.send(
          new PutObjectCommand({
            Bucket: s3Bucket,
            Key: key,
            Body: body,
          }),
        );
      },
      async stop(): Promise<void> {
        await importApp.close().catch(() => undefined);
        await identityApp.close().catch(() => undefined);
        await Promise.all([
          identityPool.end().catch(() => undefined),
          importPool.end().catch(() => undefined),
          ledgerPool.end().catch(() => undefined),
        ]);
        s3Client.destroy();
        await Promise.all(containers.map((c) => c.stop().catch(() => undefined)));
      },
    };
  } catch (err: unknown) {
    await Promise.all(containers.map((c) => c.stop().catch(() => undefined)));
    throw err;
  }
}
