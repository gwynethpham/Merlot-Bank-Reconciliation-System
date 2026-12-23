import type { JWK } from 'jose';

export const JWT_SIGNER_TOKEN = Symbol('JWT_SIGNER');

export interface SignAccessTokenInput {
  readonly clientId: string;
  readonly scopes: readonly string[];
}

export interface SignedAccessToken {
  readonly accessToken: string;
  readonly expiresIn: number;
}

export interface JwtSignerPort {
  signAccessToken(input: SignAccessTokenInput): Promise<SignedAccessToken>;
  getJwks(): { readonly keys: readonly JWK[] };
}
