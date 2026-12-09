import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { createDatabase } from '../../src/db/client.js';
import { createJwtService } from '../../src/security/jwt.js';
import { TEST_JWT_SECRET, buildTestEnv } from '../helpers/context.js';

const UNREACHABLE_DATABASE = 'postgres://nexora@127.0.0.1:1/unreachable';

async function createApp(overrides: Record<string, string> = {}): Promise<FastifyInstance> {
  const env = buildTestEnv({ DATABASE_URL: UNREACHABLE_DATABASE, ...overrides });
  return buildApp({ env, database: createDatabase(env) });
}

describe('application without a database', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await createApp();
  });

  afterAll(async () => {
    await app.close();
  });

  it('serves liveness without touching the database', async () => {
    const response = await app.inject({ method: 'GET', url: '/health' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok' });
  });

  it('reports not ready when the database is unreachable', async () => {
    const response = await app.inject({ method: 'GET', url: '/ready' });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({
      status: 'not_ready',
      checks: { database: 'unavailable', migrations: 'unknown' },
    });
  });

  it('returns a JSON 404 for unknown routes', async () => {
    const response = await app.inject({ method: 'GET', url: '/nope' });
    expect(response.statusCode).toBe(404);
    expect(response.json().error.code).toBe('not_found');
  });

  it('sets security and cache headers', async () => {
    const response = await app.inject({ method: 'GET', url: '/health' });
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['cache-control']).toBe('no-store');
  });

  it('rejects invalid login bodies before any database work', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'not-an-email', password: '' },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('validation_error');
  });

  it('rejects unknown fields in request bodies', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'owner@example.test', password: 'x', extra: true },
    });
    expect(response.statusCode).toBe(400);
  });

  it('rejects login bodies that send both second factors', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'owner@example.test', password: 'x', totpCode: '123456', recoveryCode: 'ABCD-EFGH-IJKL-MNOP' },
    });
    expect(response.statusCode).toBe(400);
  });

  it('rejects protected routes without a token', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/v1/auth/me' });
    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe('unauthorized');
  });

  it('rejects garbage bearer tokens', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: 'Bearer garbage' },
    });
    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe('invalid_token');
  });

  it('rejects tokens signed with a different secret', async () => {
    const foreign = createJwtService({
      secret: `${TEST_JWT_SECRET}-different`,
      issuer: 'nexora-backend',
      audience: 'nexora-dashboard',
      accessTtlSeconds: 900,
    });
    const token = await foreign.signAccessToken({
      ownerId: '11111111-1111-4111-8111-111111111111',
      sessionId: '22222222-2222-4222-8222-222222222222',
    });
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(401);
  });

  it('does not register a public owner registration route', async () => {
    const response = await app.inject({ method: 'POST', url: '/api/v1/auth/register', payload: {} });
    expect(response.statusCode).toBe(404);
  });
});

describe('request limits', () => {
  it('rejects bodies above BODY_LIMIT_BYTES', async () => {
    const app = await createApp({ BODY_LIMIT_BYTES: '1024' });
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { email: 'owner@example.test', password: 'x'.repeat(4096) },
      });
      expect(response.statusCode).toBe(413);
    } finally {
      await app.close();
    }
  });

  it('rate limits authentication routes per client', async () => {
    const app = await createApp({ AUTH_RATE_LIMIT_MAX: '2' });
    try {
      const statuses: number[] = [];
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const response = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: {} });
        statuses.push(response.statusCode);
      }
      expect(statuses).toEqual([400, 400, 429]);
    } finally {
      await app.close();
    }
  });
});
