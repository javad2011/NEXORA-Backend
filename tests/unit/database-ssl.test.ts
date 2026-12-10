import { describe, expect, it } from 'vitest';
import { loadDatabaseEnv } from '../../src/config/env.js';
import { buildSslOption, resolveConnectionString } from '../../src/db/client.js';

const BASE_URL = 'postgres://user@db.internal:5432/nexora';
const CA_PEM = [
  '-----BEGIN CERTIFICATE-----',
  'MIIBszCCAVmgAwIBAgIUY9Xc0YQ4v0Yc0YQ4v0Yc0YQ4v0YwCgYIKoZIzj0EAwIw',
  '-----END CERTIFICATE-----',
].join('\n');

function env(overrides: Record<string, string> = {}) {
  return loadDatabaseEnv({ DATABASE_URL: BASE_URL, ...overrides });
}

describe('buildSslOption', () => {
  it('returns no SSL config when TLS is disabled', () => {
    expect(buildSslOption(env())).toBeUndefined();
  });

  it('verifies the certificate by default', () => {
    expect(buildSslOption(env({ DATABASE_SSL: 'true' }))).toEqual({ rejectUnauthorized: true });
  });

  it('uses a PEM CA certificate when one is provided', () => {
    const ssl = buildSslOption(env({ DATABASE_SSL: 'true', DATABASE_SSL_CA: CA_PEM }));
    expect(ssl).toEqual({ rejectUnauthorized: true, ca: CA_PEM });
  });

  it('decodes a base64 CA certificate', () => {
    const ssl = buildSslOption(
      env({ DATABASE_SSL: 'true', DATABASE_SSL_CA: Buffer.from(CA_PEM).toString('base64') }),
    );
    expect(ssl).toEqual({ rejectUnauthorized: true, ca: CA_PEM });
  });

  it('rejects a CA that is not a certificate', () => {
    expect(() => env({ DATABASE_SSL: 'true', DATABASE_SSL_CA: 'not-a-certificate' })).toThrow(
      /DATABASE_SSL_CA/u,
    );
  });

  it('requires an explicit opt-in before verification can be turned off', () => {
    expect(() => env({ DATABASE_SSL: 'true', DATABASE_SSL_REJECT_UNAUTHORIZED: 'false' })).toThrow(
      /DATABASE_SSL_ALLOW_UNVERIFIED/u,
    );
    expect(
      buildSslOption(
        env({
          DATABASE_SSL: 'true',
          DATABASE_SSL_REJECT_UNAUTHORIZED: 'false',
          DATABASE_SSL_ALLOW_UNVERIFIED: 'true',
        }),
      ),
    ).toEqual({ rejectUnauthorized: false });
  });

  it('ignores the opt-in flag while verification stays on', () => {
    expect(
      buildSslOption(env({ DATABASE_SSL: 'true', DATABASE_SSL_ALLOW_UNVERIFIED: 'true' })),
    ).toEqual({ rejectUnauthorized: true });
  });

  it('does not allow unverified TLS when TLS is disabled', () => {
    expect(() => env({ DATABASE_SSL: 'false', DATABASE_SSL_REJECT_UNAUTHORIZED: 'false' })).not.toThrow();
    expect(env({ DATABASE_SSL: 'false', DATABASE_SSL_REJECT_UNAUTHORIZED: 'false' }).DATABASE_SSL_ALLOW_UNVERIFIED).toBe(
      false,
    );
  });
});

describe('resolveConnectionString', () => {
  it('keeps the URL unchanged when TLS is disabled', () => {
    const url = `${BASE_URL}?sslmode=require`;
    expect(resolveConnectionString(env({ DATABASE_URL: url }))).toBe(url);
  });

  it('removes sslmode so the explicit SSL config wins', () => {
    const result = resolveConnectionString(
      env({ DATABASE_URL: `${BASE_URL}?sslmode=require&application_name=nexora`, DATABASE_SSL: 'true' }),
    );
    const parsed = new URL(result);
    expect(parsed.searchParams.has('sslmode')).toBe(false);
    expect(parsed.searchParams.get('application_name')).toBe('nexora');
  });

  it('removes sslrootcert and client certificate parameters', () => {
    const result = resolveConnectionString(
      env({
        DATABASE_URL: `${BASE_URL}?sslcert=/tmp/c.pem&sslkey=/tmp/k.pem&sslrootcert=/tmp/r.pem`,
        DATABASE_SSL: 'true',
      }),
    );
    const parsed = new URL(result);
    expect(parsed.search).toBe('');
  });
});
