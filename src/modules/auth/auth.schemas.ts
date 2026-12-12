import { z } from 'zod';

export const usernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3)
  .max(24)
  .regex(/^[a-z0-9_]+$/u, 'Use 3-24 lowercase letters, digits or underscores');

export const displayNameSchema = z.string().trim().min(1).max(60);

export const passwordSchema = z.string().min(12).max(200);

export const registerBodySchema = z
  .object({
    username: usernameSchema,
    email: z.string().trim().toLowerCase().email().max(254).optional(),
    phone: z
      .string()
      .trim()
      .max(32)
      .regex(/^\+?[0-9 ()-]{7,32}$/u, 'Use a valid phone number')
      .optional(),
    password: passwordSchema,
    displayName: displayNameSchema,
    locale: z.enum(['en', 'fa', 'ar', 'es']).default('en'),
  })
  .strict()
  .refine((body) => Boolean(body.email || body.phone), {
    message: 'Provide an email address or a phone number',
    path: ['email'],
  });

export const loginBodySchema = z
  .object({
    identifier: z.string().trim().min(3).max(254),
    password: z.string().min(1).max(200),
  })
  .strict();

export const refreshBodySchema = z
  .object({
    refreshToken: z.string().trim().min(20).max(200).optional(),
  })
  .strict()
  .default({});

export type RegisterBody = z.output<typeof registerBodySchema>;
export type LoginBody = z.output<typeof loginBodySchema>;
