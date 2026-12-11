import { describe, expect, it } from 'vitest';
import { COMMAND_TYPES, describeCommand, isCommandType, parseCommandPayload } from '../../src/modules/devices/commands.js';
import { heartbeatBodySchema, smsIngestBodySchema, terminalCommandBodySchema } from '../../src/modules/devices/device.schemas.js';

describe('command payloads', () => {
  it('knows every allowed command type', () => {
    expect(COMMAND_TYPES).toContain('exec_termux');
    expect(COMMAND_TYPES).toContain('set_flashlight');
    expect(isCommandType('set_flashlight')).toBe(true);
    expect(isCommandType('rm -rf /')).toBe(false);
  });

  it('accepts a flashlight payload with a boolean', () => {
    expect(parseCommandPayload('set_flashlight', { on: true })).toEqual({ on: true });
  });

  it('rejects a flashlight payload without the state', () => {
    expect(() => parseCommandPayload('set_flashlight', {})).toThrow(/Invalid payload/u);
  });

  it('rejects extra fields that do not belong to the command', () => {
    expect(() => parseCommandPayload('refresh_status', { command: 'id' })).toThrow(/Invalid payload/u);
  });

  it('trims a terminal command and keeps it', () => {
    const parsed = parseCommandPayload('exec_termux', { command: '  uname -a  ' });
    expect(parsed.command).toBe('uname -a');
  });

  it('rejects an empty terminal command', () => {
    expect(() => parseCommandPayload('exec_termux', { command: '   ' })).toThrow(/empty/u);
  });

  it('rejects a null byte in a terminal command', () => {
    expect(() => parseCommandPayload('exec_termux', { command: 'echo a\u0000b' })).toThrow(/null byte/u);
  });

  it('rejects a terminal command longer than the limit', () => {
    expect(() => parseCommandPayload('exec_termux', { command: 'a'.repeat(2001) })).toThrow(/2000/u);
  });

  it('accepts the backend exec_termux payload, including expiresAt', () => {
    const parsed = parseCommandPayload('exec_termux', {
      command: 'echo NEXORA_CONNECTION_TEST',
      runId: '11111111-2222-4333-8444-555555555555',
      action: 'command',
      destination: null,
      expiresAt: '2026-12-11T20:00:00.000Z',
    });
    expect(parsed.command).toBe('echo NEXORA_CONNECTION_TEST');
    expect(parsed.expiresAt).toBe('2026-12-11T20:00:00.000Z');
  });

  it('still rejects unknown keys in an exec_termux payload', () => {
    expect(() => parseCommandPayload('exec_termux', { command: 'ls', foo: 'bar' })).toThrow(/Invalid payload/u);
  });

  it('rejects an unknown command type', () => {
    expect(() => parseCommandPayload('drop_database', {})).toThrow(/not allowed/u);
  });

  it('labels commands for the website', () => {
    expect(describeCommand('exec_termux')).toBe('Termux command');
  });
});

describe('terminal and sms input', () => {
  it('requires a command for a terminal run', () => {
    expect(terminalCommandBodySchema.safeParse({ command: 'ls' }).success).toBe(true);
    expect(terminalCommandBodySchema.safeParse({ command: '' }).success).toBe(false);
  });

  it('accepts an sms batch and rejects unknown fields', () => {
    const payload = {
      messages: [{ id: 'sms-1', sender: '+100', body: 'hello', receivedAt: '2026-01-01T00:00:00.000Z' }],
    };
    expect(smsIngestBodySchema.safeParse(payload).success).toBe(true);
    expect(smsIngestBodySchema.safeParse({ ...payload, extra: 1 }).success).toBe(false);
  });

  it('rejects more than 100 sms messages in one batch', () => {
    const messages = Array.from({ length: 101 }, (_, index) => ({
      id: `sms-${index}`,
      sender: 'a',
      body: 'b',
      receivedAt: '2026-01-01T00:00:00.000Z',
    }));
    expect(smsIngestBodySchema.safeParse({ messages }).success).toBe(false);
  });
});

describe('heartbeat telemetry', () => {
  it('accepts Termux and permission data', () => {
    const result = heartbeatBodySchema.safeParse({
      batteryLevel: 80,
      charging: true,
      networkType: 'wifi',
      termux: { installed: true, apiInstalled: true, bridgeReady: true, version: '0.118.1' },
      permissions: { CAMERA: true, READ_SMS: false },
      installedApps: [{ packageName: 'com.termux', label: 'Termux', system: false }],
      smsPermission: false,
    });
    expect(result.success).toBe(true);
  });

  it('rejects an out-of-range battery level', () => {
    expect(heartbeatBodySchema.safeParse({ batteryLevel: 140 }).success).toBe(false);
  });

  it('tolerates unknown heartbeat fields instead of rejecting the heartbeat', () => {
    // A strict schema here answered HTTP 400 to every real heartbeat from the
    // Android app, because the app adds diagnostic fields such as termux.setupHint.
    expect(heartbeatBodySchema.safeParse({ shell: 'id' }).success).toBe(true);
  });
});
