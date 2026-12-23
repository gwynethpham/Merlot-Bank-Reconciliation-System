import {
  type CustomDecorator,
  type ExecutionContext,
  SetMetadata,
  UnauthorizedException,
  createParamDecorator,
} from '@nestjs/common';
import type { AuthenticatedPrincipal, AuthenticatedRequest } from './auth.types.js';

export const PUBLIC_ROUTE_KEY = 'bankrec:auth:public';
export const REQUIRED_SCOPES_KEY = 'bankrec:auth:scopes';

/**
 * Marks a controller or route handler as accessible without JWT authentication
 * (e.g. /health/live, /health/ready, /oauth/token, /.well-known/jwks.json).
 */
export function Public(): CustomDecorator<string> {
  return SetMetadata(PUBLIC_ROUTE_KEY, true);
}

/**
 * Declares OAuth2 scopes required to access a controller or route handler.
 */
export function Scopes(...scopes: readonly string[]): CustomDecorator<string> {
  return SetMetadata(REQUIRED_SCOPES_KEY, scopes);
}

/**
 * Parameter decorator extracting the verified OAuth2 principal attached by JwtAuthGuard.
 */
export const CurrentPrincipal = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthenticatedPrincipal => {
    const request = ctx.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!request.principal) {
      throw new UnauthorizedException('Authentication principal is not available');
    }
    return request.principal;
  },
);
