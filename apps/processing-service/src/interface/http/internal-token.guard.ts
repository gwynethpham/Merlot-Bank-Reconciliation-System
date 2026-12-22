import { createHash, timingSafeEqual } from 'node:crypto';
import {
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { AppLoggerService } from '@bankrec/common';
import type { Request } from 'express';

export const INTERNAL_TOKEN_VALUE = Symbol('INTERNAL_TOKEN_VALUE');

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

export function isInternalTokenValid(provided: string | undefined, expected: string): boolean {
  if (!provided || provided.length === 0 || expected.length === 0) {
    return false;
  }
  return timingSafeEqual(sha256(provided), sha256(expected));
}

@Injectable()
export class InternalTokenGuard implements CanActivate {
  constructor(
    @Inject(INTERNAL_TOKEN_VALUE) private readonly expectedToken: string,
    @Optional() @Inject(AppLoggerService) private readonly logger?: AppLoggerService,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    const provided = request.header('x-internal-token');
    if (!isInternalTokenValid(provided, this.expectedToken)) {
      this.logger?.warn(
        {
          event: 'internal_auth_failed',
          method: request.method,
          path: request.originalUrl || request.url,
          tokenProvided: Boolean(provided && provided.length > 0),
        },
        InternalTokenGuard.name,
      );
      throw new UnauthorizedException('Missing or invalid internal authentication token');
    }
    return true;
  }
}
