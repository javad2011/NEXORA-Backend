import { z } from 'zod';

export const emailSchema = z.string().trim().toLowerCase().email().max(254);

export const newPasswordSchema = z.string().min(12).max(128);

export const bootstrapBodySchema = z
  .object({
    email: emailSchema,
    password: newPasswordSchema,
  })
  .strict();

export const loginBodySchema = z
  .object({
    email: emailSchema,
    password: z.string().min(1).max(128),
    totpCode: z.string().regex(/^\d{6}$/u).optional(),
    recoveryCode: z.string().min(8).max(40).optional(),
  })
  .strict()
  .refine((value) => !(value.totpCode !== undefined && value.recoveryCode !== undefined), {
    message: 'Provide either totpCode or recoveryCode, not both',
  });

export const changePasswordBodySchema = z
  .object({
    currentPassword: z.string().min(1).max(128),
    newPassword: newPasswordSchema,
  })
  .strict();

export const refreshBodySchema = z
  .object({
    refreshToken: z.string().min(20).max(200),
  })
  .strict();

export const totpConfirmBodySchema = z
  .object({
    code: z.string().regex(/^\d{6}$/u),
  })
  .strict();

export type LoginBody = z.output<typeof loginBodySchema>;
