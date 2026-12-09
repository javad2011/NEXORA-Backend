import { describe, expect, it } from 'vitest';
import {
  RECOVERY_CODE_COUNT,
  generateRecoveryCode,
  generateRecoveryCodes,
  hashRecoveryCode,
  normalizeRecoveryCode,
} from '../../src/security/recovery-codes.js';

describe('recovery codes', () => {
  it('generates formatted codes', () => {
    expect(generateRecoveryCode()).toMatch(/^[A-Z2-7]{4}(-[A-Z2-7]{4}){3}$/u);
  });

  it('generates the default number of unique codes', () => {
    const codes = generateRecoveryCodes();
    expect(codes).toHaveLength(RECOVERY_CODE_COUNT);
    expect(new Set(codes).size).toBe(RECOVERY_CODE_COUNT);
  });

  it('normalizes case, dashes and spaces', () => {
    expect(normalizeRecoveryCode('abcd-efgh ijkl-mnop')).toBe('ABCDEFGHIJKLMNOP');
  });

  it('hashes equivalent spellings to the same value', () => {
    expect(hashRecoveryCode('abcd-efgh-ijkl-mnop')).toBe(hashRecoveryCode('ABCDEFGHIJKLMNOP'));
    expect(hashRecoveryCode('ABCD-EFGH-IJKL-MNOP')).not.toBe(hashRecoveryCode('ABCD-EFGH-IJKL-MNOQ'));
    expect(hashRecoveryCode('ABCD-EFGH-IJKL-MNOP')).toMatch(/^[0-9a-f]{64}$/u);
  });
});
