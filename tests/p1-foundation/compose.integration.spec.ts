import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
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
import amqplib from 'amqplib';
import dotenv from 'dotenv';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
dotenv.config({ path: path.join(REPO_ROOT, '.env') });

interface ComposePublisher {
  URL: string;
  TargetPort: number;
  PublishedPort: number;
  Protocol: string;
}

interface ComposePsRow {
  Service: string;
  State: string;
  Health: string;
  ExitCode: number;
  Publishers?: ComposePublisher[];
}

interface ComposeConfigPort {
  host_ip?: string;
  published?: string | number;
  target?: number;
}

interface ComposeConfig {
  services: Record<string, { image?: string; ports?: ComposeConfigPort[] }>;
}

describe('P1-05 Docker Compose Backing Services', () => {
  it('AC-15: runs healthy postgres:18, rabbitmq:4.2-management (active consumer_timeout), seaweedfs, and migrate exited 0 (R-5)', () => {
    const composeText = readFileSync(path.join(REPO_ROOT, 'docker-compose.yml'), 'utf8');
    expect(composeText).toContain('image: postgres:18');
    expect(composeText).toContain(':/var/lib/postgresql');
    expect(composeText).toContain('image: rabbitmq:4.2-management');
    expect(composeText).toContain('image: chrislusf/seaweedfs');

    const psRaw = execFileSync('docker', ['compose', 'ps', '-a', '--format', 'json'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    const rows: ComposePsRow[] = psRaw
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as ComposePsRow);

    const byService = new Map(rows.map((r) => [r.Service, r]));
    expect(byService.get('postgres')?.Health).toBe('healthy');
    expect(byService.get('rabbitmq')?.Health).toBe('healthy');
    expect(byService.get('seaweedfs')?.Health).toBe('healthy');
    expect(byService.get('migrate')?.State).toBe('exited');
    expect(byService.get('migrate')?.ExitCode).toBe(0);

    // Verify active consumer_timeout inside the live RabbitMQ runtime (not just on-disk file)
    const activeTimeout = execFileSync(
      'docker',
      [
        'compose',
        'exec',
        '-T',
        'rabbitmq',
        'rabbitmqctl',
        'eval',
        'application:get_env(rabbit, consumer_timeout).',
      ],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    ).trim();
    expect(activeTimeout).toContain('{ok,3600000}');
  });

  it('AC-16: binds all published ports to 127.0.0.1 only and responds on AMQP, RabbitMQ UI, and SeaweedFS S3 (R-5)', async () => {
    // 1. Validate resolved compose config ports (catches both quoted and unquoted YAML ports)
    const configRaw = execFileSync('docker', ['compose', 'config', '--format', 'json'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    const resolvedConfig = JSON.parse(configRaw) as ComposeConfig;
    const configuredPorts = Object.values(resolvedConfig.services).flatMap(
      (svc) => svc.ports ?? [],
    );
    expect(configuredPorts.length).toBeGreaterThanOrEqual(4);
    for (const port of configuredPorts) {
      expect(port.host_ip).toBe('127.0.0.1');
    }

    // 2. Validate live container Publishers from docker compose ps
    const psRaw = execFileSync('docker', ['compose', 'ps', '--format', 'json'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    const livePublishers = psRaw
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .flatMap((line) => (JSON.parse(line) as ComposePsRow).Publishers ?? [])
      .filter((pub) => pub.PublishedPort > 0);
    expect(livePublishers.length).toBeGreaterThanOrEqual(4);
    for (const pub of livePublishers) {
      expect(pub.URL).toBe('127.0.0.1');
    }

    // 3. Probe RabbitMQ AMQP on 127.0.0.1:5672
    const rabbitUser = process.env['RABBITMQ_USER'] ?? 'bankrec';
    const rabbitPass = process.env['RABBITMQ_PASSWORD'] ?? 'local_dev_rabbitmq_password';
    const rabbitPort = process.env['RABBITMQ_PORT'] ?? '5672';
    const rabbitMgmtPort = process.env['RABBITMQ_MGMT_PORT'] ?? '15672';

    const amqpUrl = `amqp://${encodeURIComponent(rabbitUser)}:${encodeURIComponent(rabbitPass)}@127.0.0.1:${rabbitPort}`;
    const conn = await amqplib.connect(amqpUrl);
    await conn.close();

    // 4. Probe RabbitMQ Management UI on 127.0.0.1:15672
    const authHeader = `Basic ${Buffer.from(`${rabbitUser}:${rabbitPass}`).toString('base64')}`;
    const rmqRes = await fetch(`http://127.0.0.1:${rabbitMgmtPort}/api/overview`, {
      headers: { Authorization: authHeader },
    });
    expect(rmqRes.status).toBe(200);

    // 5. Probe SeaweedFS S3 on 127.0.0.1:8333
    const s3Endpoint = process.env['S3_ENDPOINT'] ?? 'http://127.0.0.1:8333';
    const s3Bucket = process.env['S3_BUCKET'] ?? 'bankrec-imports';
    const s3 = new S3Client({
      endpoint: s3Endpoint,
      region: process.env['S3_REGION'] ?? 'ap-southeast-1',
      forcePathStyle: true,
      credentials: {
        accessKeyId: process.env['S3_ACCESS_KEY'] ?? 'local_dev_s3_access_key',
        secretAccessKey: process.env['S3_SECRET_KEY'] ?? 'local_dev_s3_secret_key',
      },
    });

    try {
      await s3.send(new HeadBucketCommand({ Bucket: s3Bucket }));
    } catch {
      await s3.send(new CreateBucketCommand({ Bucket: s3Bucket }));
    }

    const key = `smoke-tests/p1-05-${Date.now()}.txt`;
    const bodyText = 'bankrec-seaweedfs-smoke';

    try {
      await s3.send(
        new PutObjectCommand({
          Bucket: s3Bucket,
          Key: key,
          Body: bodyText,
          ContentType: 'text/plain',
        }),
      );

      const getRes = await s3.send(new GetObjectCommand({ Bucket: s3Bucket, Key: key }));
      const downloaded = await getRes.Body?.transformToString();
      expect(downloaded).toBe(bodyText);
    } finally {
      await s3.send(new DeleteObjectCommand({ Bucket: s3Bucket, Key: key })).catch(() => undefined);
      s3.destroy();
    }
  });
});
