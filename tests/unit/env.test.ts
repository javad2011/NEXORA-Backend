import { describe, expect, it } from 'vitest';
import { loadDatabaseEnv, loadEnv } from '../../src/config/env.js';

const valid = {
  DATABASE_URL: 'postgres://user@localhost:5432/db',
  JWT_ACCESS_SECRET: 'a'.repeat(40),
  ENCRYPTION_KEY: Buffer.alloc(32, 3).toString('base64'),
};

describe('loadEnv', () => {
  it('applies defaults and decodes the encryption key', () => {
    const env = loadEnv(valid);
    expect(env.PORT).toBe(3000);
    expect(env.NODE_ENV).toBe('development');
    expect(env.TRUST_PROXY).toBe(false);
    expect(env.ENCRYPTION_KEY).toBeInstanceOf(Buffer);
    expect(env.ENCRYPTION_KEY.length).toBe(32);
    expect(env.BOOTSTRAP_TOKEN).toBeUndefined();
    expect(env.ALLOWED_ORIGINS).toEqual([]);
  });

  it('reports missing variables by name', () => {
    expect(() => loadEnv({})).toThrow(/DATABASE_URL/u);
    expect(() => loadEnv({})).toThrow(/JWT_ACCESS_SECRET/u);
    expect(() => loadEnv({})).toThrow(/ENCRYPTION_KEY/u);
  });

  it('treats blank values as unset', () => {
    expect(() => loadEnv({ ...valid, JWT_ACCESS_SECRET: '   ' })).toThrow(/JWT_ACCESS_SECRET/u);
    const env = loadEnv({ ...valid, BOOTSTRAP_TOKEN: '' });
    expect(env.BOOTSTRAP_TOKEN).toBeUndefined();
  });

  it('never echoes rejected values in the error message', () => {
    const leaked = 'tooshort-secret-value';
    let message = '';
    try {
      loadEnv({ ...valid, JWT_ACCESS_SECRET: leaked });
    } catch (error) {
      message = error instanceof Error ? error.message : '';
    }
    expect(message).toContain('JWT_ACCESS_SECRET');
    expect(message).not.toContain(leaked);
  });

  it('rejects an encryption key that is not 32 bytes', () => {
    expect(() => loadEnv({ ...valid, ENCRYPTION_KEY: Buffer.alloc(16, 1).toString('base64') })).toThrow(
      /ENCRYPTION_KEY/u,
    );
    expect(() => loadEnv({ ...valid, ENCRYPTION_KEY: 'not base64 at all!' })).toThrow(/ENCRYPTION_KEY/u);
  });

  it('rejects wildcard and malformed CORS origins', () => {
    expect(() => loadEnv({ ...valid, ALLOWED_ORIGINS: '*' })).toThrow(/ALLOWED_ORIGINS/u);
    expect(() => loadEnv({ ...valid, ALLOWED_ORIGINS: 'example.com' })).toThrow(/ALLOWED_ORIGINS/u);
    const env = loadEnv({ ...valid, ALLOWED_ORIGINS: 'https://a.example, http://localhost:5173' });
    expect(env.ALLOWED_ORIGINS).toEqual(['https://a.example', 'http://localhost:5173']);
  });

  it('rejects a short bootstrap token', () => {
    expect(() => loadEnv({ ...valid, BOOTSTRAP_TOKEN: 'short' })).toThrow(/BOOTSTRAP_TOKEN/u);
  });

  it('enforces a minimum Argon2 memory cost in production', () => {
    expect(() => loadEnv({ ...valid, NODE_ENV: 'production', ARGON2_MEMORY_KIB: '1024' })).toThrow(
      /ARGON2_MEMORY_KIB/u,
    );
    expect(() => loadEnv({ ...valid, NODE_ENV: 'development', ARGON2_MEMORY_KIB: '1024' })).not.toThrow();
  });

  it('runs migrations on start only when asked', () => {
    expect(loadEnv(valid).RUN_MIGRATIONS_ON_START).toBe(false);
    expect(loadEnv({ ...valid, RUN_MIGRATIONS_ON_START: 'true' }).RUN_MIGRATIONS_ON_START).toBe(true);
    expect(() => loadEnv({ ...valid, RUN_MIGRATIONS_ON_START: 'yes' })).toThrow(/RUN_MIGRATIONS_ON_START/u);
  });

  it('rejects non-PostgreSQL database URLs', () => {
    expect(() => loadEnv({ ...valid, DATABASE_URL: 'mysql://user@localhost/db' })).toThrow(/DATABASE_URL/u);
  });
});

describe('loadDatabaseEnv', () => {
  it('only requires database settings', () => {
    const env = loadDatabaseEnv({ DATABASE_URL: valid.DATABASE_URL });
    expect(env.MIGRATIONS_DIR).toBe('drizzle');
    expect(env.MIGRATION_LOCK_TIMEOUT_SECONDS).toBe(60);
    expect(env.DATABASE_SSL).toBe(false);
  });
});
