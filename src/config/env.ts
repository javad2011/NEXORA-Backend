import { z } from 'zod';
import { DEFAULT_DATABASE_SCHEMA, resolveDatabaseSchema } from '../db/schema-name.js';

const booleanString = z
  .enum(['true', 'false'])
  .default('false')
  .transform((value) => value === 'true');

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  TRUST_PROXY: booleanString,
  ALLOWED_ORIGINS: z.string().default('').transform((value) =>
    value
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item.length > 0),
  ),
  BODY_LIMIT_BYTES: z.coerce.number().int().min(1024).max(10 * 1024 * 1024).default(65536),
  RATE_LIMIT_GLOBAL_MAX: z.coerce.number().int().min(1).default(300),
  RATE_LIMIT_WINDOW_SECONDS: z.coerce.number().int().min(1).default(60),
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(20),

  DATABASE_URL: z
    .string()
    .url()
    .refine((value) => /^postgres(ql)?:\/\//u.test(value), 'must start with postgres:// or postgresql://'),
  DATABASE_SCHEMA: z
    .string()
    .default(DEFAULT_DATABASE_SCHEMA)
    .transform((value) => resolveDatabaseSchema(value)),
  DATABASE_SSL: booleanString,
  DATABASE_SSL_REJECT_UNAUTHORIZED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((value) => value === 'true'),
  DATABASE_SSL_CA: z.string().optional(),
  DATABASE_SSL_ALLOW_UNVERIFIED: booleanString,
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(50).default(10),
  MIGRATIONS_DIR: z.string().default('drizzle/messenger'),
  MIGRATION_LOCK_TIMEOUT_SECONDS: z.coerce.number().int().min(1).max(600).default(60),
  RUN_MIGRATIONS_ON_START: booleanString,

  JWT_ACCESS_SECRET: z.string().min(32),
  JWT_ISSUER: z.string().default('nexora-messenger'),
  JWT_AUDIENCE: z.string().default('nexora-messenger-web'),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
  REFRESH_TOKEN_TTL_SECONDS: z.coerce.number().int().min(3600).max(90 * 24 * 3600).default(30 * 24 * 3600),

  ARGON2_MEMORY_KIB: z.coerce.number().int().min(8192).default(19456),
  ARGON2_TIME_COST: z.coerce.number().int().min(2).max(10).default(2),
  ARGON2_PARALLELISM: z.coerce.number().int().min(1).max(8).default(1),
});

export type Env = z.output<typeof envSchema>;
export type DatabaseEnv = Pick<
  Env,
  | 'DATABASE_URL'
  | 'DATABASE_SCHEMA'
  | 'DATABASE_SSL'
  | 'DATABASE_SSL_REJECT_UNAUTHORIZED'
  | 'DATABASE_SSL_CA'
  | 'DATABASE_SSL_ALLOW_UNVERIFIED'
  | 'DATABASE_POOL_MAX'
  | 'MIGRATIONS_DIR'
  | 'MIGRATION_LOCK_TIMEOUT_SECONDS'
>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(`Invalid environment variable ${issue?.path.join('.') ?? 'unknown'}: ${issue?.message ?? 'invalid value'}`);
  }
  if (parsed.data.DATABASE_SSL_REJECT_UNAUTHORIZED === false && !parsed.data.DATABASE_SSL_ALLOW_UNVERIFIED) {
    throw new Error('DATABASE_SSL_ALLOW_UNVERIFIED must be true when DATABASE_SSL_REJECT_UNAUTHORIZED is false');
  }
  return parsed.data;
}
