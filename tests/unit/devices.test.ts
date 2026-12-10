import { describe, expect, it } from 'vitest';
import { computePresence } from '../../src/modules/devices/device.service.js';
import { generatePairingCode, hashPairingCode, normalizePairingCode } from '../../src/security/pairing.js';

describe('pairing codes', () => {
  it('generates grouped base32 codes', () => {
    const code = generatePairingCode();
    expect(code).toMatch(/^[A-Z2-7]{4}-[A-Z2-7]{4}-[A-Z2-7]{4}-[A-Z2-7]{4}$/u);
  });

  it('generates unique codes', () => {
    const codes = new Set(Array.from({ length: 200 }, () => generatePairingCode()));
    expect(codes.size).toBe(200);
  });

  it('normalizes formatting and case before hashing', () => {
    const normalized = normalizePairingCode(' abcd-efgh ijkl-mnop ');
    expect(normalized).toBe('ABCDEFGHIJKLMNOP');
    expect(hashPairingCode('abcd-efgh-ijkl-mnop')).toBe(hashPairingCode('ABCDEFGHIJKLMNOP'));
    expect(hashPairingCode('abcd-efgh-ijkl-mnop')).toMatch(/^[0-9a-f]{64}$/u);
  });

  it('gives different hashes for different codes', () => {
    expect(hashPairingCode('abcd-efgh-ijkl-mnop')).not.toBe(hashPairingCode('abcd-efgh-ijkl-mnoq'));
  });
});

describe('device presence', () => {
  const now = Date.parse('2026-01-01T12:00:00.000Z');

  it('treats a never-seen device as offline', () => {
    expect(computePresence(null, 120, now)).toBe(false);
  });

  it('keeps a device online inside the window', () => {
    expect(computePresence(new Date(now - 60_000), 120, now)).toBe(true);
    expect(computePresence(new Date(now - 120_000), 120, now)).toBe(true);
  });

  it('marks a device offline after the window', () => {
    expect(computePresence(new Date(now - 120_001), 120, now)).toBe(false);
  });
});

describe('heartbeat schema tolerance', () => {
  it('accepts the real Android Termux payload with setupHint and unknown keys', async () => {
    const { heartbeatBodySchema } = await import('../../src/modules/devices/device.schemas.js');
    const parsed = heartbeatBodySchema.safeParse({
      batteryLevel: 88,
      charging: false,
      networkAvailable: true,
      networkType: 'wifi',
      pingMs: 120,
      reconnectionAttempts: 0,
      serviceRunning: true,
      smsPermission: false,
      simInfo: { permission: 'not_granted', slots: [] },
      permissions: { CAMERA: true, missing: [] },
      installedApps: [{ packageName: 'com.termux', label: 'Termux', system: false, extra: 1 }],
      termux: {
        installed: true,
        version: '0.118.3',
        apiInstalled: true,
        runCommandPermission: true,
        bridgeReady: true,
        lastError: '',
        checkedAt: '1700000000000',
        setupHint: 'Set allow-external-apps=true',
      },
    });
    expect(parsed.success).toBe(true);
  });
});
