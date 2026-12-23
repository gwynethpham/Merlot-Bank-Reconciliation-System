import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { createRemoteJWKSet, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from 'jose';
import { AppLoggerService } from '../logging/app-logger.service.js';
import { PUBLIC_ROUTE_KEY, REQUIRED_SCOPES_KEY } from './auth.decorators.js';
import {
  JWT_AUTH_OPTIONS_TOKEN,
  type AuthenticatedPrincipal,
  type AuthenticatedRequest,
  type JwtAuthOptions,
} from './auth.types.js';

function extractBearerToken(authHeader: string | undefined): string | null {
  if (!authHeader) {
    return null;
  }
  const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
  if (!match || !match[1]) {
    return null;
  }
  return match[1];
}

function parseScopes(payload: JWTPayload): string[] {
  const scopeClaim = payload['scope'];
  if (typeof scopeClaim === 'string') {
    return scopeClaim
      .split(/\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
  }
  const scpClaim = payload['scp'];
  if (Array.isArray(scpClaim)) {
    return scpClaim
      .filter((s): s is string => typeof s === 'string')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
  }
  return [];
}

function extractClientId(payload: JWTPayload): string | null {
  const clientId = payload['client_id'];
  if (typeof clientId === 'string' && clientId.trim().length > 0) {
    return clientId.trim();
  }
  if (typeof payload.sub === 'string' && payload.sub.trim().length > 0) {
    return payload.sub.trim();
  }
  return null;
}

export function assertAuthConfigSafe(options: JwtAuthOptions): void {
  const env = (options.nodeEnv ?? process.env['NODE_ENV'] ?? 'development').toLowerCase();
  if (options.authDisabled && env === 'production') {
    throw new Error('AUTH_DISABLED=true is forbidden when NODE_ENV=production');
  }
  if (!options.authDisabled && !options.getKey && !options.jwksUri) {
    throw new Error('JwtAuthGuard requires jwksUri or getKey when authentication is enabled');
  }
}

@Injectable()
export class JwtAuthGuard implements CanActivate {
  private readonly keyResolver: JWTVerifyGetKey | null;

  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(JWT_AUTH_OPTIONS_TOKEN) private readonly options: JwtAuthOptions,
    @Optional() @Inject(AppLoggerService) private readonly logger?: AppLoggerService,
  ) {
    assertAuthConfigSafe(options);

    if (options.authDisabled) {
      this.keyResolver = null;
    } else if (options.getKey) {
      this.keyResolver = options.getKey;
    } else if (options.jwksUri) {
      this.keyResolver = createRemoteJWKSet(new URL(options.jwksUri), {
        cooldownDuration: 30_000,
        cacheMaxAge: 300_000,
      });
    } else {
      this.keyResolver = null;
    }
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(PUBLIC_ROUTE_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const requiredScopes =
      this.reflector.getAllAndOverride<readonly string[]>(REQUIRED_SCOPES_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? [];

    if (this.options.authDisabled) {
      assertAuthConfigSafe(this.options);
      const clientId = this.options.defaultDisabledClientId ?? 'test-client';
      const scopes = this.options.defaultDisabledScopes ?? ['imports:write', 'imports:read'];
      const principal: AuthenticatedPrincipal = {
        clientId,
        scopes,
        sub: clientId,
      };
      request.principal = principal;
      this.enforceScopes(principal, requiredScopes);
      return true;
    }

    const token = extractBearerToken(request.headers.authorization);
    if (!token) {
      throw new UnauthorizedException('Missing or invalid Bearer token');
    }

    if (!this.keyResolver) {
      throw new UnauthorizedException('JWT verification is not configured');
    }

    let payload: JWTPayload;
    try {
      const verified = await jwtVerify(token, this.keyResolver, {
        algorithms: ['RS256'],
        ...(this.options.issuer ? { issuer: this.options.issuer } : {}),
        ...(this.options.audience ? { audience: this.options.audience } : {}),
      });
      payload = verified.payload;
    } catch (err: unknown) {
      this.logger?.warn(
        {
          event: 'jwt_auth_rejected',
          errorName: err instanceof Error ? err.name : typeof err,
        },
        JwtAuthGuard.name,
      );
      throw new UnauthorizedException('Invalid or expired access token');
    }

    const clientId = extractClientId(payload);
    if (!clientId) {
      throw new UnauthorizedException('Access token is missing client_id claim');
    }

    const principal: AuthenticatedPrincipal = {
      clientId,
      scopes: parseScopes(payload),
      sub: typeof payload.sub === 'string' && payload.sub.length > 0 ? payload.sub : clientId,
      ...(typeof payload.iss === 'string' ? { iss: payload.iss } : {}),
      ...(payload.aud !== undefined ? { aud: payload.aud } : {}),
      ...(typeof payload.jti === 'string' ? { jti: payload.jti } : {}),
      ...(typeof payload.exp === 'number' ? { exp: payload.exp } : {}),
    };

    request.principal = principal;
    this.enforceScopes(principal, requiredScopes);
    return true;
  }

  private enforceScopes(
    principal: AuthenticatedPrincipal,
    requiredScopes: readonly string[],
  ): void {
    if (requiredScopes.length === 0) {
      return;
    }
    const granted = new Set(principal.scopes);
    const missing = requiredScopes.filter((scope) => !granted.has(scope));
    if (missing.length > 0) {
      this.logger?.warn(
        {
          event: 'jwt_scope_denied',
          clientId: principal.clientId,
          missingScopes: missing,
        },
        JwtAuthGuard.name,
      );
      throw new ForbiddenException('Insufficient scope');
    }
  }
}
