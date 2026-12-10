import { afterEach, describe, expect, it } from 'vitest';
import { createTestContext, resetDatabase } from '../helpers/context.js';
import type { TestContext } from '../helpers/context.js';

let context: TestContext | undefined;

afterEach(async () => {
  await context?.app.close();
  context = undefined;
});

async function failedLoginIp(
  overrides: Record<string, string>,
  headers: Record<string, string> = { 'x-forwarded-for': '1.1.1.1, 198.51.100.7' },
): Promise<string | null> {
  context = await createTestContext(overrides);
  await resetDatabase(context.database);
  await context.app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    headers: { ...headers, 'user-agent': 'proxy-test' },
    payload: { email: 'nobody@example.test', password: 'wrong-password' },
  });
  const rows = await context.database.pool.query<{ ip_address: string | null }>(
    "select ip_address from audit_logs where action = 'auth.login_failed' order by id desc limit 1",
  );
  return rows.rows[0]?.ip_address ?? null;
}

describe('client IP behind a proxy', () => {
  it('uses the address added by the trusted proxy', async () => {
    expect(await failedLoginIp({ TRUST_PROXY: 'true' })).toBe('198.51.100.7');
  });

  it('ignores forwarded headers when proxy trust is off', async () => {
    expect(await failedLoginIp({})).not.toBe('198.51.100.7');
  });

  it('uses the host client-IP header when it is configured', async () => {
    const ip = await failedLoginIp({ TRUSTED_CLIENT_IP_HEADER: 'cf-connecting-ip' }, { 'cf-connecting-ip': '203.0.113.9' });
    expect(ip).toBe('203.0.113.9');
  });

  it('ignores a host header value that is not an IP', async () => {
    const ip = await failedLoginIp({ TRUSTED_CLIENT_IP_HEADER: 'cf-connecting-ip' }, { 'cf-connecting-ip': 'spoofed' });
    expect(ip).toBe('127.0.0.1');
  });
});
