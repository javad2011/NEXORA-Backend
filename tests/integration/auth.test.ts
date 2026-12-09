import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  OWNER_EMAIL,
  OWNER_PASSWORD,
  bearer,
  bootstrapOwner,
  createTestContext,
  loginOwner,
  resetDatabase,
} from '../helpers/context.js';
import type { TestContext } from '../helpers/context.js';

describe('owner authentication', () => {
  let context: TestContext;

  beforeAll(async () => {
    context = await createTestContext({ LOGIN_MAX_FAILURES: '3', LOGIN_LOCKOUT_SECONDS: '60' });
  });

  afterAll(async () => {
    await context.app.close();
  });

  beforeEach(async () => {
    await resetDatabase(context.database);
    await bootstrapOwner(context.app);
  });

  function login(payload: Record<string, unknown>) {
    return context.app.inject({ method: 'POST', url: '/api/v1/auth/login', payload });
  }

  function refresh(refreshToken: string) {
    return context.app.inject({ method: 'POST', url: '/api/v1/auth/refresh', payload: { refreshToken } });
  }

  it('logs in and returns a usable token pair', async () => {
    const response = await login({ email: OWNER_EMAIL, password: OWNER_PASSWORD });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.tokenType).toBe('Bearer');
    expect(body.expiresIn).toBe(900);
    expect(typeof body.accessToken).toBe('string');
    expect(typeof body.refreshToken).toBe('string');

    const me = await context.app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: bearer(body.accessToken) });
    expect(me.statusCode).toBe(200);
    expect(me.json()).toMatchObject({ email: OWNER_EMAIL, totpEnabled: false });
    expect(me.body).not.toContain('password');
  });

  it('stores only a hash of the refresh token', async () => {
    const tokens = await loginOwner(context.app);
    const stored = await context.database.pool.query('select token_hash from refresh_tokens');
    expect(stored.rows).toHaveLength(1);
    expect(stored.rows[0].token_hash).not.toBe(tokens.refreshToken);
    expect(stored.rows[0].token_hash).toMatch(/^[0-9a-f]{64}$/u);
  });

  it('gives the same error for wrong passwords and unknown accounts', async () => {
    const wrongPassword = await login({ email: OWNER_EMAIL, password: 'definitely not the password' });
    const unknownAccount = await login({ email: 'nobody@example.test', password: 'definitely not the password' });
    expect(wrongPassword.statusCode).toBe(401);
    expect(unknownAccount.statusCode).toBe(401);
    expect(wrongPassword.json()).toEqual(unknownAccount.json());
    expect(wrongPassword.json().error.code).toBe('invalid_credentials');
  });

  it('locks the account after repeated failures and keeps responses identical', async () => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const response = await login({ email: OWNER_EMAIL, password: 'wrong password here' });
      expect(response.statusCode).toBe(401);
    }
    const locked = await login({ email: OWNER_EMAIL, password: OWNER_PASSWORD });
    expect(locked.statusCode).toBe(401);
    expect(locked.json().error.code).toBe('invalid_credentials');

    await context.database.pool.query('update owners set locked_until = now() - interval \'1 second\'');
    const unlocked = await login({ email: OWNER_EMAIL, password: OWNER_PASSWORD });
    expect(unlocked.statusCode).toBe(200);
  });

  it('records login failures and successes in the audit log', async () => {
    await login({ email: OWNER_EMAIL, password: 'wrong password here' });
    await loginOwner(context.app);
    const audit = await context.database.pool.query(
      "select action from audit_logs where action like 'auth.login_%' order by id",
    );
    expect(audit.rows.map((row) => row.action)).toEqual(['auth.login_failed', 'auth.login_succeeded']);
  });

  it('rotates refresh tokens', async () => {
    const first = await loginOwner(context.app);
    const rotated = await refresh(first.refreshToken);
    expect(rotated.statusCode).toBe(200);
    const second = rotated.json();
    expect(second.refreshToken).not.toBe(first.refreshToken);

    const me = await context.app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: bearer(second.accessToken) });
    expect(me.statusCode).toBe(200);
  });

  it('revokes the whole session when a used refresh token is replayed', async () => {
    const first = await loginOwner(context.app);
    const rotated = (await refresh(first.refreshToken)).json();

    const replay = await refresh(first.refreshToken);
    expect(replay.statusCode).toBe(401);
    expect(replay.json().error.code).toBe('invalid_refresh_token');

    const afterReplay = await refresh(rotated.refreshToken);
    expect(afterReplay.statusCode).toBe(401);

    const me = await context.app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: bearer(rotated.accessToken) });
    expect(me.statusCode).toBe(401);
    expect(me.json().error.code).toBe('session_revoked');

    const audit = await context.database.pool.query(
      "select count(*)::int as count from audit_logs where action = 'auth.refresh_reuse_detected'",
    );
    expect(audit.rows[0].count).toBe(1);
  });

  it('rejects unknown and expired refresh tokens', async () => {
    const unknown = await refresh('x'.repeat(43));
    expect(unknown.statusCode).toBe(401);

    const tokens = await loginOwner(context.app);
    await context.database.pool.query("update refresh_tokens set expires_at = now() - interval '1 minute'");
    const expired = await refresh(tokens.refreshToken);
    expect(expired.statusCode).toBe(401);
  });

  it('only one of several concurrent refreshes with the same token succeeds', async () => {
    const tokens = await loginOwner(context.app);
    const responses = await Promise.all([1, 2, 3, 4].map(() => refresh(tokens.refreshToken)));
    expect(responses.filter((response) => response.statusCode === 200)).toHaveLength(1);
  });

  it('logout revokes the session and its refresh tokens', async () => {
    const tokens = await loginOwner(context.app);
    const logout = await context.app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      payload: { refreshToken: tokens.refreshToken },
    });
    expect(logout.statusCode).toBe(204);

    const me = await context.app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: bearer(tokens.accessToken) });
    expect(me.statusCode).toBe(401);
    expect((await refresh(tokens.refreshToken)).statusCode).toBe(401);
  });

  it('logout with an unknown token still returns 204', async () => {
    const logout = await context.app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      payload: { refreshToken: 'y'.repeat(43) },
    });
    expect(logout.statusCode).toBe(204);
  });
});
