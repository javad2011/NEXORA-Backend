import { z } from 'zod';

const booleanString = z
  .enum(['true', 'false'])
  .default('false')
  .transform((value) => value === 'true');

const certificatePem = z.string().transform((value, ctx) => {
  const trimmed = value.trim();
  const pem = trimmed.includes('-----BEGIN CERTIFICATE-----')
    ? trimmed
    : Buffer.from(trimmed, 'base64').toString('utf8').trim();
  if (!pem.startsWith('-----BEGIN CERTIFICATE-----') || !pem.includes('-----END CERTIFICATE-----')) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'must be a PEM certificate or its standard base64 encoding',
    });
    return z.NEVER;
  }
  return pem;
});

const databaseShape = {
  DATABASE_URL: z
    .string()
    .url()
    .refine((value) => /^postgres(ql)?:\/\//u.test(value), 'must start with postgres:// or postgresql://'),
  DATABASE_SSL: booleanString,
  DATABASE_SSL_REJECT_UNAUTHORIZED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((value) => value === 'true'),
  // Trusted CA for providers whose server certificate is not in the public roots.
  // Accepts PEM text or its standard base64 encoding (easier to store as one env var).
  DATABASE_SSL_CA: certificatePem.optional(),
  // Explicit, per-environment opt-in for providers that require TLS with a self-signed
  // certificate and publish no CA (for example Render internal connections).
  // Without this flag the app refuses to start, so TLS is never silently unverified.
  DATABASE_SSL_ALLOW_UNVERIFIED: booleanString,
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
      MIGRATIONS_DIR: z.string().min(1).default('drizzle'),
    // Opt-in for hosts without a pre-deploy step (for example Render's free plan).
    // Migrations run under an advisory lock, so several instances cannot collide.
    RUN_MIGRATIONS_ON_START: booleanString,
  MIGRATION_LOCK_TIMEOUT_SECONDS: z.coerce.number().int().min(1).max(3600).default(60),
};

const encryptionKey = z.string().transform((value, ctx) => {
  const key = Buffer.from(value, 'base64');
  if (key.length !== 32 || key.toString('base64') !== value.trim()) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'must be the standard base64 encoding of exactly 32 random bytes',
    });
    return z.NEVER;
  }
  return key;
});

const allowedOrigins = z
  .string()
  .default('')
  .transform((value) =>
    value
      .split(',')
      .map((origin) => origin.trim())
      .filter((origin) => origin.length > 0),
  )
  .refine(
    (origins) => origins.every((origin) => origin !== '*' && /^https?:\/\/[^/\s]+$/u.test(origin)),
    'must be a comma-separated list of explicit http(s) origins without paths; wildcards are not allowed',
  );

export function assertSslConfig(value: {
  DATABASE_SSL: boolean;
  DATABASE_SSL_REJECT_UNAUTHORIZED: boolean;
  DATABASE_SSL_ALLOW_UNVERIFIED: boolean;
}): string | null {
  if (value.DATABASE_SSL && !value.DATABASE_SSL_REJECT_UNAUTHORIZED && !value.DATABASE_SSL_ALLOW_UNVERIFIED) {
    return 'DATABASE_SSL_REJECT_UNAUTHORIZED=false requires DATABASE_SSL_ALLOW_UNVERIFIED=true. Set DATABASE_SSL_CA instead when a trusted CA certificate is available.';
  }
  return null;
}

export const databaseEnvSchema = z.object(databaseShape).superRefine((value, ctx) => {
  const issue = assertSslConfig(value);
  if (issue !== null) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['DATABASE_SSL_ALLOW_UNVERIFIED'],
      message: issue,
    });
  }
});

export const envSchema = z
  .object({
    ...databaseShape,
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    HOST: z.string().min(1).default('0.0.0.0'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    TRUST_PROXY: booleanString,
    // Header a trusted host sets with the real client address (for example
    // cf-connecting-ip behind Cloudflare on Render). Unset means use the socket address.
    TRUSTED_CLIENT_IP_HEADER: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z0-9-]+$/u, 'must be a lower-case HTTP header name')
      .optional(),
    ALLOWED_ORIGINS: allowedOrigins,
    BODY_LIMIT_BYTES: z.coerce.number().int().min(1024).max(10_485_760).default(65_536),
    RATE_LIMIT_GLOBAL_MAX: z.coerce.number().int().min(1).max(1_000_000).default(300),
    RATE_LIMIT_WINDOW_SECONDS: z.coerce.number().int().min(1).max(3600).default(60),
    AUTH_RATE_LIMIT_MAX: z.coerce.number().int().min(1).max(100_000).default(10),
    JWT_ACCESS_SECRET: z.string().min(32),
    JWT_ISSUER: z.string().min(1).default('nexora-backend'),
    JWT_AUDIENCE: z.string().min(1).default('nexora-dashboard'),
    ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
    REFRESH_TOKEN_TTL_SECONDS: z.coerce.number().int().min(3600).max(7_776_000).default(2_592_000),
    ENCRYPTION_KEY: encryptionKey,
    BOOTSTRAP_TOKEN: z.string().min(32).optional(),
    SVIX_API_KEY: z.string().min(1).optional(),
    // splain API key for narrated explainer videos. Optional: without it the splain client is disabled.
    SPLAIN_API_KEY: z.string().min(1).optional(),
    // 1Send transactional email key. Optional: absent or `mock` means mock mode and no send.
    ONESEND_KEY: z.string().min(1).optional(),
    // Switches the owner sign-up confirmation email on. Off by default.
    ONESEND_SIGNUP_EMAILS_ENABLED: booleanString,
    LOGIN_MAX_FAILURES: z.coerce.number().int().min(1).max(100).default(5),
    LOGIN_LOCKOUT_SECONDS: z.coerce.number().int().min(1).max(86_400).default(900),
    TOTP_ISSUER: z.string().min(1).max(50).default('NEXORA'),
    DEVICE_PRESENCE_TTL_SECONDS: z.coerce.number().int().min(30).max(3600).default(120),
    COMMAND_EXPIRY_SECONDS: z.coerce.number().int().min(30).max(86_400).default(300),
    ARGON2_MEMORY_KIB: z.coerce.number().int().min(8).max(1_048_576).default(19_456),
    ARGON2_TIME_COST: z.coerce.number().int().min(1).max(10).default(2),
    ARGON2_PARALLELISM: z.coerce.number().int().min(1).max(16).default(1),
  })
  .superRefine((value, ctx) => {
    const sslIssue = assertSslConfig(value);
    if (sslIssue !== null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['DATABASE_SSL_ALLOW_UNVERIFIED'],
        message: sslIssue,
      });
    }
    if (value.NODE_ENV === 'production' && value.ARGON2_MEMORY_KIB < 19_456) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['ARGON2_MEMORY_KIB'],
        message: 'must be at least 19456 when NODE_ENV is production',
      });
    }
  });

export type Env = z.output<typeof envSchema>;
export type DatabaseEnv = z.output<typeof databaseEnvSchema>;
export type EnvSource = Record<string, string | undefined>;

function cleanSource(source: EnvSource): Record<string, string> {
  const cleaned: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) {
    if (value !== undefined && value.trim() !== '') {
      cleaned[key] = value;
    }
  }
  return cleaned;
}

function parseOrThrow<Schema extends z.ZodTypeAny>(schema: Schema, source: EnvSource): z.output<Schema> {
  const result = schema.safeParse(cleanSource(source));
  if (!result.success) {
    const lines = result.error.issues.map((issue) => `  - ${issue.path.join('.') || 'env'}: ${issue.message}`);
    throw new Error(`Invalid environment configuration:\n${lines.join('\n')}`);
  }
  return result.data;
}

export function loadEnv(source: EnvSource = process.env): Env {
  return parseOrThrow(envSchema, source);
}

export function loadDatabaseEnv(source: EnvSource = process.env): DatabaseEnv {
  return parseOrThrow(databaseEnvSchema, source);
}
