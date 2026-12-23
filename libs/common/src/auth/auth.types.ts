import type { Request } from 'express';
import type { JWTVerifyGetKey } from 'jose';

export const JWT_AUTH_OPTIONS_TOKEN = Symbol('JWT_AUTH_OPTIONS');

export interface AuthenticatedPrincipal {
  readonly clientId: string;
  readonly scopes: readonly string[];
  readonly sub: string;
  readonly iss?: string;
  readonly aud?: string | readonly string[];
  readonly jti?: string;
  readonly exp?: number;
}

export interface JwtAuthOptions {
  readonly jwksUri?: string;
  readonly getKey?: JWTVerifyGetKey;
  readonly issuer?: string;
  readonly audience?: string;
  readonly authDisabled?: boolean;
  readonly nodeEnv?: string;
  readonly defaultDisabledClientId?: string;
  readonly defaultDisabledScopes?: readonly string[];
}

export interface AuthenticatedRequest extends Request {
  principal?: AuthenticatedPrincipal;
}
