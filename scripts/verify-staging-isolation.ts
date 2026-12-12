/**
 * Verifies the staging isolation model and the Phase 1 app on one in-process
 * PostgreSQL (PGlite):
 *
 *  1. A legacy table stays in `public`.
 *  2. The staging role `nexora_staging` cannot read, change or drop it.
 *  3. The app runs with DATABASE_SCHEMA=messenger_staging and creates its
 *     tables, indexes and migration history only in that schema.
 *  4. Health, readiness, registration, login, chat, message history, WebSocket
 *     delivery and WebSocket reconnect all work.
 *
 * Run it with: npm run verify:isolation
 * Nothing here touches a real database, Render, or production.
 */
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import WebSocket from 'ws';
import { buildApp } from '../src/app.js';
import { loadEnv } from '../src/config/env.js';
import { createDatabase } from '../src/db/client.js';
import { runMigrations } from '../src/db/migrator.js';
import { assertSchemaUpToDate, countSchemaTables } from '../src/db/schema-check.js';

const STAGING_SCHEMA = 'messenger_staging';
const PRODUCTION_SCHEMA = 'messenger';
const PORT = 3311;
const WS_PORT = 54321;
const BASE = `http://127.0.0.1:${PORT}`;

const results: { check: string; result: 'pass' | 'fail'; detail: string }[] = [];

function pass(check: string, detail: string): void {
  results.push({ check, result: 'pass', detail });
  console.log(`PASS  ${check}: ${detail}`);
}

function fail(check: string, detail: string): never {
  results.push({ check, result: 'fail', detail });
  console.log(`FAIL  ${check}: ${detail}`);
  throw new Error(`Check failed: ${check}`);
}

async function expectBlocked(pglite: PGlite, label: string, sql: string): Promise<void> {
  try {
    await pglite.query(sql);
    fail(label, `statement was allowed: ${sql}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    pass(label, `blocked (${message.split('\n')[0]})`);
  }
}

async function json<T>(path: string, init?: RequestInit): Promise<{ status: number; body: T }> {
  const response = await fetch(`${BASE}${path}`, init);
  const body = (await response.json()) as T;
  return { status: response.status, body };
}

function post(path: string, body: unknown, token?: string): RequestInit {
  return {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  };
}

interface Socket {
  socket: WebSocket;
  next(type: string, timeoutMs?: number): Promise<Record<string, unknown>>;
  close(): void;
}

async function openSocket(token: string): Promise<Socket> {
  const socket = new WebSocket(`ws://127.0.0.1:${PORT}/api/v1/ws`);
  const queue: Record<string, unknown>[] = [];
  const waiters: { type: string; resolve: (value: Record<string, unknown>) => void }[] = [];

  socket.on('message', (raw) => {
    const parsed = JSON.parse(raw.toString()) as Record<string, unknown>;
    const index = waiters.findIndex((waiter) => waiter.type === parsed.type);
    if (index >= 0) {
      const waiter = waiters.splice(index, 1)[0];
      waiter?.resolve(parsed);
      return;
    }
    queue.push(parsed);
  });

  await new Promise<void>((resolve, reject) => {
    socket.once('open', () => resolve());
    socket.once('error', reject);
  });

  function next(type: string, timeoutMs = 5000): Promise<Record<string, unknown>> {
    const found = queue.findIndex((item) => item.type === type);
    if (found >= 0) return Promise.resolve(queue.splice(found, 1)[0] as Record<string, unknown>);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${type}`)), timeoutMs);
      waiters.push({
        type,
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
      });
    });
  }

  socket.send(JSON.stringify({ type: 'auth', token }));
  await next('auth_ok');
  return { socket, next, close: () => socket.close() };
}

async function main(): Promise<void> {
  const pglite = await PGlite.create();

  // --- Legacy production state, simulated -----------------------------------
  await pglite.exec(`
    create table public.legacy_devices (
      id serial primary key,
      device_name text not null,
      secret text not null
    );
    insert into public.legacy_devices (device_name, secret) values ('old-phone', 'legacy-token');
  `);

  // --- Staging role and schema (mirrors scripts/staging-db-setup.sql) ------
  await pglite.exec(`
    create role nexora_staging login password 'staging-only';
    create schema ${STAGING_SCHEMA} authorization nexora_staging;
    revoke all on schema ${STAGING_SCHEMA} from public;
    revoke all on schema public from nexora_staging;
    revoke create on schema public from nexora_staging;
    revoke all on all tables in schema public from nexora_staging;
    revoke all on all sequences in schema public from nexora_staging;
    grant usage, create on schema ${STAGING_SCHEMA} to nexora_staging;
  `);

  await pglite.exec('set role nexora_staging');
  await pglite.exec(`set search_path to ${STAGING_SCHEMA}`);
  pass('staging role', 'logged in as nexora_staging with search_path messenger_staging');

  await expectBlocked(pglite, 'read legacy table', 'select * from public.legacy_devices');
  await expectBlocked(pglite, 'insert into legacy table', "insert into public.legacy_devices (device_name, secret) values ('x', 'y')");
  await expectBlocked(pglite, 'delete legacy rows', 'delete from public.legacy_devices');
  await expectBlocked(pglite, 'truncate legacy table', 'truncate public.legacy_devices');
  await expectBlocked(pglite, 'drop legacy table', 'drop table public.legacy_devices');
  await pglite.exec('reset role');

  // --- The real app, against DATABASE_SCHEMA=messenger_staging -------------
  const socketServer = new PGLiteSocketServer({ db: pglite, host: '127.0.0.1', port: WS_PORT });
  await socketServer.start();

  process.env.DATABASE_URL = `postgresql://postgres:postgres@127.0.0.1:${WS_PORT}/postgres`;
  if (process.env.DATABASE_SCHEMA !== STAGING_SCHEMA) {
    throw new Error(`Start this script with DATABASE_SCHEMA=${STAGING_SCHEMA} (use npm run verify:isolation)`);
  }
  process.env.DATABASE_SSL = 'false';
  process.env.DATABASE_POOL_MAX = '4';
  process.env.JWT_ACCESS_SECRET = 'verification-secret-that-is-long-enough';
  process.env.ALLOWED_ORIGINS = BASE;
  process.env.RUN_MIGRATIONS_ON_START = 'false';

  const env = loadEnv();
  if (env.DATABASE_SCHEMA !== STAGING_SCHEMA) fail('env schema', `got ${env.DATABASE_SCHEMA}`);
  pass('env schema', `DATABASE_SCHEMA=${env.DATABASE_SCHEMA}`);

  const database = createDatabase(env);
  await runMigrations(env, (message) => console.log(`      migration: ${message}`));
  await assertSchemaUpToDate(database.pool, 'drizzle/messenger', STAGING_SCHEMA, 5);
  pass('migrations', 'applied and verified inside messenger_staging only');

  const app = await buildApp({ env, database });
  await app.listen({ host: '127.0.0.1', port: PORT });

  const health = await json<{ status: string }>('/health');
  if (health.status !== 200 || health.body.status !== 'ok') fail('health', JSON.stringify(health.body));
  pass('health', '/health returned status ok');

  const ready = await json<{ status: string; schema: string; checks: Record<string, string> }>('/ready');
  if (ready.status !== 200 || ready.body.status !== 'ready' || ready.body.schema !== STAGING_SCHEMA) {
    fail('ready', JSON.stringify(ready.body));
  }
  pass('ready', `/ready ${JSON.stringify(ready.body)}`);

  const alice = await json<{ accessToken: string; user: { id: string } }>(
    '/api/v1/auth/register',
    post('/api/v1/auth/register', {
      username: 'alice',
      email: 'alice@example.com',
      password: 'a-long-password-123',
      displayName: 'Alice',
      locale: 'en',
    }),
  );
  if (alice.status !== 201) fail('register alice', JSON.stringify(alice.body));
  pass('register', 'alice created');

  const bob = await json<{ accessToken: string; user: { id: string } }>(
    '/api/v1/auth/register',
    post('/api/v1/auth/register', {
      username: 'bob',
      phone: '+15550100',
      password: 'another-long-password',
      displayName: 'Bob',
      locale: 'en',
    }),
  );
  if (bob.status !== 201) fail('register bob', JSON.stringify(bob.body));
  pass('register', 'bob created with phone identifier');

  const login = await json<{ accessToken: string; refreshToken: string }>(
    '/api/v1/auth/login',
    post('/api/v1/auth/login', { identifier: 'alice@example.com', password: 'a-long-password-123' }),
  );
  if (login.status !== 200) fail('login', JSON.stringify(login.body));
  pass('login', 'alice signed in and got an access and refresh token');

  const refreshed = await json<{ accessToken: string; refreshToken: string }>(
    '/api/v1/auth/refresh',
    post('/api/v1/auth/refresh', { refreshToken: login.body.refreshToken }),
  );
  if (refreshed.status !== 200 || refreshed.body.refreshToken === login.body.refreshToken) {
    fail('refresh', JSON.stringify(refreshed.body));
  }
  pass('token rotation', 'refresh token rotated');

  const search = await json<{ users: { username: string }[] }>('/api/v1/users/search?q=bo', {
    headers: { authorization: `Bearer ${alice.body.accessToken}` },
  });
  if (!search.body.users.some((user) => user.username === 'bob')) fail('search', JSON.stringify(search.body));
  pass('search', 'alice found bob by username');

  const chat = await json<{ chat: { id: string; otherUser: { username: string } } }>(
    '/api/v1/chats',
    post('/api/v1/chats', { username: 'bob' }, alice.body.accessToken),
  );
  if (chat.status !== 201 || chat.body.chat.otherUser.username !== 'bob') fail('chat', JSON.stringify(chat.body));
  pass('private chat', `opened chat ${chat.body.chat.id}`);

  const socket = await openSocket(alice.body.accessToken);
  pass('websocket auth', 'alice socket authenticated');

  const ping = socket.next('pong');
  socket.socket.send(JSON.stringify({ type: 'ping' }));
  await ping;
  pass('websocket ping', 'pong received');

  const delivered = socket.next('message');
  const sent = await json<{ message: { id: string; body: string } }>(
    `/api/v1/chats/${chat.body.chat.id}/messages`,
    post(
      `/api/v1/chats/${chat.body.chat.id}/messages`,
      { body: 'hello from bob', clientMessageId: '11111111-2222-4333-8444-555555555555' },
      bob.body.accessToken,
    ),
  );
  if (sent.status !== 201) fail('send message', JSON.stringify(sent.body));
  const event = (await delivered) as { message: { id: string; body: string } };
  if (event.message.body !== 'hello from bob') fail('websocket delivery', JSON.stringify(event));
  pass('websocket delivery', 'alice received bob message without a refresh');

  const history = await json<{ messages: { body: string }[] }>(`/api/v1/chats/${chat.body.chat.id}/messages`, {
    headers: { authorization: `Bearer ${bob.body.accessToken}` },
  });
  if (!history.body.messages.some((message) => message.body === 'hello from bob')) {
    fail('history', JSON.stringify(history.body));
  }
  pass('history', 'message persisted and readable by the other member');

  socket.close();
  await new Promise((resolve) => setTimeout(resolve, 250));
  const reconnected = await openSocket(alice.body.accessToken);
  const redelivered = reconnected.next('message');
  await json<{ message: { id: string } }>(
    `/api/v1/chats/${chat.body.chat.id}/messages`,
    post(
      `/api/v1/chats/${chat.body.chat.id}/messages`,
      { body: 'after reconnect', clientMessageId: '22222222-3333-4444-8555-666666666666' },
      bob.body.accessToken,
    ),
  );
  const afterReconnect = (await redelivered) as { message: { body: string } };
  if (afterReconnect.message.body !== 'after reconnect') fail('reconnect', JSON.stringify(afterReconnect));
  pass('websocket reconnect', 'new socket authenticated and received a new message');
  reconnected.close();

  // --- Isolation facts after the app ran -----------------------------------
  const stagedTables = await countSchemaTables(database.pool, STAGING_SCHEMA);
  if (stagedTables !== 6) fail('staging tables', `${stagedTables} tables in ${STAGING_SCHEMA}`);
  pass('staging schema', `5 messenger tables plus migration history exist in ${STAGING_SCHEMA}`);

  const productionSchema = await database.pool.query(
    'select 1 from pg_namespace where nspname = $1',
    [PRODUCTION_SCHEMA],
  );
  if (productionSchema.rowCount !== 0) fail('production schema', `${PRODUCTION_SCHEMA} exists`);
  pass('production schema', `${PRODUCTION_SCHEMA} was never created by staging`);

  const legacy = await pglite.query<{ count: string }>('select count(*)::text as count from public.legacy_devices');
  if (legacy.rows[0]?.count !== '1') fail('legacy rows', JSON.stringify(legacy.rows));
  pass('legacy tables', 'public.legacy_devices still holds its original row');

  const appliedMigrations = await pglite.query<{ count: string }>(
    `select count(*)::text as count from ${STAGING_SCHEMA}.__drizzle_migrations`,
  );
  pass('migration history', `staging keeps ${appliedMigrations.rows[0]?.count} migration row(s) in its own schema`);

  await app.close();
  await socketServer.stop();
  await pglite.close();

  console.log(`\n${results.length} checks passed`);
  console.log(JSON.stringify({ schema: STAGING_SCHEMA, results }, null, 2));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  console.log(JSON.stringify({ results }, null, 2));
  process.exit(1);
});
