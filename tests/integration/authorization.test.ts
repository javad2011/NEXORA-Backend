import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  OWNER_EMAIL,
  OWNER_PASSWORD,
  TEST_BOOTSTRAP_TOKEN,
  bearer,
  bootstrapOwner,
  createTestContext,
  loginOwner,
  resetDatabase,
} from '../helpers/context.js';
import type { TestContext } from '../helpers/context.js';

const PUBLIC_ROUTES = new Set([
  'POST /api/v1/bootstrap/owner',
  'POST /api/v1/auth/login',
  'POST /api/v1/auth/refresh',
  'POST /api/v1/auth/logout',
  'POST /api/v1/devices/pair',
  'POST /api/v1/devices/heartbeat',
]);

describe('route protection', () => {
  let context: TestContext;

  beforeAll(async () => {
    context = await createTestContext();
  });

  afterAll(async () => {
    await context.app.close();
  });

  beforeEach(async () => {
    await resetDatabase(context.database);
  });

  it('marks every non-public API route as requiring authentication', () => {
    const apiRoutes = context.app.routeRegistry.filter((route) => route.url.startsWith('/api/v1'));
    expect(apiRoutes.length).toBeGreaterThan(0);
    for (const route of apiRoutes) {
      const isPublic = route.methods.every((method) => PUBLIC_ROUTES.has(`${method} ${route.url}`));
      if (!isPublic) {
        expect(route.requireAuth, `${route.methods.join(',')} ${route.url}`).toBe(true);
      }
    }
  });

  it('rejects anonymous requests to every protected route', async () => {
    const protectedRoutes = context.app.routeRegistry.filter((route) => route.requireAuth);
    expect(protectedRoutes.length).toBeGreaterThan(0);
    for (const route of protectedRoutes) {
      for (const method of route.methods.filter((name) => name !== 'HEAD' && name !== 'OPTIONS')) {
        const response = await context.app.inject({ method: method as 'GET' | 'POST', url: route.url });
        expect(response.statusCode, `${method} ${route.url}`).toBe(401);
      }
    }
  });

  it('rejects revoked sessions on every protected route', async () => {
    await bootstrapOwner(context.app);
    const tokens = await loginOwner(context.app);
    await context.database.pool.query('update refresh_tokens set revoked_at = now()');
    const protectedRoutes = context.app.routeRegistry.filter((route) => route.requireAuth);
    for (const route of protectedRoutes) {
      for (const method of route.methods.filter((name) => name !== 'HEAD' && name !== 'OPTIONS')) {
        const response = await context.app.inject({
          method: method as 'GET' | 'POST',
          url: route.url,
          headers: bearer(tokens.accessToken),
        });
        expect(response.statusCode, `${method} ${route.url}`).toBe(401);
      }
    }
  });

  it('cannot create a second owner through any public route', async () => {
    await bootstrapOwner(context.app);
    const attempt = await context.app.inject({
      method: 'POST',
      url: '/api/v1/bootstrap/owner',
      headers: { 'x-bootstrap-token': TEST_BOOTSTRAP_TOKEN },
      payload: { email: 'intruder@example.test', password: OWNER_PASSWORD },
    });
    expect(attempt.statusCode).toBe(404);

    const login = await context.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'intruder@example.test', password: OWNER_PASSWORD },
    });
    expect(login.statusCode).toBe(401);

    const owners = await context.database.pool.query('select email from owners');
    expect(owners.rows).toEqual([{ email: OWNER_EMAIL }]);
  });
});
