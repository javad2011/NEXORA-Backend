import { describe, expect, it } from 'vitest';
import { loginBodySchema, registerBodySchema, usernameSchema } from '../../src/modules/auth/auth.schemas.js';

describe('registration validation', () => {
  it('lowercases and accepts a username', () => {
    expect(usernameSchema.parse('  Alice_01 ')).toBe('alice_01');
  });

  it('rejects a username with spaces or capitals', () => {
    expect(usernameSchema.safeParse('Alice Smith').success).toBe(false);
  });

  it('accepts an email registration', () => {
    const result = registerBodySchema.safeParse({
      username: 'alice',
      email: 'Alice@Example.com',
      password: 'a-long-password-123',
      displayName: 'Alice',
    });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.email).toBe('alice@example.com');
  });

  it('accepts a phone registration', () => {
    expect(
      registerBodySchema.safeParse({
        username: 'bob',
        phone: '+1 555 0100',
        password: 'a-long-password-123',
        displayName: 'Bob',
      }).success,
    ).toBe(true);
  });

  it('requires an email or a phone', () => {
    expect(
      registerBodySchema.safeParse({
        username: 'carol',
        password: 'a-long-password-123',
        displayName: 'Carol',
      }).success,
    ).toBe(false);
  });

  it('requires a 12-character password', () => {
    expect(
      registerBodySchema.safeParse({
        username: 'dave',
        email: 'dave@example.com',
        password: 'short',
        displayName: 'Dave',
      }).success,
    ).toBe(false);
  });

  it('accepts a login by identifier', () => {
    expect(loginBodySchema.safeParse({ identifier: 'alice', password: 'secret' }).success).toBe(true);
  });
});
