import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { decryptString, encryptString } from '../../src/security/crypto.js';

describe('AES-256-GCM helpers', () => {
  const key = randomBytes(32);

  it('round-trips a value', () => {
    const payload = encryptString('JBSWY3DPEHPK3PXP', key, 'totp:owner-1');
    expect(payload.startsWith('v1:')).toBe(true);
    expect(decryptString(payload, key, 'totp:owner-1')).toBe('JBSWY3DPEHPK3PXP');
  });

  it('uses a fresh IV for every encryption', () => {
    const first = encryptString('same', key, 'ctx');
    const second = encryptString('same', key, 'ctx');
    expect(first).not.toBe(second);
  });

  it('fails with the wrong key', () => {
    const payload = encryptString('secret', key, 'ctx');
    expect(() => decryptString(payload, randomBytes(32), 'ctx')).toThrow();
  });

  it('fails when the context does not match', () => {
    const payload = encryptString('secret', key, 'totp:owner-1');
    expect(() => decryptString(payload, key, 'totp:owner-2')).toThrow();
  });

  it('fails when the ciphertext is modified', () => {
    const payload = encryptString('secret', key, 'ctx');
    const parts = payload.split(':');
    parts[3] = Buffer.from('tampered').toString('base64url');
    expect(() => decryptString(parts.join(':'), key, 'ctx')).toThrow();
  });

  it('rejects unknown formats', () => {
    expect(() => decryptString('v9:a:b:c', key, 'ctx')).toThrow(/Unsupported/u);
    expect(() => decryptString('garbage', key, 'ctx')).toThrow(/Unsupported/u);
  });
});
