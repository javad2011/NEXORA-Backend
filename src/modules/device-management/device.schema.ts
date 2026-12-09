import { z } from 'zod';

const deviceName = z
  .string()
  .trim()
  .min(1, 'Device name cannot be empty')
  .max(80, 'Device name is too long');

const version = z
  .string()
  .trim()
  .min(1)
  .max(50);

const metadata = z
  .string()
  .trim()
  .min(1)
  .max(100);

export const deviceIdSchema = z
  .string()
  .uuid('Invalid device ID');

export const registerDeviceSchema = z
  .object({
    manufacturer: metadata,
    model: metadata,
    androidVersion: version,
    appVersion: version,
    customName: deviceName.optional(),
  })
  .strict();

export const updateDeviceNameSchema = z
  .object({
    customName: deviceName,
  })
  .strict();

export const devicePingSchema = z
  .object({
    appVersion: version,
  })
  .strict();

export type RegisterDeviceInput = z.infer<
  typeof registerDeviceSchema
>;

export type UpdateDeviceNameInput = z.infer<
  typeof updateDeviceNameSchema
>;

export type DevicePingInput = z.infer<
  typeof devicePingSchema
>;
