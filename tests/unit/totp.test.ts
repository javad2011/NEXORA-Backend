import { describe, expect, it } from 'vitest';
import {
  base32Decode,
  base32Encode,
  buildOtpauthUri,
  generateTotp,
  generateTotpSecret,
  hotpCode,
  verifyTotp,
} from '../../src/security/totp.js';

const RFC_SECRET = Buffer.from('12345678901234567890', 'ascii');
const RFC_SECRET_BASE32 = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

describe('base32', () => {
  it('encodes the RFC test secret', () => {
    expect(base32Encode(RFC_SECRET)).toBe(RFC_SECRET_BASE32);
  });

  it('round-trips random bytes', () => {
    for (const length of [1, 5, 10, 20, 33]) {
      const bytes = Buffer.alloc(length, length + 1);
      expect(base32Decode(base32Encode(bytes)).equals(bytes)).toBe(true);
    }
  });

  it('accepts lowercase, spaces and padding', () => {
    expect(base32Decode('gezd gnbv gy3t qojq gezd gnbv gy3t qojq====').equals(RFC_SECRET)).toBe(true);
  });

  it('rejects invalid characters', () => {
    expect(() => base32Decode('ABC1')).toThrow(/Invalid base32/u);
  });
});

describe('HOTP and TOTP', () => {
  it('matches the RFC 4226 HOTP test vectors', () => {
    const expected = ['755224', '287082', '359152', '969429', '338314', '254676'];
    expected.forEach((code, counter) => {
      expect(hotpCode(RFC_SECRET, counter)).toBe(code);
    });
  });

  it('matches the RFC 6238 SHA-1 test vectors truncated to six digits', () => {
    expect(generateTotp(RFC_SECRET_BASE32, 59_000)).toBe('287082');
    expect(generateTotp(RFC_SECRET_BASE32, 1_111_111_109_000)).toBe('081804');
    expect(generateTotp(RFC_SECRET_BASE32, 1_234_567_890_000)).toBe('005924');
    expect(generateTotp(RFC_SECRET_BASE32, 2_000_000_000_000)).toBe('279037');
  });

  it('returns the matched step inside the window', () => {
    const now = 59_000;
    expect(verifyTotp(RFC_SECRET_BASE32, '287082', now)).toBe(1);
    expect(verifyTotp(RFC_SECRET_BASE32, '755224', now)).toBe(0);
    expect(verifyTotp(RFC_SECRET_BASE32, '359152', now)).toBe(2);
  });

  it('rejects codes outside the window', () => {
    expect(verifyTotp(RFC_SECRET_BASE32, '969429', 59_000)).toBeNull();
    expect(verifyTotp(RFC_SECRET_BASE32, '755224', 59_000, 0)).toBeNull();
  });

  it('rejects malformed codes', () => {
    expect(verifyTotp(RFC_SECRET_BASE32, '28708', 59_000)).toBeNull();
    expect(verifyTotp(RFC_SECRET_BASE32, '28708a', 59_000)).toBeNull();
    expect(verifyTotp(RFC_SECRET_BASE32, '', 59_000)).toBeNull();
  });

  it('generates 160-bit base32 secrets', () => {
    const secret = generateTotpSecret();
    expect(secret).toMatch(/^[A-Z2-7]{32}$/u);
    expect(generateTotpSecret()).not.toBe(secret);
  });

  it('builds an otpauth URI', () => {
    const uri = buildOtpauthUri({ issuer: 'NEXORA', account: 'owner@example.test', secret: RFC_SECRET_BASE32 });
    expect(uri.startsWith('otpauth://totp/NEXORA:owner%40example.test?')).toBe(true);
    expect(uri).toContain(`secret=${RFC_SECRET_BASE32}`);
    expect(uri).toContain('issuer=NEXORA');
    expect(uri).toContain('period=30');
    expect(uri).toContain('digits=6');
  });
});
