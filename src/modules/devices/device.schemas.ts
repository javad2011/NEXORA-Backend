import { z } from 'zod';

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

export const heartbeatBodySchema = z
  .object({
    batteryLevel: z.number().int().min(0).max(100).optional(),
    charging: z.boolean().optional(),
    networkAvailable: z.boolean().optional(),
    pingMs: z.number().int().min(0).max(60_000).optional(),
    manufacturer: z.string().trim().max(80).optional(),
    model: z.string().trim().max(80).optional(),
    osVersion: z.string().trim().max(40).optional(),
    appVersion: z.string().trim().max(40).optional(),
  })
  .strict();

export const activityQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(200).default(50),
    type: z
      .enum(['registered', 'connected', 'reconnected', 'disconnected', 'renamed', 'revoked', 'battery_low'])
      .optional(),
    deviceId: deviceIdSchema.optional(),
  })
  .strict();

export const deviceParamSchema = z
  .object({
    id: deviceIdSchema,
  })
  .strict();

export type PairDeviceBody = z.output<typeof pairDeviceBodySchema>;
export type RenameDeviceBody = z.output<typeof renameDeviceBodySchema>;
export type HeartbeatBody = z.output<typeof heartbeatBodySchema>;
export type ActivityQuery = z.output<typeof activityQuerySchema>;
