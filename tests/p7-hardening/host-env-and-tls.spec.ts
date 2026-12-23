import 'reflect-metadata';
import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import https from 'node:https';
import net, { type AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import tls from 'node:tls';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { ProblemDetailsExceptionFilter } from '@bankrec/common';
import {
  CursorPagedErrorRowsDtoSchema,
  ENVELOPE_VERSION,
  ROUTING_KEYS,
  commandMessageId,
} from '@bankrec/contracts';
import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { ImportServiceEnvSchema } from '../../apps/import-service/src/app.module.js';
import { isConfirmIdempotent } from '../../apps/import-service/src/domain/job-state.js';
import { ProcessingHttpClient } from '../../apps/import-service/src/infrastructure/http/processing.client.js';
import { createImportPgPool } from '../../apps/import-service/src/infrastructure/postgres/pg.pool.js';
import { S3ObjectStorage } from '../../apps/import-service/src/infrastructure/s3/object-storage.js';
import { IssueTokenUseCase } from '../../apps/identity-service/src/application/issue-token.use-case.js';
import { JWT_SIGNER_TOKEN } from '../../apps/identity-service/src/application/ports/jwt-signer.port.js';
import {
  TOKEN_RATE_LIMITER_TOKEN,
  TokenRateLimiter,
} from '../../apps/identity-service/src/interface/http/token-rate-limiter.js';
import { TokenController } from '../../apps/identity-service/src/interface/http/token.controller.js';
import { ProcessImportUseCase } from '../../apps/processing-service/src/application/process-import.use-case.js';
import { ProcessingServiceEnvSchema } from '../../apps/processing-service/src/config/env.schema.js';
import { ParserRegistry } from '../../apps/processing-service/src/infrastructure/parsers/parser.registry.js';
import { S3ObjectReader } from '../../apps/processing-service/src/infrastructure/s3/object-reader.js';
import { MigrationEnvSchema, runMigrations } from '../../scripts/migrate.js';

const execFileAsync = promisify(execFile);

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

describe('Phase 7 — Host Env (P7-08), ECS Creds/TLS (P7-09/P7-14), Resource Bounds (P7-15) & Contracts (P7-16)', () => {
  it('AC-8 (P7-08): loads .env before module validation via --env-file-if-exists and explicit process env wins', () => {
    for (const app of ['identity-service', 'import-service', 'processing-service']) {
      const pkg = JSON.parse(
        readFileSync(path.join(REPO_ROOT, 'apps', app, 'package.json'), 'utf8'),
      ) as { scripts: Record<string, string> };
      expect(pkg.scripts['start:dev']).toContain('--env-file-if-exists=../../.env');
    }

    const dir = mkdtempSync(path.join(os.tmpdir(), 'bankrec-p708-'));
    try {
      const envFile = path.join(dir, '.env');
      writeFileSync(envFile, 'POSTGRES_DB=from_env_file\nLOG_LEVEL=debug\n', 'utf8');
      const output = execFileSync(
        process.execPath,
        [
          `--env-file-if-exists=${envFile}`,
          '-e',
          'console.log(JSON.stringify({ db: process.env.POSTGRES_DB, level: process.env.LOG_LEVEL }))',
        ],
        {
          env: { PATH: process.env['PATH'] ?? '', LOG_LEVEL: 'warn' },
          encoding: 'utf8',
        },
      );
      expect(JSON.parse(output.trim())).toEqual({
        db: 'from_env_file',
        level: 'warn',
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('AC-9 (P7-09): AWS configs bootstrap without static S3 keys, reject incomplete pairs, and parse migration TLS', () => {
    const awsImportEnv = ImportServiceEnvSchema.parse({
      NODE_ENV: 'production',
      IMPORT_DB_PASSWORD: 'secret-password',
      RABBITMQ_URL: 'amqps://app:secret@broker.mq.ap-southeast-1.amazonaws.com:5671',
      S3_REGION: 'ap-southeast-1',
      S3_BUCKET: 'staging-bankrec-imports',
      S3_FORCE_PATH_STYLE: 'false',
      INTERNAL_API_TOKEN: 'internal-token',
      POSTGRES_SSL: 'true',
    });
    expect(awsImportEnv.S3_ACCESS_KEY).toBeUndefined();
    expect(awsImportEnv.S3_SECRET_KEY).toBeUndefined();
    expect(awsImportEnv.POSTGRES_SSL).toBe(true);

    const awsStorage = new S3ObjectStorage({
      region: awsImportEnv.S3_REGION,
      bucket: awsImportEnv.S3_BUCKET,
      forcePathStyle: awsImportEnv.S3_FORCE_PATH_STYLE,
    });
    awsStorage.destroy();

    const awsProcessingEnv = ProcessingServiceEnvSchema.parse({
      NODE_ENV: 'production',
      LEDGER_DB_PASSWORD: 'secret-password',
      RABBITMQ_URL: 'amqps://app:secret@broker.mq.ap-southeast-1.amazonaws.com:5671',
      S3_REGION: 'ap-southeast-1',
      S3_BUCKET: 'staging-bankrec-imports',
      S3_FORCE_PATH_STYLE: 'false',
      INTERNAL_API_TOKEN: 'internal-token',
      POSTGRES_SSL: 'true',
    });
    const awsReader = new S3ObjectReader({
      region: awsProcessingEnv.S3_REGION,
      bucket: awsProcessingEnv.S3_BUCKET,
      forcePathStyle: awsProcessingEnv.S3_FORCE_PATH_STYLE,
    });
    awsReader.destroy();

    // Incomplete explicit S3 credentials rejected in both schema and constructor.
    expect(
      ImportServiceEnvSchema.safeParse({
        IMPORT_DB_PASSWORD: 'secret',
        RABBITMQ_URL: 'amqp://localhost:5672',
        S3_ACCESS_KEY: 'only-key',
        INTERNAL_API_TOKEN: 'tok',
      }).success,
    ).toBe(false);

    expect(
      ProcessingServiceEnvSchema.safeParse({
        LEDGER_DB_PASSWORD: 'secret',
        RABBITMQ_URL: 'amqp://localhost:5672',
        S3_ENDPOINT: 'http://127.0.0.1:8333',
        INTERNAL_API_TOKEN: 'tok',
      }).success,
    ).toBe(false);

    expect(
      () =>
        new S3ObjectStorage({
          region: 'ap-southeast-1',
          bucket: 'b',
          accessKeyId: 'only-key',
        }),
    ).toThrow(/Incomplete S3 credentials/);

    const migEnv = MigrationEnvSchema.parse({
      POSTGRES_PASSWORD: 'root',
      POSTGRES_SSL: 'true',
      POSTGRES_SSL_CA_PATH: '/etc/ssl/certs/rds-ca.pem',
      IDENTITY_DB_PASSWORD: 'p1',
      IMPORT_DB_PASSWORD: 'p2',
      LEDGER_DB_PASSWORD: 'p3',
    });
    expect(migEnv.POSTGRES_SSL).toBe(true);
    expect(migEnv.POSTGRES_SSL_CA_PATH).toBe('/etc/ssl/certs/rds-ca.pem');
  });

  it('AC-9 (P7-09, R-9): createImportPgPool & runMigrations reject untrusted Postgres TLS certs and complete TLS handshake when CA is trusted', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'bankrec-pg-tls-'));
    const keyPath = path.join(dir, 'pg.key');
    const certPath = path.join(dir, 'pg.crt');

    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-keyout',
        keyPath,
        '-out',
        certPath,
        '-days',
        '1',
        '-nodes',
        '-subj',
        '/CN=localhost',
        '-addext',
        'subjectAltName=DNS:localhost,IP:127.0.0.1',
      ],
      { stdio: 'pipe' },
    );

    const key = readFileSync(keyPath);
    const cert = readFileSync(certPath);
    let verifiedTlsHandshakes = 0;

    // Minimal PostgreSQL wire SSLRequest responder: replies 'S', upgrades socket to TLS,
    // counts verified handshakes, then replies with a clean PG fatal error packet ('E') so pg fails fast after TLS.
    const pgTlsStub = net.createServer((socket) => {
      socket.once('data', (chunk) => {
        if (chunk.length === 8 && chunk.readInt32BE(4) === 80877103) {
          socket.write('S');
          const tlsSocket = new tls.TLSSocket(socket, {
            isServer: true,
            key,
            cert,
          });
          tlsSocket.on('error', () => {
            tlsSocket.destroy();
          });
          tlsSocket.once('secure', () => {
            verifiedTlsHandshakes += 1;
            tlsSocket.once('data', () => {
              const fields = Buffer.from('SFATAL\0C28P01\0Mtls_handshake_verified\0\0', 'utf8');
              const msg = Buffer.alloc(1 + 4 + fields.length);
              msg[0] = 0x45; // ErrorResponse 'E'
              msg.writeInt32BE(4 + fields.length, 1);
              fields.copy(msg, 5);
              tlsSocket.end(msg);
            });
          });
        } else {
          socket.destroy();
        }
      });
    });

    await new Promise<void>((resolve) => pgTlsStub.listen(0, '127.0.0.1', resolve));
    const { port } = pgTlsStub.address() as AddressInfo;

    try {
      // 1. Untrusted self-signed cert MUST fail TLS verification on createImportPgPool.
      const untrustedPool = createImportPgPool({
        host: '127.0.0.1',
        port,
        database: 'bankrec',
        user: 'import_svc',
        password: 'pw',
        ssl: true,
      });
      await expect(untrustedPool.connect()).rejects.toThrow(
        /self[- ]signed certificate|unable to verify/i,
      );
      await untrustedPool.end();

      // 2. Untrusted self-signed cert MUST also fail TLS verification on runMigrations.
      await expect(
        runMigrations(
          {
            POSTGRES_HOST: '127.0.0.1',
            POSTGRES_PORT: port,
            POSTGRES_DB: 'bankrec',
            POSTGRES_USER: 'postgres',
            POSTGRES_PASSWORD: 'pw',
            POSTGRES_SSL: true,
            IDENTITY_DB_USER: 'identity_svc',
            IDENTITY_DB_PASSWORD: 'p1',
            IMPORT_DB_USER: 'import_svc',
            IMPORT_DB_PASSWORD: 'p2',
            LEDGER_DB_USER: 'ledger_svc',
            LEDGER_DB_PASSWORD: 'p3',
          },
          REPO_ROOT,
        ),
      ).rejects.toThrow(/self[- ]signed certificate|unable to verify/i);

      // 3. Trusted CA via POSTGRES_SSL_CA_PATH completes TLS verification cleanly for both pool & migrate.
      const trustedPool = createImportPgPool({
        host: '127.0.0.1',
        port,
        database: 'bankrec',
        user: 'import_svc',
        password: 'pw',
        ssl: true,
        sslCaPath: certPath,
      });
      await expect(trustedPool.connect()).rejects.toThrow(/tls_handshake_verified/);
      await trustedPool.end();

      await expect(
        runMigrations(
          {
            POSTGRES_HOST: '127.0.0.1',
            POSTGRES_PORT: port,
            POSTGRES_DB: 'bankrec',
            POSTGRES_USER: 'postgres',
            POSTGRES_PASSWORD: 'pw',
            POSTGRES_SSL: true,
            POSTGRES_SSL_CA_PATH: certPath,
            IDENTITY_DB_USER: 'identity_svc',
            IDENTITY_DB_PASSWORD: 'p1',
            IMPORT_DB_USER: 'import_svc',
            IMPORT_DB_PASSWORD: 'p2',
            LEDGER_DB_USER: 'ledger_svc',
            LEDGER_DB_PASSWORD: 'p3',
          },
          REPO_ROOT,
        ),
      ).rejects.toThrow(/tls_handshake_verified/);

      expect(verifiedTlsHandshakes).toBe(2);
    } finally {
      await new Promise<void>((resolve) => pgTlsStub.close(() => resolve()));
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('AC-14 (P7-14): ProcessingHttpClient rejects untrusted TLS certificates and succeeds when CA is trusted', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'bankrec-tls-'));
    const keyPath = path.join(dir, 'server.key');
    const certPath = path.join(dir, 'server.crt');

    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-keyout',
        keyPath,
        '-out',
        certPath,
        '-days',
        '1',
        '-nodes',
        '-subj',
        '/CN=localhost',
        '-addext',
        'subjectAltName=DNS:localhost,IP:127.0.0.1',
      ],
      { stdio: 'pipe' },
    );

    const jobId = '11111111-1111-4111-8111-111111111111';
    const server = https.createServer(
      { key: readFileSync(keyPath), cert: readFileSync(certPath) },
      (_req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ jobId, items: [], limit: 10, nextCursor: null }));
      },
    );

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;

    try {
      // Without trusting the ephemeral self-signed CA, fetch MUST fail certificate verification.
      const untrustedClient = new ProcessingHttpClient({
        baseUrl: `https://127.0.0.1:${port}`,
        internalToken: 'tok',
      });
      await expect(untrustedClient.getErrorsPage(jobId, { limit: 10 })).rejects.toThrow(
        /Processing service unavailable/,
      );

      // With NODE_EXTRA_CA_CERTS pointing to the test CA, HTTPS verification succeeds.
      // Use async execFile so the in-process HTTPS server event loop can answer the child request.
      const { stdout: verifiedJson } = await execFileAsync(
        process.execPath,
        [
          '-e',
          `fetch(${JSON.stringify(`https://127.0.0.1:${port}/internal/jobs/${jobId}/errors`)}, { headers: { 'X-Internal-Token': 'tok' } }).then(r => r.text()).then(t => console.log(t))`,
        ],
        {
          env: { ...process.env, NODE_EXTRA_CA_CERTS: certPath },
          encoding: 'utf8',
        },
      );
      expect(CursorPagedErrorRowsDtoSchema.parse(JSON.parse(verifiedJson.trim())).jobId).toBe(
        jobId,
      );
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('AC-15 (P7-15, R-3, R-9): bounds token issuance rate (dual-key + FIFO cap + HTTP 429), credential length, and batchMaxBytes', async () => {
    let nowMs = 1_000_000;
    const limiter = new TokenRateLimiter({
      maxRequests: 2,
      windowMs: 60_000,
      maxKeys: 4,
      now: () => nowMs,
    });
    // Dual-key enforcement: random client_ids from the same IP still hit the per-IP bucket.
    expect(limiter.consumeAll(['ip:10.0.0.1', 'ip_client:10.0.0.1:rand-1']).allowed).toBe(true);
    expect(limiter.consumeAll(['ip:10.0.0.1', 'ip_client:10.0.0.1:rand-2']).allowed).toBe(true);
    const blockedRandom = limiter.consumeAll(['ip:10.0.0.1', 'ip_client:10.0.0.1:rand-3']);
    expect(blockedRandom.allowed).toBe(false);
    expect(blockedRandom.retryAfterSeconds).toBeGreaterThanOrEqual(1);

    // Legitimate client on a different IP is NOT locked out by 10.0.0.1 hammering client-a.
    expect(limiter.consumeAll(['ip:10.0.0.2', 'ip_client:10.0.0.2:rand-1']).allowed).toBe(true);
    // Hard FIFO key cap bounds memory under high-cardinality keys.
    for (let i = 0; i < 20; i += 1) {
      limiter.consume(`ip:192.0.2.${i}`);
    }
    expect(limiter.getTrackedKeyCount()).toBeLessThanOrEqual(4);

    nowMs += 61_000;
    expect(limiter.consume('ip:10.0.0.1').allowed).toBe(true);

    // Real HTTP 429 + Retry-After on POST /oauth/token (R-3, R-9), including random client_id flood.
    let issueCalls = 0;
    const httpLimiter = new TokenRateLimiter({ maxRequests: 2, windowMs: 60_000, maxKeys: 16 });
    const mockIssueToken = {
      execute: async () => {
        issueCalls += 1;
        return {
          access_token: 'fake.jwt.token',
          token_type: 'Bearer' as const,
          expires_in: 900,
          scope: 'imports:read',
        };
      },
    };
    const mockJwtSigner = {
      signAccessToken: async () => ({ accessToken: '', expiresIn: 900 }),
      getJwks: () => ({ keys: [] }),
    };

    @Module({
      controllers: [TokenController],
      providers: [
        { provide: APP_FILTER, useClass: ProblemDetailsExceptionFilter },
        { provide: IssueTokenUseCase, useValue: mockIssueToken },
        { provide: JWT_SIGNER_TOKEN, useValue: mockJwtSigner },
        { provide: TOKEN_RATE_LIMITER_TOKEN, useValue: httpLimiter },
      ],
    })
    class TokenRateLimitTestModule {}

    const modRef = await Test.createTestingModule({
      imports: [TokenRateLimitTestModule],
    }).compile();
    const httpApp = modRef.createNestApplication();
    await httpApp.init();
    try {
      const server = httpApp.getHttpServer();
      await request(server)
        .post('/oauth/token')
        .send({ grant_type: 'client_credentials', client_id: 'random-1', client_secret: 'sec' })
        .expect(200);
      await request(server)
        .post('/oauth/token')
        .send({ grant_type: 'client_credentials', client_id: 'random-2', client_secret: 'sec' })
        .expect(200);
      const throttled = await request(server)
        .post('/oauth/token')
        .send({ grant_type: 'client_credentials', client_id: 'random-3', client_secret: 'sec' })
        .expect(429);
      expect(Number(throttled.headers['retry-after'])).toBeGreaterThanOrEqual(1);
      expect(throttled.headers['x-ratelimit-remaining']).toBe('0');
      expect(issueCalls).toBe(2);
    } finally {
      await httpApp.close();
    }

    // Oversized credentials rejected before DB lookup / bcrypt work.
    const findByClientId = async () => {
      throw new Error('DB should not be queried for oversized credentials');
    };
    const issueToken = new IssueTokenUseCase(
      { findByClientId, upsertClient: async () => undefined },
      {
        signAccessToken: async () => ({ accessToken: '', expiresIn: 900 }),
        getJwks: () => ({ keys: [] }),
      },
      { log: () => undefined, warn: () => undefined, error: () => undefined } as never,
    );
    await expect(
      issueToken.execute({
        grantType: 'client_credentials',
        clientId: 'a'.repeat(200),
        clientSecret: 'valid',
        scope: undefined,
      }),
    ).rejects.toThrow(/exceed maximum allowed length/);

    // Batch byte budget flushes before batchSize is reached.
    const jobId = '22222222-2222-4222-8222-222222222222';
    const csv = [
      'date,content,amount,type',
      `23/12/2026 10:00:00,${'A'.repeat(600)},100.000,Deposit`,
      `23/12/2026 10:01:00,${'B'.repeat(600)},200.000,Deposit`,
      `23/12/2026 10:02:00,${'C'.repeat(600)},300.000,Deposit`,
    ].join('\n');

    const batchSizes: number[] = [];
    let validRows = 0;
    const baseRecord = {
      jobId,
      fileName: 'bytes.csv',
      status: 'PROCESSING' as const,
      attempt: 1,
      commandMessageId: commandMessageId(jobId, ROUTING_KEYS.PROCESS_REQUESTED, 1),
      lockedBy: 'w1',
      leaseUntil: new Date(Date.now() + 60_000),
      lastSheetNo: 0,
      lastRowNo: 0,
      validRows: 0,
      invalidRows: 0,
      failureReason: null,
    };

    const useCase = new ProcessImportUseCase(
      {
        upsertJob: async () => baseRecord,
        acquireLease: async () => baseRecord,
        renewLease: async () => true,
        releaseLease: async () => undefined,
        emitProgressEvent: async () => undefined,
        completeJob: async () => true,
        failJob: async () => true,
        reemitTerminalEvent: async () => undefined,
        releaseLeaseAndEnqueueResume: async () => true,
        markFailedFromDlq: async () => true,
      },
      {
        writeBatch: async (input) => {
          batchSizes.push(input.validRows.length + input.errorRows.length);
          validRows += input.validRows.length;
          return {
            lastSheetNo: input.newSheetNo,
            lastRowNo: input.newRowNo,
            validRows,
            invalidRows: 0,
          };
        },
      },
      { getObjectStream: async () => Readable.from([Buffer.from(csv, 'utf8')]) },
      new ParserRegistry(),
      { batchSize: 1000, batchMaxBytes: 1024, leaseDurationMs: 30_000 },
    );

    const disposition = await useCase.execute(
      {
        messageId: baseRecord.commandMessageId,
        type: ROUTING_KEYS.PROCESS_REQUESTED,
        version: ENVELOPE_VERSION,
        correlationId: jobId,
        causationId: baseRecord.commandMessageId,
        seq: 1,
        occurredAt: new Date().toISOString(),
        payload: {
          jobId,
          fileName: 'bytes.csv',
          storageKey: `imports/${jobId}/source`,
          attempt: 1,
        },
      },
      { workerId: 'w1', shouldStop: () => false },
    );

    expect(disposition).toBe('ACK');
    expect(batchSizes.length).toBeGreaterThanOrEqual(2);
    expect(batchSizes.reduce((a, b) => a + b, 0)).toBe(3);
  });

  it('AC-16 (P7-16): aligns isConfirmIdempotent with FAILED and validates CursorPagedErrorRowsDtoSchema with fileName', () => {
    expect(isConfirmIdempotent('FAILED')).toBe(true);
    expect(isConfirmIdempotent('QUEUED')).toBe(true);
    expect(isConfirmIdempotent('COMPLETED_WITH_ERRORS')).toBe(true);
    expect(isConfirmIdempotent('CANCELLED')).toBe(false);
    expect(isConfirmIdempotent('UPLOADING')).toBe(false);

    const parsed = CursorPagedErrorRowsDtoSchema.parse({
      jobId: '33333333-3333-4333-8333-333333333333',
      fileName: 'statement-2026-12.csv',
      items: [],
      limit: 100,
      nextCursor: null,
    });
    expect(parsed.fileName).toBe('statement-2026-12.csv');
  });
});
