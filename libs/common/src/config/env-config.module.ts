import { type DynamicModule, Module } from '@nestjs/common';
import type { z } from 'zod';
import { parseConfig } from './parse-config.js';

export const ENV_CONFIG_TOKEN = Symbol('ENV_CONFIG');

@Module({})
export class EnvConfigModule {
  static forRoot<TSchema extends z.ZodType>(
    schema: TSchema,
    options?: {
      env?: NodeJS.ProcessEnv | Record<string, string | undefined>;
      token?: symbol | string;
    },
  ): DynamicModule {
    const parsedConfig = parseConfig(schema, options?.env ?? process.env);
    const provideToken = options?.token ?? ENV_CONFIG_TOKEN;

    return {
      module: EnvConfigModule,
      global: true,
      providers: [
        {
          provide: provideToken,
          useValue: parsedConfig,
        },
      ],
      exports: [provideToken],
    };
  }
}
