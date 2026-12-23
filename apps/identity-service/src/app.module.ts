import {
  type DynamicModule,
  Inject,
  Injectable,
  Module,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import {
  AppLoggerService,
  BaseServiceEnvSchema,
  ENV_CONFIG_TOKEN,
  EnvConfigModule,
  HEALTH_INDICATORS_TOKEN,
  HealthController,
  HealthService,
  LoggingModule,
  MetricsModule,
  ProblemDetailsExceptionFilter,
  createPostgresHealthIndicator,
  type HealthIndicator,
} from '@bankrec/common';
import type { Pool } from 'pg';
import { z } from 'zod';
import { IssueTokenUseCase } from './application/issue-token.use-case.js';
import { JWT_SIGNER_TOKEN } from './application/ports/jwt-signer.port.js';
import {
  OAUTH_CLIENT_REPOSITORY_TOKEN,
  type OAuthClientRepositoryPort,
} from './application/ports/oauth-client.repository.port.js';
import { RsaJwtSigner } from './infrastructure/crypto/rsa-key-manager.js';
import { PostgresOAuthClientRepository } from './infrastructure/postgres/oauth-client.repository.js';
import { IDENTITY_PG_POOL_TOKEN, createIdentityPgPool } from './infrastructure/postgres/pg.pool.js';
import { seedDemoClient } from './infrastructure/seed/seed-demo-client.js';
import { TokenController } from './interface/http/token.controller.js';
import { TOKEN_RATE_LIMITER_TOKEN, TokenRateLimiter } from './interface/http/token-rate-limiter.js';

export const IdentityServiceEnvSchema = BaseServiceEnvSchema.extend({
  IDENTITY_SERVICE_PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  POSTGRES_HOST: z.string().min(1).default('127.0.0.1'),
  POSTGRES_PORT: z.coerce.number().int().min(1).max(65535).default(5432),
  POSTGRES_DB: z.string().min(1).default('bankrec'),
  POSTGRES_SSL: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  POSTGRES_SSL_CA_PATH: z
    .string()
    .optional()
    .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined)),
  IDENTITY_DB_USER: z.string().min(1).default('identity_svc'),
  IDENTITY_DB_PASSWORD: z.string().min(1),
  JWT_PRIVATE_KEY_PEM: z.string().optional(),
  JWT_KEY_ID: z.string().min(1).default('bankrec-key-1'),
  JWT_ISSUER: z.string().min(1).default('bankrec-identity'),
  JWT_AUDIENCE: z.string().min(1).default('bankrec-api'),
  JWT_TTL_SECONDS: z.coerce.number().int().min(60).max(86400).default(900),
  BCRYPT_COST: z.coerce.number().int().min(4).max(14).default(10),
  TOKEN_RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(60),
  TOKEN_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).default(60_000),
  DEMO_CLIENT_ID: z.string().optional(),
  DEMO_CLIENT_SECRET: z.string().optional(),
  DEMO_CLIENT_SCOPES: z.string().default('imports:write imports:read'),
}).superRefine((data, ctx) => {
  if (
    data.NODE_ENV === 'production' &&
    (!data.JWT_PRIVATE_KEY_PEM || !data.JWT_PRIVATE_KEY_PEM.trim())
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['JWT_PRIVATE_KEY_PEM'],
      message: 'JWT_PRIVATE_KEY_PEM is required when NODE_ENV=production',
    });
  }
});

export type IdentityServiceEnv = z.infer<typeof IdentityServiceEnvSchema>;

@Injectable()
export class IdentityServiceLifecycle implements OnModuleInit, OnApplicationShutdown {
  constructor(
    @Inject(ENV_CONFIG_TOKEN) private readonly config: IdentityServiceEnv,
    @Inject(JWT_SIGNER_TOKEN) private readonly signer: RsaJwtSigner,
    @Inject(OAUTH_CLIENT_REPOSITORY_TOKEN) private readonly repo: OAuthClientRepositoryPort,
    @Inject(IDENTITY_PG_POOL_TOKEN) private readonly pool: Pool,
    @Inject(AppLoggerService) private readonly logger: AppLoggerService,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.signer.initialize();

    const demoId = this.config.DEMO_CLIENT_ID?.trim() ?? '';
    const demoSecret = this.config.DEMO_CLIENT_SECRET?.trim() ?? '';
    if (this.config.NODE_ENV !== 'production' && demoId.length > 0 && demoSecret.length > 0) {
      const seeded = await seedDemoClient(this.repo, {
        clientId: demoId,
        clientSecret: demoSecret,
        scopesRaw: this.config.DEMO_CLIENT_SCOPES,
        bcryptCost: this.config.BCRYPT_COST,
      });
      this.logger.log(
        {
          event: 'demo_oauth_client_seeded',
          clientId: seeded.clientId,
          scopes: seeded.scopes,
        },
        IdentityServiceLifecycle.name,
      );
    }
  }

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end().catch(() => undefined);
  }
}

@Module({})
export class AppModule {
  static forRoot(
    env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env,
  ): DynamicModule {
    return {
      module: AppModule,
      imports: [
        EnvConfigModule.forRoot(IdentityServiceEnvSchema, { env }),
        LoggingModule.forRoot({
          service: 'identity-service',
          level: env['LOG_LEVEL'] ?? 'info',
        }),
        MetricsModule.forRoot({
          service: 'identity-service',
          ...(env['METRICS_INTERNAL_TOKEN']
            ? { internalToken: env['METRICS_INTERNAL_TOKEN'] }
            : {}),
        }),
      ],
      controllers: [HealthController, TokenController],
      providers: [
        {
          provide: APP_FILTER,
          useClass: ProblemDetailsExceptionFilter,
        },
        {
          provide: IDENTITY_PG_POOL_TOKEN,
          inject: [ENV_CONFIG_TOKEN],
          useFactory: (config: IdentityServiceEnv): Pool =>
            createIdentityPgPool({
              host: config.POSTGRES_HOST,
              port: config.POSTGRES_PORT,
              database: config.POSTGRES_DB,
              user: config.IDENTITY_DB_USER,
              password: config.IDENTITY_DB_PASSWORD,
              ssl: config.POSTGRES_SSL,
              ...(config.POSTGRES_SSL_CA_PATH ? { sslCaPath: config.POSTGRES_SSL_CA_PATH } : {}),
            }),
        },
        {
          provide: HEALTH_INDICATORS_TOKEN,
          inject: [IDENTITY_PG_POOL_TOKEN],
          useFactory: (pool: Pool): readonly HealthIndicator[] => [
            createPostgresHealthIndicator(pool),
          ],
        },
        HealthService,
        {
          provide: OAUTH_CLIENT_REPOSITORY_TOKEN,
          inject: [IDENTITY_PG_POOL_TOKEN],
          useFactory: (pool: Pool): OAuthClientRepositoryPort =>
            new PostgresOAuthClientRepository(pool),
        },
        {
          provide: JWT_SIGNER_TOKEN,
          inject: [ENV_CONFIG_TOKEN, AppLoggerService],
          useFactory: (config: IdentityServiceEnv, logger: AppLoggerService): RsaJwtSigner =>
            new RsaJwtSigner({
              ...(config.JWT_PRIVATE_KEY_PEM ? { privateKeyPem: config.JWT_PRIVATE_KEY_PEM } : {}),
              keyId: config.JWT_KEY_ID,
              issuer: config.JWT_ISSUER,
              audience: config.JWT_AUDIENCE,
              ttlSeconds: config.JWT_TTL_SECONDS,
              nodeEnv: config.NODE_ENV,
              logger: logger.raw,
            }),
        },
        {
          provide: TOKEN_RATE_LIMITER_TOKEN,
          inject: [ENV_CONFIG_TOKEN],
          useFactory: (config: IdentityServiceEnv): TokenRateLimiter =>
            new TokenRateLimiter({
              maxRequests: config.TOKEN_RATE_LIMIT_MAX,
              windowMs: config.TOKEN_RATE_LIMIT_WINDOW_MS,
            }),
        },
        IssueTokenUseCase,
        IdentityServiceLifecycle,
      ],
    };
  }
}
