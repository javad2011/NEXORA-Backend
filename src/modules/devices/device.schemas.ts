import { z } from 'zod';
import { COMMAND_TYPES } from './commands.js';

export const deviceIdSchema = z.string().uuid();

export const deviceUidSchema = z
  .string()
  .trim()
  .min(8)
  .max(128)
  .regex(/^[A-Za-z0-9._:-]+$/u, 'must contain only letters, digits, dot, dash, underscore or colon');

export const deviceNameSchema = z.string().trim().min(1).max(64);

export const devicePlatformSchema = z.enum(['android', 'ios', 'web', 'desktop', 'unknown']);

export const pairingCodeSchema = z
  .string()
  .trim()
  .min(8)
  .max(40)
  .regex(/^[A-Za-z0-9-]+$/u, 'must contain only letters, digits or dashes');

export const pairDeviceBodySchema = z
  .object({
    pairingCode: pairingCodeSchema,
    deviceUid: deviceUidSchema,
    name: deviceNameSchema,
    platform: devicePlatformSchema.default('unknown'),
    manufacturer: z.string().trim().max(80).optional(),
    model: z.string().trim().max(80).optional(),
    osVersion: z.string().trim().max(40).optional(),
    appVersion: z.string().trim().max(40).optional(),
  })
  .strict();

export const renameDeviceBodySchema = z
  .object({
    name: deviceNameSchema,
  })
  .strict();

export const installedAppSchema = z
  .object({
    packageName: z.string().trim().min(1).max(200),
    label: z.string().trim().max(200).default(''),
    system: z.boolean().default(false),
  })
  .passthrough();

export const termuxStatusSchema = z
  .object({
    installed: z.boolean().optional(),
    apiInstalled: z.boolean().optional(),
    bridgeReady: z.boolean().optional(),
    version: z.string().trim().max(40).optional(),
    runCommandPermission: z.boolean().optional(),
    allowExternalApps: z.boolean().optional(),
    lastError: z.string().trim().max(500).optional(),
    checkedAt: z.string().trim().max(40).optional(),
    setupHint: z.string().trim().max(500).optional(),
  })
  // Telemetry from a paired device must never be rejected for one extra
  // diagnostic field: a strict schema here caused HTTP 400 on every heartbeat.
  .passthrough();

export const heartbeatBodySchema = z
  .object({
    batteryLevel: z.number().int().min(0).max(100).optional(),
    charging: z.boolean().optional(),
    networkAvailable: z.boolean().optional(),
    networkType: z.string().trim().max(40).optional(),
    pingMs: z.number().int().min(0).max(60_000).optional(),
    reconnectionAttempts: z.number().int().min(0).max(1_000_000).optional(),
    manufacturer: z.string().trim().max(80).optional(),
    model: z.string().trim().max(80).optional(),
    osVersion: z.string().trim().max(40).optional(),
    appVersion: z.string().trim().max(40).optional(),
    simInfo: z.record(z.string(), z.unknown()).optional(),
    flashlightOn: z.boolean().optional(),
    bluetoothEnabled: z.boolean().optional(),
    wifiEnabled: z.boolean().optional(),
    mobileDataEnabled: z.boolean().optional(),
    hotspotEnabled: z.boolean().optional(),
    internetAvailable: z.boolean().optional(),
    wifiSignalDbm: z.number().int().min(-127).max(0).optional(),
    cellularSignalDbm: z.number().int().min(-140).max(0).optional(),
    serviceRunning: z.boolean().optional(),
    termux: termuxStatusSchema.optional(),
    permissions: z.record(z.string(), z.unknown()).optional(),
    installedApps: z.array(installedAppSchema).max(500).optional(),
    smsPermission: z.boolean().optional(),
    smsSync: z.record(z.string(), z.unknown()).optional(),
  })
  .passthrough();

export const activityQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(200).default(50),
    type: z
      .enum([
        'registered',
        'connected',
        'reconnected',
        'disconnected',
        'renamed',
        'revoked',
        'battery_low',
        'command_queued',
        'command_dispatched',
        'command_running',
        'command_completed',
        'command_failed',
        'command_cancelled',
        'sim_info_updated',
        'terminal_command',
        'sms_synced',
        'sms_sync_changed',
        'termux_status',
        'device_state_updated',
      ])
      .optional(),
    deviceId: deviceIdSchema.optional(),
  })
  .strict();

export const deviceParamSchema = z
  .object({
    id: deviceIdSchema,
  });

export type PairDeviceBody = z.output<typeof pairDeviceBodySchema>;
export type RenameDeviceBody = z.output<typeof renameDeviceBodySchema>;
export type HeartbeatBody = z.output<typeof heartbeatBodySchema>;
export type ActivityQuery = z.output<typeof activityQuerySchema>;

export const commandTypeSchema = z.enum(COMMAND_TYPES);

export const queueCommandBodySchema = z
  .object({
    type: commandTypeSchema,
    payload: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export const commandResultBodySchema = z
  .object({
    status: z.enum(['running', 'completed', 'failed']),
    result: z.record(z.string(), z.unknown()).optional(),
    errorMessage: z.string().trim().max(2000).optional(),
  })
  .strict();

export const terminalCommandBodySchema = z
  .object({
    command: z.string().trim().min(1).max(2000),
  })
  .strict();

export const terminalResultBodySchema = z
  .object({
    runId: z.string().uuid(),
    status: z.enum(['running', 'completed', 'failed', 'expired', 'cancelled']),
    exitCode: z.number().int().min(-1).max(255).optional(),
    stdout: z.string().max(20_000).optional(),
    stderr: z.string().max(20_000).optional(),
    errorMessage: z.string().trim().max(1000).optional(),
    startedAt: z.string().optional(),
    completedAt: z.string().optional(),
  })
  .strict();

export const smsToggleBodySchema = z
  .object({
    enabled: z.boolean(),
  })
  .strict();

export const smsIngestBodySchema = z
  .object({
    messages: z
      .array(
        z
          .object({
            id: z.string().trim().min(1).max(200),
            sender: z.string().trim().max(120).default(''),
            body: z.string().max(4000).default(''),
            receivedAt: z.string().trim().min(1).max(40),
            direction: z.enum(['inbox', 'sent']).default('inbox'),
          })
          .strict(),
      )
      .max(100),
    mode: z.enum(['full', 'incremental']).default('incremental'),
    complete: z.boolean().optional(),
    total: z.number().int().min(0).max(1_000_000).optional(),
  })
  .strict();

export const smsProgressBodySchema = z
  .object({
    status: z.enum(['idle', 'running', 'complete', 'failed']).optional(),
    total: z.number().int().min(0).max(1_000_000).optional(),
    syncedCount: z.number().int().min(0).max(1_000_000).optional(),
    otpFiltered: z.number().int().min(0).max(1_000_000).optional(),
    error: z.string().trim().max(500).optional(),
    complete: z.boolean().optional(),
  })
  .strict();

export const terminalProgressBodySchema = z
  .object({
    bytesDownloaded: z.number().int().min(0).max(10_000_000_000).optional(),
    bytesTotal: z.number().int().min(0).max(10_000_000_000).optional(),
    percent: z.number().int().min(0).max(100).optional(),
    status: z.enum(['running', 'completed', 'failed']).optional(),
  })
  .strict();

export const terminalActionBodySchema = z
  .object({
    action: z.enum(['list', 'mkdir', 'copy', 'move', 'download']),
    path: z.string().trim().max(400).optional(),
    from: z.string().trim().max(400).optional(),
    to: z.string().trim().max(400).optional(),
    directory: z.string().trim().max(400).optional(),
    url: z.string().trim().max(2000).optional(),
    filename: z.string().trim().max(120).optional(),
  })
  .strict();

export const smsSyncRequestSchema = z
  .object({
    mode: z.enum(['full', 'incremental']).default('incremental'),
  })
  .strict();

export const commandParamSchema = z
  .object({
    commandId: z.string().uuid(),
  });

export type CommandBody = z.output<typeof queueCommandBodySchema>;
export type CommandResultBody = z.output<typeof commandResultBodySchema>;
export const deviceRoleBodySchema = z
  .object({
    role: z.enum(['primary_host', 'managed_device', 'controller']),
  })
  .strict();

export type TerminalCommandBody = z.output<typeof terminalCommandBodySchema>;
export type DeviceRoleBody = z.output<typeof deviceRoleBodySchema>;
export type TerminalResultBody = z.output<typeof terminalResultBodySchema>;
export type SmsIngestBody = z.output<typeof smsIngestBodySchema>;
