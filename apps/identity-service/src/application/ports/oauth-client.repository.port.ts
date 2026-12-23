import type { OAuthClient } from '../../domain/oauth-client.js';

export const OAUTH_CLIENT_REPOSITORY_TOKEN = Symbol('OAUTH_CLIENT_REPOSITORY');

export interface UpsertOAuthClientInput {
  readonly clientId: string;
  readonly clientSecretHash: string;
  readonly scopes: readonly string[];
  readonly active?: boolean;
}

export interface OAuthClientRepositoryPort {
  findByClientId(clientId: string): Promise<OAuthClient | null>;
  upsertClient(input: UpsertOAuthClientInput): Promise<void>;
}
