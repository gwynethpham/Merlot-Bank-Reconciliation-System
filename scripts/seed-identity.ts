import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import { Client } from 'pg';
import { z } from 'zod';

export const SeedIdentityEnvSchema = z.object({
  POSTGRES_HOST: z.string().min(1).default('127.0.0.1'),
  POSTGRES_PORT: z.coerce.number().int().min(1).max(65535).default(5432),
  POSTGRES_DB: z.string().min(1).default('bankrec'),
  IDENTITY_DB_USER: z.string().min(1).default('identity_svc'),
  IDENTITY_DB_PASSWORD: z.string().min(1),
  DEMO_CLIENT_ID: z.string().min(1).default('demo-client'),
  DEMO_CLIENT_SECRET: z.string().min(1),
  DEMO_CLIENT_SCOPES: z.string().default('imports:write imports:read'),
  BCRYPT_COST: z.coerce.number().int().min(4).max(14).default(10),
});

export type SeedIdentityConfig = z.infer<typeof SeedIdentityEnvSchema>;

export async function runSeedIdentity(config: SeedIdentityConfig): Promise<{
  readonly clientId: string;
  readonly scopes: readonly string[];
}> {
  const scopes = config.DEMO_CLIENT_SCOPES.trim()
    .split(/\s+/)
    .filter((scope) => scope.length > 0);
  const secretHash = await bcrypt.hash(config.DEMO_CLIENT_SECRET, config.BCRYPT_COST);

  const client = new Client({
    host: config.POSTGRES_HOST,
    port: config.POSTGRES_PORT,
    database: config.POSTGRES_DB,
    user: config.IDENTITY_DB_USER,
    password: config.IDENTITY_DB_PASSWORD,
  });

  await client.connect();
  try {
    await client.query(
      `INSERT INTO identity.oauth_clients (client_id, client_secret_hash, scopes, active)
       VALUES ($1, $2, $3::text[], true)
       ON CONFLICT (client_id) DO UPDATE
          SET client_secret_hash = EXCLUDED.client_secret_hash,
              scopes = EXCLUDED.scopes,
              active = true,
              updated_at = now()`,
      [config.DEMO_CLIENT_ID, secretHash, scopes],
    );
    return { clientId: config.DEMO_CLIENT_ID, scopes };
  } finally {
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

  const parsed = SeedIdentityEnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.map(String).join('.')}: ${issue.message}`)
      .join('; ');
    process.stderr.write(
      `${JSON.stringify({ level: 'error', event: 'seed_identity_config_invalid', details })}\n`,
    );
    process.exit(1);
  }

  const result = await runSeedIdentity(parsed.data);
  process.stdout.write(
    `${JSON.stringify({
      level: 'info',
      event: 'seed_identity_completed',
      clientId: result.clientId,
      scopes: result.scopes,
    })}\n`,
  );
}

if (isDirectExecution()) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(
      `${JSON.stringify({ level: 'error', event: 'seed_identity_failed', message })}\n`,
    );
    process.exit(1);
  });
}
