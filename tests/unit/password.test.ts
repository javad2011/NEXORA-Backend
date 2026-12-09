import { describe, expect, it } from 'vitest';
import { createPasswordHasher } from '../../src/security/password.js';

describe('password hasher', () => {
  const hasher = createPasswordHasher({ memoryCost: 1024, timeCost: 2, parallelism: 1 });

  it('produces argon2id hashes that verify', async () => {
    const hash = await hasher.hash('correct horse battery staple');
    expect(hash.startsWith('$argon2id$')).toBe(true);
    expect(await hasher.verify(hash, 'correct horse battery staple')).toBe(true);
    expect(await hasher.verify(hash, 'wrong password')).toBe(false);
  });

  it('salts every hash', async () => {
    const first = await hasher.hash('same password value');
    const second = await hasher.hash('same password value');
    expect(first).not.toBe(second);
  });

  it('returns false for malformed hashes instead of throwing', async () => {
    expect(await hasher.verify('not-a-hash', 'anything')).toBe(false);
  });

  it('can verify against the dummy hash without throwing', async () => {
    await expect(hasher.verifyAgainstDummy('anything')).resolves.toBeUndefined();
  });
});
