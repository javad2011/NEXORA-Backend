import { describe, expect, it } from 'vitest';
import { createChatBodySchema, sendMessageBodySchema } from '../../src/modules/chat/chat.schemas.js';

describe('chat validation', () => {
  it('accepts a username for a new chat', () => {
    expect(createChatBodySchema.safeParse({ username: 'alice' }).success).toBe(true);
  });

  it('rejects unknown chat fields', () => {
    expect(createChatBodySchema.safeParse({ username: 'alice', admin: true }).success).toBe(false);
  });

  it('accepts a message with a client UUID', () => {
    expect(
      sendMessageBodySchema.safeParse({
        clientMessageId: '11111111-2222-4333-8444-555555555555',
        body: '  hello  ',
      }).success,
    ).toBe(true);
  });

  it('trims the message body', () => {
    const result = sendMessageBodySchema.parse({
      clientMessageId: '11111111-2222-4333-8444-555555555555',
      body: '  hello  ',
    });
    expect(result.body).toBe('hello');
  });

  it('rejects an empty message', () => {
    expect(
      sendMessageBodySchema.safeParse({
        clientMessageId: '11111111-2222-4333-8444-555555555555',
        body: '   ',
      }).success,
    ).toBe(false);
  });

  it('rejects a non-UUID client message id', () => {
    expect(sendMessageBodySchema.safeParse({ clientMessageId: 'x', body: 'hello' }).success).toBe(false);
  });
});
