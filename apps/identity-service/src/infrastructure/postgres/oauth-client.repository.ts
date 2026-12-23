import type { Pool } from 'pg';
import type {
  OAuthClientRepositoryPort,
  UpsertOAuthClientInput,
} from '../../application/ports/oauth-client.repository.port.js';
import type { OAuthClient } from '../../domain/oauth-client.js';

interface DbOAuthClientRow {
  readonly client_id: string;
  readonly client_secret_hash: string;
  readonly scopes: string[];
  readonly active: boolean;
}

export class PostgresOAuthClientRepository implements OAuthClientRepositoryPort {
  constructor(private readonly pool: Pool) {}

  async findByClientId(clientId: string): Promise<OAuthClient | null> {
    const result = await this.pool.query<DbOAuthClientRow>(
      `SELECT client_id, client_secret_hash, scopes, active
         FROM identity.oauth_clients
        WHERE client_id = $1`,
      [clientId],
    );
    const row = result.rows[0];
    if (!row) {
      return null;
    }
    return {
      clientId: row.client_id,
      clientSecretHash: row.client_secret_hash,
      scopes: row.scopes,
      active: row.active,
    };
  }

  async upsertClient(input: UpsertOAuthClientInput): Promise<void> {
    await this.pool.query(
      `INSERT INTO identity.oauth_clients (client_id, client_secret_hash, scopes, active)
       VALUES ($1, $2, $3::text[], $4)
       ON CONFLICT (client_id) DO UPDATE
          SET client_secret_hash = EXCLUDED.client_secret_hash,
              scopes = EXCLUDED.scopes,
              active = EXCLUDED.active,
              updated_at = now()`,
      [input.clientId, input.clientSecretHash, [...input.scopes], input.active ?? true],
    );
  }
}
