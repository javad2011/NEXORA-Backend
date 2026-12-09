import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { generateTotp } from '../../src/security/totp.js';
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

describe('two-factor authentication', () => {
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

  function login(extra: Record<string, unknown> = {}) {
    return context.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: OWNER_EMAIL, password: OWNER_PASSWORD, ...extra },
    });
  }

  async function enableTotp(): Promise<{ secret: string; recoveryCodes: string[] }> {
    const tokens = await loginOwner(context.app);
    const setup = await context.app.inject({
      method: 'POST',
      url: '/api/v1/auth/2fa/setup',
      headers: bearer(tokens.accessToken),
    });
    expect(setup.statusCode).toBe(200);
    const { secret, otpauthUri } = setup.json();
    expect(otpauthUri).toContain(secret);

    const verify = await context.app.inject({
      method: 'POST',
      url: '/api/v1/auth/2fa/verify',
      headers: bearer(tokens.accessToken),
      payload: { code: generateTotp(secret) },
    });
    expect(verify.statusCode).toBe(200);
    return { secret, recoveryCodes: verify.json().recoveryCodes };
  }

  it('stores the TOTP secret encrypted at rest', async () => {
    const { secret } = await enableTotp();
    const stored = await context.database.pool.query('select totp_secret_enc, totp_pending_secret_enc from owners');
    expect(stored.rows[0].totp_secret_enc.startsWith('v1:')).toBe(true);
    expect(stored.rows[0].totp_secret_enc).not.toContain(secret);
    expect(stored.rows[0].totp_pending_secret_enc).toBeNull();
  });

  it('issues ten recovery codes and stores only hashes', async () => {
    const { recoveryCodes } = await enableTotp();
    expect(recoveryCodes).toHaveLength(10);
    const stored = await context.database.pool.query('select code_hash from totp_recovery_codes');
    expect(stored.rows).toHaveLength(10);
    for (const row of stored.rows) {
      expect(row.code_hash).toMatch(/^[0-9a-f]{64}$/u);
      expect(recoveryCodes).not.toContain(row.code_hash);
    }
  });

  it('rejects a wrong confirmation code', async () => {
    const tokens = await loginOwner(context.app);
    await context.app.inject({ method: 'POST', url: '/api/v1/auth/2fa/setup', headers: bearer(tokens.accessToken) });
    const verify = await context.app.inject({
      method: 'POST',
      url: '/api/v1/auth/2fa/verify',
      headers: bearer(tokens.accessToken),
      payload: { code: '000000' },
    });
    expect(verify.statusCode).toBe(400);
    expect(verify.json().error.code).toBe('invalid_totp_code');
    const me = await context.app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: bearer(tokens.accessToken) });
    expect(me.json().totpEnabled).toBe(false);
  });

  it('requires setup before confirmation and blocks repeat setup', async () => {
    const tokens = await loginOwner(context.app);
    const early = await context.app.inject({
      method: 'POST',
      url: '/api/v1/auth/2fa/verify',
      headers: bearer(tokens.accessToken),
      payload: { code: '123456' },
    });
    expect(early.statusCode).toBe(409);
    expect(early.json().error.code).toBe('totp_setup_required');

    await enableTotp();
    const again = await context.app.inject({
      method: 'POST',
      url: '/api/v1/auth/2fa/setup',
      headers: bearer(tokens.accessToken),
    });
    expect(again.statusCode).toBe(409);
    expect(again.json().error.code).toBe('totp_already_enabled');
  });

  it('requires a second factor on login once enabled', async () => {
    await enableTotp();
    const withoutCode = await login();
    expect(withoutCode.statusCode).toBe(401);
    expect(withoutCode.json().error.code).toBe('totp_required');
  });

  it('accepts a valid TOTP code and rejects replay of the same code', async () => {
    const { secret } = await enableTotp();
    const code = generateTotp(secret, Date.now() + 30_000);

    const first = await login({ totpCode: code });
    expect(first.statusCode).toBe(200);

    const replay = await login({ totpCode: code });
    expect(replay.statusCode).toBe(401);
    expect(replay.json().error.code).toBe('invalid_credentials');
  });

  it('rejects a wrong TOTP code', async () => {
    await enableTotp();
    const response = await login({ totpCode: '000000' });
    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe('invalid_credentials');
  });

  it('accepts each recovery code exactly once', async () => {
    const { recoveryCodes } = await enableTotp();
    const code = recoveryCodes[0] ?? '';

    const first = await login({ recoveryCode: code.toLowerCase() });
    expect(first.statusCode).toBe(200);

    const second = await login({ recoveryCode: code });
    expect(second.statusCode).toBe(401);

    const other = await login({ recoveryCode: recoveryCodes[1] ?? '' });
    expect(other.statusCode).toBe(200);

    const used = await context.database.pool.query('select count(*)::int as count from totp_recovery_codes where used_at is not null');
    expect(used.rows[0].count).toBe(2);
  });

  it('does not let a wrong second factor bypass the password check', async () => {
    const { secret } = await enableTotp();
    const response = await login({ password: 'not the password at all', totpCode: generateTotp(secret, Date.now() + 30_000) });
    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe('invalid_credentials');
  });
});
