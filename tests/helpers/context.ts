import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { loadEnv } from '../../src/config/env.js';
import type { Env } from '../../src/config/env.js';
import { createDatabase } from '../../src/db/client.js';
import type { DatabaseHandle } from '../../src/db/client.js';
import { runMigrations } from '../../src/db/migrator.js';

export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://nexora@127.0.0.1:5433/nexora_test';
export const TEST_BOOTSTRAP_TOKEN = 'test-bootstrap-token-0123456789abcdef0123456789';
export const TEST_JWT_SECRET = 'test-only-jwt-secret-0123456789abcdef0123456789';
export const OWNER_EMAIL = 'owner@example.test';
export const OWNER_PASSWORD = 'correct horse battery staple';

export function buildTestEnv(overrides: Record<string, string> = {}): Env {
  return loadEnv({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: TEST_DATABASE_URL,
    JWT_ACCESS_SECRET: TEST_JWT_SECRET,
    ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
    BOOTSTRAP_TOKEN: TEST_BOOTSTRAP_TOKEN,
    ARGON2_MEMORY_KIB: '1024',
    ARGON2_TIME_COST: '2',
    ARGON2_PARALLELISM: '1',
    RATE_LIMIT_GLOBAL_MAX: '100000',
    AUTH_RATE_LIMIT_MAX: '100000',
    ...overrides,
  });
}

export interface TestContext {
  app: FastifyInstance;
  env: Env;
  database: DatabaseHandle;
}

export async function resetDatabase(database: DatabaseHandle): Promise<void> {
  await database.pool.query(
    'TRUNCATE audit_logs, device_pairings, devices, totp_recovery_codes, refresh_tokens, bootstrap_state, owners RESTART IDENTITY CASCADE',
  );
}

export async function createTestContext(overrides: Record<string, string> = {}): Promise<TestContext> {
  const env = buildTestEnv(overrides);
  await runMigrations(env);
  const database = createDatabase(env);
  const app = await buildApp({ env, database });
  await resetDatabase(database);
  return { app, env, database };
}

export async function bootstrapOwner(app: FastifyInstance): Promise<void> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/bootstrap/owner',
    headers: { 'x-bootstrap-token': TEST_BOOTSTRAP_TOKEN },
    payload: { email: OWNER_EMAIL, password: OWNER_PASSWORD },
  });
  if (response.statusCode !== 201) {
    throw new Error(`Bootstrap failed in test helper: ${response.statusCode} ${response.body}`);
  }
}

export interface LoginTokens {
  accessToken: string;
  refreshToken: string;
}

export async function loginOwner(app: FastifyInstance): Promise<LoginTokens> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { email: OWNER_EMAIL, password: OWNER_PASSWORD },
  });
  if (response.statusCode !== 200) {
    throw new Error(`Login failed in test helper: ${response.statusCode} ${response.body}`);
  }
  return response.json<LoginTokens>();
}

export function bearer(accessToken: string): Record<string, string> {
  return { authorization: `Bearer ${accessToken}` };
}
