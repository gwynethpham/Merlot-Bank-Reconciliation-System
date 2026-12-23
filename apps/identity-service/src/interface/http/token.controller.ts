import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  Optional,
  Post,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import { Public } from '@bankrec/common';
import type { Request, Response } from 'express';
import {
  IssueTokenUseCase,
  type TokenResponseDto,
} from '../../application/issue-token.use-case.js';
import { JWT_SIGNER_TOKEN, type JwtSignerPort } from '../../application/ports/jwt-signer.port.js';
import { TOKEN_RATE_LIMITER_TOKEN, type TokenRateLimiter } from './token-rate-limiter.js';

interface TokenRequestBody {
  grant_type?: unknown;
  client_id?: unknown;
  client_secret?: unknown;
  scope?: unknown;
}

function asOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function parseBasicAuthHeader(
  header: string | undefined,
): { readonly clientId: string; readonly clientSecret: string } | null {
  if (!header) {
    return null;
  }
  const trimmed = header.trim();
  if (!/^Basic\b/i.test(trimmed)) {
    return null;
  }
  const match = /^Basic\s+([A-Za-z0-9+/=]+)$/i.exec(trimmed);
  if (!match || !match[1]) {
    throw new UnauthorizedException({
      title: 'Invalid Client',
      message: 'Malformed Basic authentication header',
    });
  }
  const decoded = Buffer.from(match[1], 'base64').toString('utf8');
  const colonIdx = decoded.indexOf(':');
  if (colonIdx === -1) {
    throw new UnauthorizedException({
      title: 'Invalid Client',
      message: 'Malformed Basic authentication header',
    });
  }
  const rawId = decoded.slice(0, colonIdx);
  const rawSecret = decoded.slice(colonIdx + 1);
  try {
    return {
      clientId: decodeURIComponent(rawId),
      clientSecret: decodeURIComponent(rawSecret),
    };
  } catch {
    return {
      clientId: rawId,
      clientSecret: rawSecret,
    };
  }
}

@Controller()
@Public()
export class TokenController {
  constructor(
    @Inject(IssueTokenUseCase) private readonly issueToken: IssueTokenUseCase,
    @Inject(JWT_SIGNER_TOKEN) private readonly jwtSigner: JwtSignerPort,
    @Optional() @Inject(TOKEN_RATE_LIMITER_TOKEN) private readonly rateLimiter?: TokenRateLimiter,
  ) {}

  @Post('oauth/token')
  @HttpCode(HttpStatus.OK)
  async issueOAuthToken(
    @Headers('authorization') authorization: string | undefined,
    @Body() body: TokenRequestBody | undefined,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<TokenResponseDto> {
    const basic = parseBasicAuthHeader(authorization);
    const bodyClientId = asOptionalString(body?.client_id);
    const bodyClientSecret = asOptionalString(body?.client_secret);

    if (basic && (bodyClientId !== undefined || bodyClientSecret !== undefined)) {
      if (bodyClientId !== basic.clientId || bodyClientSecret !== basic.clientSecret) {
        throw new BadRequestException({
          title: 'Invalid Request',
          message: 'Conflicting client authentication methods provided',
        });
      }
    }

    const clientId = basic ? basic.clientId : bodyClientId;
    const clientSecret = basic ? basic.clientSecret : bodyClientSecret;

    if (this.rateLimiter) {
      const callerIp = req.ip ?? req.socket?.remoteAddress ?? 'unknown';
      const trimmedClient = clientId?.trim().slice(0, 128) ?? '';
      // Dual-key enforcement (R-3): per-IP prevents random-client_id bcrypt CPU DoS,
      // while per-(IP, client_id) prevents cross-IP global lockout of a known client_id.
      const rateLimitKeys =
        trimmedClient.length > 0
          ? [`ip:${callerIp}`, `ip_client:${callerIp}:${trimmedClient}`]
          : [`ip:${callerIp}`];
      const decision = this.rateLimiter.consumeAll(rateLimitKeys);
      res.setHeader('X-RateLimit-Limit', String(decision.limit));
      res.setHeader('X-RateLimit-Remaining', String(decision.remaining));
      if (!decision.allowed) {
        res.setHeader('Retry-After', String(decision.retryAfterSeconds));
        throw new HttpException(
          {
            title: 'Too Many Requests',
            message: 'Token issuance rate limit exceeded; retry later',
          },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    }

    const tokenResponse = await this.issueToken.execute({
      grantType: asOptionalString(body?.grant_type),
      clientId,
      clientSecret,
      scope: asOptionalString(body?.scope),
    });

    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    return tokenResponse;
  }

  @Get('.well-known/jwks.json')
  getJwks(@Res({ passthrough: true }) res: Response): ReturnType<JwtSignerPort['getJwks']> {
    res.setHeader('Cache-Control', 'public, max-age=300');
    return this.jwtSigner.getJwks();
  }
}
