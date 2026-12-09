import { randomBytes } from 'node:crypto';
import { sha256Hex } from './tokens.js';
import { base32Encode } from './totp.js';

export const RECOVERY_CODE_COUNT = 10;

export function normalizeRecoveryCode(code: string): string {
  return code.replace(/[^A-Za-z0-9]/gu, '').toUpperCase();
}

export function generateRecoveryCode(): string {
  const raw = base32Encode(randomBytes(10));
  return [raw.slice(0, 4), raw.slice(4, 8), raw.slice(8, 12), raw.slice(12, 16)].join('-');
}

export function generateRecoveryCodes(count: number = RECOVERY_CODE_COUNT): string[] {
  return Array.from({ length: count }, () => generateRecoveryCode());
}

export function hashRecoveryCode(code: string): string {
  return sha256Hex(normalizeRecoveryCode(code));
}
