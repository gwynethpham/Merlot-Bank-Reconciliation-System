import bcrypt from 'bcryptjs';
import type { OAuthClientRepositoryPort } from '../../application/ports/oauth-client.repository.port.js';
import { parseScopeString } from '../../domain/oauth-client.js';

export interface SeedDemoClientOptions {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly scopesRaw: string;
  readonly bcryptCost: number;
}

export async function seedDemoClient(
  repo: OAuthClientRepositoryPort,
  options: SeedDemoClientOptions,
): Promise<{ readonly clientId: string; readonly scopes: readonly string[] }> {
  const scopes = parseScopeString(options.scopesRaw);
  const hash = await bcrypt.hash(options.clientSecret, options.bcryptCost);
  await repo.upsertClient({
    clientId: options.clientId,
    clientSecretHash: hash,
    scopes,
    active: true,
  });
  return { clientId: options.clientId, scopes };
}
