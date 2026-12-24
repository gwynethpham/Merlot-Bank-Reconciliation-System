import 'reflect-metadata';
import { Controller, Get, Injectable, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import {
  SignJWT,
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  type CryptoKey,
  type JSONWebKeySet,
} from 'jose';
import request from 'supertest';
import {
  CurrentPrincipal,
  JWT_AUTH_OPTIONS_TOKEN,
  JwtAuthGuard,
  Public,
  Scopes,
  assertAuthConfigSafe,
  type AuthenticatedPrincipal,
  type JwtAuthOptions,
} from '../auth/index.js';
import { HealthController, HealthService, HEALTH_INDICATORS_TOKEN } from '../health/index.js';
import { ProblemDetailsExceptionFilter } from '../http/index.js';

@Controller('test-protected')
@Injectable()
class TestProtectedController {
  @Get('write')
  @Scopes('imports:write')
  writeEndpoint(@CurrentPrincipal() principal: AuthenticatedPrincipal): {
    uploadedBy: string;
    scopes: readonly string[];
  } {
    return { uploadedBy: principal.clientId, scopes: principal.scopes };
  }

  @Get('read')
  @Scopes('imports:read')
  readEndpoint(@CurrentPrincipal() principal: AuthenticatedPrincipal): { uploadedBy: string } {
    return { uploadedBy: principal.clientId };
  }

  @Get('public')
  @Public()
  publicEndpoint(): { open: boolean } {
    return { open: true };
  }
}

// RSA key generation and a full Nest app boot are CPU-bound; under parallel
// Jest workers they can exceed the 5s default even though they take ~1s alone.
const NEST_APP_TEST_TIMEOUT_MS = 30_000;

describe('JwtAuthGuard (P3-02: AC-4, AC-5)', () => {
  let privateKey: CryptoKey;
  let jwks: JSONWebKeySet;
  const kid = 'test-key-1';
  const issuer = 'bankrec-identity';
  const audience = 'bankrec-api';

  beforeAll(async () => {
    const pair = await generateKeyPair('RS256', { modulusLength: 2048, extractable: true });
    privateKey = pair.privateKey;
    const publicJwk = await exportJWK(pair.publicKey);
    jwks = {
      keys: [{ ...publicJwk, kid, alg: 'RS256', use: 'sig' }],
    };
  }, NEST_APP_TEST_TIMEOUT_MS);

  async function signToken(options: {
    clientId?: string;
    scope?: string;
    expiresIn?: string | number;
    issuer?: string;
    audience?: string;
    key?: CryptoKey;
  }): Promise<string> {
    const builder = new SignJWT({
      ...(options.clientId !== undefined ? { client_id: options.clientId } : {}),
      ...(options.scope !== undefined ? { scope: options.scope } : {}),
    })
      .setProtectedHeader({ alg: 'RS256', kid, typ: 'JWT' })
      .setIssuer(options.issuer ?? issuer)
      .setAudience(options.audience ?? audience)
      .setIssuedAt();

    if (options.clientId !== undefined) {
      builder.setSubject(options.clientId);
    }

    if (typeof options.expiresIn === 'number') {
      builder.setExpirationTime(options.expiresIn);
    } else {
      builder.setExpirationTime(options.expiresIn ?? '5m');
    }

    return builder.sign(options.key ?? privateKey);
  }

  async function createTestApp(authOptions: JwtAuthOptions) {
    @Module({
      controllers: [TestProtectedController, HealthController],
      providers: [
        { provide: APP_FILTER, useClass: ProblemDetailsExceptionFilter },
        { provide: JWT_AUTH_OPTIONS_TOKEN, useValue: authOptions },
        { provide: APP_GUARD, useClass: JwtAuthGuard },
        { provide: HEALTH_INDICATORS_TOKEN, useValue: [] },
        HealthService,
      ],
    })
    class GuardTestModule {}

    const moduleRef = await Test.createTestingModule({
      imports: [GuardTestModule],
    }).compile();

    const app = moduleRef.createNestApplication();
    await app.init();
    return app;
  }

  it(
    'AC-4: enforces 401 for missing/malformed/invalid/expired JWT, 403 for wrong scope, and extracts principal.clientId',
    async () => {
      const app = await createTestApp({
        getKey: createLocalJWKSet(jwks),
        issuer,
        audience,
      });

      try {
        const server = app.getHttpServer();

        // Missing token -> 401 RFC 9457
        const missingRes = await request(server).get('/test-protected/write');
        expect(missingRes.status).toBe(401);
        expect(missingRes.headers['content-type']).toContain('application/problem+json');

        // Malformed token -> 401
        const malformedRes = await request(server)
          .get('/test-protected/write')
          .set('Authorization', 'Bearer not-a-jwt');
        expect(malformedRes.status).toBe(401);
        expect(malformedRes.headers['content-type']).toContain('application/problem+json');

        // Wrong signature -> 401
        const otherPair = await generateKeyPair('RS256', { modulusLength: 2048 });
        const badSigToken = await signToken({
          clientId: 'client-a',
          scope: 'imports:write',
          key: otherPair.privateKey,
        });
        const badSigRes = await request(server)
          .get('/test-protected/write')
          .set('Authorization', `Bearer ${badSigToken}`);
        expect(badSigRes.status).toBe(401);

        // Expired token -> 401
        const expiredToken = await signToken({
          clientId: 'client-a',
          scope: 'imports:write',
          expiresIn: Math.floor(Date.now() / 1000) - 60,
        });
        const expiredRes = await request(server)
          .get('/test-protected/write')
          .set('Authorization', `Bearer ${expiredToken}`);
        expect(expiredRes.status).toBe(401);

        // Valid token with wrong scope -> 403
        const readOnlyToken = await signToken({
          clientId: 'client-reader',
          scope: 'imports:read',
        });
        const wrongScopeRes = await request(server)
          .get('/test-protected/write')
          .set('Authorization', `Bearer ${readOnlyToken}`);
        expect(wrongScopeRes.status).toBe(403);
        expect(wrongScopeRes.headers['content-type']).toContain('application/problem+json');

        // Valid token with matching scope -> 200 and principal client_id extracted
        const writeToken = await signToken({
          clientId: 'bank-ops-client',
          scope: 'imports:write imports:read',
        });
        const okRes = await request(server)
          .get('/test-protected/write')
          .set('Authorization', `Bearer ${writeToken}`);
        expect(okRes.status).toBe(200);
        expect(okRes.body).toEqual({
          uploadedBy: 'bank-ops-client',
          scopes: ['imports:write', 'imports:read'],
        });
      } finally {
        await app.close();
      }
    },
    NEST_APP_TEST_TIMEOUT_MS,
  );

  it(
    'AC-5: allows @Public() and /health/* routes without token, and rejects AUTH_DISABLED=true in production',
    async () => {
      expect(() =>
        assertAuthConfigSafe({
          authDisabled: true,
          nodeEnv: 'production',
        }),
      ).toThrow(/AUTH_DISABLED=true is forbidden when NODE_ENV=production/);

      expect(() =>
        assertAuthConfigSafe({
          authDisabled: false,
          nodeEnv: 'development',
        }),
      ).toThrow(/requires jwksUri or getKey/);

      const app = await createTestApp({
        getKey: createLocalJWKSet(jwks),
        issuer,
        audience,
      });

      try {
        const server = app.getHttpServer();

        const publicRes = await request(server).get('/test-protected/public');
        expect(publicRes.status).toBe(200);
        expect(publicRes.body).toEqual({ open: true });

        const liveRes = await request(server).get('/health/live');
        expect(liveRes.status).toBe(200);

        const readyRes = await request(server).get('/health/ready');
        expect(readyRes.status).toBe(200);
      } finally {
        await app.close();
      }
    },
    NEST_APP_TEST_TIMEOUT_MS,
  );
});
