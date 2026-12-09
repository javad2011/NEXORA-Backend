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
  })
  .strict();

export const renameDeviceBodySchema = z
  .object({
    name: deviceNameSchema,
  })
  .strict();

export const deviceParamSchema = z
  .object({
    id: deviceIdSchema,
  })
  .strict();

export type PairDeviceBody = z.output<typeof pairDeviceBodySchema>;
export type RenameDeviceBody = z.output<typeof renameDeviceBodySchema>;
