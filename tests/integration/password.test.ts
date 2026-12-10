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

const NEW_PASSWORD = 'a-much-better-password-42';

describe('password change', () => {
  let context: TestContext;

  beforeAll(async () => {
    context = await createTestContext();
  });

  afterAll(async () => {
    await context.app.close();
  });

  beforeEach(async () => {
    await resetDatabase(context.database);
    await bootstrapOwner(context.app);
  });

  function change(accessToken: string, payload: Record<string, unknown>) {
    return context.app.inject({
      method: 'POST',
      url: '/api/v1/auth/password',
      headers: bearer(accessToken),
      payload,
    });
  }

  function login(password: string) {
    return context.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: OWNER_EMAIL, password },
    });
  }

  it('requires an access token', async () => {
    const response = await context.app.inject({
      method: 'POST',
      url: '/api/v1/auth/password',
      payload: { currentPassword: OWNER_PASSWORD, newPassword: NEW_PASSWORD },
    });
    expect(response.statusCode).toBe(401);
  });

  it('rejects a wrong current password', async () => {
    const tokens = await loginOwner(context.app);
    const response = await change(tokens.accessToken, {
      currentPassword: 'wrong-password-value',
      newPassword: NEW_PASSWORD,
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('invalid_current_password');
    expect((await login(OWNER_PASSWORD)).statusCode).toBe(200);
  });

  it('rejects a short or unchanged password', async () => {
    const tokens = await loginOwner(context.app);
    const short = await change(tokens.accessToken, { currentPassword: OWNER_PASSWORD, newPassword: 'short' });
    expect(short.statusCode).toBe(400);
    expect(short.json().error.code).toBe('validation_error');

    const same = await change(tokens.accessToken, {
      currentPassword: OWNER_PASSWORD,
      newPassword: OWNER_PASSWORD,
    });
    expect(same.statusCode).toBe(400);
    expect(same.json().error.code).toBe('password_unchanged');
  });

  it('stores only a hash of the new password', async () => {
    const tokens = await loginOwner(context.app);
    expect((await change(tokens.accessToken, { currentPassword: OWNER_PASSWORD, newPassword: NEW_PASSWORD })).statusCode).toBe(204);

    const stored = await context.database.pool.query<{ password_hash: string }>('select password_hash from owners');
    expect(stored.rows[0]?.password_hash).toMatch(/^\$argon2id\$/u);
    expect(stored.rows[0]?.password_hash).not.toContain(NEW_PASSWORD);
  });

  it('changes the password, revokes every session and swaps the working password', async () => {
    const tokens = await loginOwner(context.app);
    expect((await change(tokens.accessToken, { currentPassword: OWNER_PASSWORD, newPassword: NEW_PASSWORD })).statusCode).toBe(204);

    const me = await context.app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: bearer(tokens.accessToken) });
    expect(me.statusCode).toBe(401);

    const refresh = await context.app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken: tokens.refreshToken },
    });
    expect(refresh.statusCode).toBe(401);

    expect((await login(OWNER_PASSWORD)).statusCode).toBe(401);
    expect((await login(NEW_PASSWORD)).statusCode).toBe(200);
  });

  it('writes an audit entry without the password', async () => {
    const tokens = await loginOwner(context.app);
    await change(tokens.accessToken, { currentPassword: OWNER_PASSWORD, newPassword: NEW_PASSWORD });
    const logs = await context.database.pool.query<{ action: string; metadata: unknown }>(
      "select action, metadata from audit_logs where action = 'auth.password_changed'",
    );
    expect(logs.rows).toHaveLength(1);
    expect(JSON.stringify(logs.rows[0]?.metadata)).not.toContain(NEW_PASSWORD);
  });
});
