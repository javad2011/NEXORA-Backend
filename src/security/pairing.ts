import { randomBytes } from 'node:crypto';
import { base32Encode } from './totp.js';
import { sha256Hex } from './tokens.js';

const PAIRING_CODE_BYTES = 10;

export function generatePairingCode(): string {
  const raw = base32Encode(randomBytes(PAIRING_CODE_BYTES));
  return [raw.slice(0, 4), raw.slice(4, 8), raw.slice(8, 12), raw.slice(12, 16)].join('-');
}

export function normalizePairingCode(code: string): string {
  return code.replace(/[^A-Za-z0-9]/gu, '').toUpperCase();
}

export function hashPairingCode(code: string): string {
  return sha256Hex(normalizePairingCode(code));
}
