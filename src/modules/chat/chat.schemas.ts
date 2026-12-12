import { z } from 'zod';
import { usernameSchema } from '../auth/auth.schemas.js';

export const createChatBodySchema = z
  .object({
    username: usernameSchema,
  })
  .strict();

export const sendMessageBodySchema = z
  .object({
    clientMessageId: z.string().uuid(),
    body: z.string().trim().min(1).max(4000),
  })
  .strict();

export const chatIdParamSchema = z.object({
  chatId: z.string().uuid(),
});

export const messageQuerySchema = z
  .object({
    before: z.string().datetime().optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict();

export const userSearchQuerySchema = z
  .object({
    q: z.string().trim().min(1).max(60),
  })
  .strict();
