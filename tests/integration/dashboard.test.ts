import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestContext } from '../helpers/context.js';
import type { TestContext } from '../helpers/context.js';

describe('dashboard hosting and CORS', () => {
  let context: TestContext;

  beforeAll(async () => {
    context = await createTestContext({ ALLOWED_ORIGINS: 'http://localhost:5173' });
  });

  afterAll(async () => {
    await context.app.close();
  });

  it('redirects the root path to the dashboard', async () => {
    const response = await context.app.inject({ method: 'GET', url: '/' });
    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe('/dashboard/');
  });

  it('serves the dashboard entry page', async () => {
    const response = await context.app.inject({ method: 'GET', url: '/dashboard/' });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('text/html');
    expect(response.body).toContain('NEXORA');
    expect(response.body).not.toContain('JWT_ACCESS_SECRET');
  });

  it('keeps the JSON error shape for unknown API routes', async () => {
    const response = await context.app.inject({ method: 'GET', url: '/api/v1/does-not-exist' });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ error: { code: 'not_found', message: 'Not found' } });
  });

  it('allows the device and bootstrap headers in CORS preflight', async () => {
    const response = await context.app.inject({
      method: 'OPTIONS',
      url: '/api/v1/devices/heartbeat',
      headers: {
        origin: 'http://localhost:5173',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'x-device-token, authorization',
      },
    });
    expect(response.statusCode).toBeLessThan(300);
    const allowHeaders = String(response.headers['access-control-allow-headers'] ?? '').toLowerCase();
    expect(allowHeaders).toContain('x-device-token');
    expect(allowHeaders).toContain('authorization');
  });

  it('still rejects unknown origins in CORS preflight', async () => {
    const response = await context.app.inject({
      method: 'OPTIONS',
      url: '/api/v1/auth/login',
      headers: { origin: 'http://evil.example', 'access-control-request-method': 'POST' },
    });
    expect(response.headers['access-control-allow-origin']).toBeUndefined();
  });
});
