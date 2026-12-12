import { describe, expect, it } from 'vitest';
import { createJwtService } from '../../src/security/jwt.js';
import { createPasswordHasher } from '../../src/security/password.js';
import { createRefreshToken, hashToken } from '../../src/security/tokens.js';

describe('security helpers', () => {
  it('hashes and verifies a password with Argon2id', async () => {
    const hasher = createPasswordHasher({ memoryCost: 8192, timeCost: 2, parallelism: 1 });
    const hash = await hasher.hash('correct horse battery staple');
    expect(hash.startsWith('$argon2id$')).toBe(true);
    expect(await hasher.verify(hash, 'correct horse battery staple')).toBe(true);
    expect(await hasher.verify(hash, 'wrong password')).toBe(false);
  });

  it('signs and verifies an access token', async () => {
    const jwt = createJwtService({
      secret: 'test-secret-that-is-long-enough-1234',
      issuer: 'nexora-test',
      audience: 'nexora-test-web',
      accessTtlSeconds: 900,
    });
    const token = await jwt.sign({ userId: 'user-1', sessionId: 'session-1' });
    await expect(jwt.verify(token)).resolves.toEqual({ userId: 'user-1', sessionId: 'session-1' });
  });

  it('rejects a token signed with another secret', async () => {
    const first = createJwtService({
      secret: 'test-secret-that-is-long-enough-1234',
      issuer: 'nexora-test',
      audience: 'nexora-test-web',
      accessTtlSeconds: 900,
    });
    const second = createJwtService({
      secret: 'different-secret-that-is-long-enough',
      issuer: 'nexora-test',
      audience: 'nexora-test-web',
      accessTtlSeconds: 900,
    });
    const token = await first.sign({ userId: 'user-1', sessionId: 'session-1' });
    await expect(second.verify(token)).resolves.toBeNull();
  });

  it('creates a strong refresh token and a stable hash', () => {
    const token = createRefreshToken();
    expect(token.length).toBeGreaterThan(40);
    expect(hashToken(token)).toBe(hashToken(token));
    expect(hashToken(token)).toHaveLength(64);
  });
});
