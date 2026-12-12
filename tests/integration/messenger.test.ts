import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DatabaseHandle } from '../../src/db/client.js';
import * as schema from '../../src/db/schema.js';
import { createAuthService } from '../../src/modules/auth/auth.service.js';
import type { AuthService } from '../../src/modules/auth/auth.service.js';
import { createChatService } from '../../src/modules/chat/chat.service.js';
import type { ChatService } from '../../src/modules/chat/chat.service.js';
import { createJwtService } from '../../src/security/jwt.js';
import { createPasswordHasher } from '../../src/security/password.js';

const meta = { ipAddress: '127.0.0.1', userAgent: 'vitest' };

describe('messenger integration', () => {
  let client: PGlite;
  let auth: AuthService;
  let chats: ChatService;
  let alice: Awaited<ReturnType<AuthService['register']>>;
  let bob: Awaited<ReturnType<AuthService['register']>>;

  beforeAll(async () => {
    client = new PGlite();
    const sql = await readFile('drizzle/messenger/0000_messenger_schema.sql', 'utf8');
    await client.exec('create schema messenger');
    await client.exec('set search_path to messenger');
    await client.exec(sql);
    const db = drizzle(client, { schema }) as unknown as DatabaseHandle['db'];
    const hasher = createPasswordHasher({ memoryCost: 8192, timeCost: 2, parallelism: 1 });
    const jwt = createJwtService({
      secret: 'integration-secret-that-is-long-enough',
      issuer: 'nexora-test',
      audience: 'nexora-test-web',
      accessTtlSeconds: 900,
    });
    auth = createAuthService({
      db,
      env: {
        ACCESS_TOKEN_TTL_SECONDS: 900,
        REFRESH_TOKEN_TTL_SECONDS: 3600,
        JWT_ACCESS_SECRET: 'integration-secret-that-is-long-enough',
        JWT_ISSUER: 'nexora-test',
        JWT_AUDIENCE: 'nexora-test-web',
      },
      hasher,
      jwt,
    });
    chats = createChatService(db);
  });

  afterAll(async () => {
    await client.close();
  });

  it('creates the messenger tables and leaves public alone', async () => {
    const result = await client.query<{ table_name: string }>(
      `select table_name from information_schema.tables where table_schema = 'messenger' order by table_name`,
    );
    expect(result.rows.map((row) => row.table_name)).toEqual([
      'chat_members',
      'chats',
      'messages',
      'sessions',
      'users',
    ]);
    const publicTables = await client.query<{ count: string }>(
      `select count(*)::text as count from information_schema.tables where table_schema = 'public'`,
    );
    expect(publicTables.rows[0]?.count).toBe('0');
  });

  it('registers two users with unique usernames', async () => {
    alice = await auth.register(
      {
        username: 'alice',
        email: 'alice@example.com',
        password: 'a-long-password-123',
        displayName: 'Alice',
        locale: 'en',
      },
      meta,
    );
    bob = await auth.register(
      {
        username: 'bob',
        phone: '+15550100',
        password: 'another-long-password',
        displayName: 'Bob',
        locale: 'en',
      },
      meta,
    );
    expect(alice.user.username).toBe('alice');
    expect(bob.user.username).toBe('bob');
    await expect(
      auth.register(
        {
          username: 'alice',
          email: 'other@example.com',
          password: 'a-long-password-123',
          displayName: 'Other',
          locale: 'en',
        },
        meta,
      ),
    ).rejects.toThrow(/already in use/u);
  });

  it('logs in and rotates the refresh token', async () => {
    const login = await auth.login({ identifier: 'alice@example.com', password: 'a-long-password-123' }, meta);
    expect(login.accessToken).toBeTruthy();
    const refreshed = await auth.refresh(login.refreshToken, meta);
    expect(refreshed.accessToken).toBeTruthy();
    expect(refreshed.refreshToken).not.toBe(login.refreshToken);
    await expect(auth.refresh(login.refreshToken, meta)).rejects.toThrow(/Session expired/u);
  });

  it('opens a private chat and sends a message', async () => {
    const chat = await chats.openPrivateChat(alice.user.id, 'bob');
    expect(chat.otherUser?.username).toBe('bob');
    const message = await chats.sendMessage(
      alice.user.id,
      chat.id,
      'hello Bob',
      '11111111-2222-4333-8444-555555555555',
    );
    expect(message.body).toBe('hello Bob');
    const messages = await chats.listMessages(bob.user.id, chat.id, undefined, 50);
    expect(messages).toHaveLength(1);
    expect(messages[0]?.body).toBe('hello Bob');
  });

  it('deduplicates a retried message by client id', async () => {
    const chat = await chats.openPrivateChat(alice.user.id, 'bob');
    const first = await chats.sendMessage(
      alice.user.id,
      chat.id,
      'once',
      '22222222-3333-4444-8555-666666666666',
    );
    const second = await chats.sendMessage(
      alice.user.id,
      chat.id,
      'once',
      '22222222-3333-4444-8555-666666666666',
    );
    expect(second.id).toBe(first.id);
    const messages = await chats.listMessages(alice.user.id, chat.id, undefined, 50);
    expect(messages.filter((item) => item.id === first.id)).toHaveLength(1);
  });

  it('searches users and hides the current user', async () => {
    const results = await chats.searchUsers(alice.user.id, 'bo');
    expect(results.map((user) => user.username)).toContain('bob');
    expect(results.map((user) => user.username)).not.toContain('alice');
  });
});
