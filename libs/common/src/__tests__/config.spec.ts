import { Test } from '@nestjs/testing';
import { z } from 'zod';
import {
  BaseServiceEnvSchema,
  ConfigValidationError,
  ENV_CONFIG_TOKEN,
  EnvConfigModule,
  parseConfig,
} from '../index.js';

const SampleEnvSchema = BaseServiceEnvSchema.extend({
  PORT: z.coerce.number().int().min(1).max(65535),
  DATABASE_URL: z.string().url(),
});

describe('Zod Config Module', () => {
  it('AC-9: parses valid environment variables into a typed object', () => {
    const config = parseConfig(SampleEnvSchema, {
      NODE_ENV: 'test',
      LOG_LEVEL: 'debug',
      PORT: '3002',
      DATABASE_URL: 'postgres://import_svc:secret@127.0.0.1:5432/bankrec',
    });

    expect(config).toEqual({
      NODE_ENV: 'test',
      LOG_LEVEL: 'debug',
      PORT: 3002,
      DATABASE_URL: 'postgres://import_svc:secret@127.0.0.1:5432/bankrec',
    });
  });

  it('AC-9: throws ConfigValidationError listing invalid/missing env vars', () => {
    let caught: unknown;
    try {
      parseConfig(SampleEnvSchema, {
        PORT: 'not-a-port',
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ConfigValidationError);
    const err = caught as ConfigValidationError;
    expect(err.issues.map((i) => i.path)).toEqual(expect.arrayContaining(['PORT', 'DATABASE_URL']));
    expect(err.message).toContain('PORT');
    expect(err.message).toContain('DATABASE_URL');
  });

  it('AC-9: EnvConfigModule fails fast on invalid env and injects parsed config on valid env', async () => {
    expect(() => EnvConfigModule.forRoot(SampleEnvSchema, { env: {} })).toThrow(
      ConfigValidationError,
    );

    const moduleRef = await Test.createTestingModule({
      imports: [
        EnvConfigModule.forRoot(SampleEnvSchema, {
          env: { PORT: '3001', DATABASE_URL: 'postgres://localhost:5432/bankrec' },
        }),
      ],
    }).compile();

    const injected = moduleRef.get<z.infer<typeof SampleEnvSchema>>(ENV_CONFIG_TOKEN);
    expect(injected.PORT).toBe(3001);
    await moduleRef.close();
  });
});
