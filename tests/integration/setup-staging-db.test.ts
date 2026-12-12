import { spawn } from 'node:child_process';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { afterEach, describe, expect, it } from 'vitest';

const PASSWORD = 'test-password-0123456789';
const VITEST_TIMEOUT = 60_000;

interface RunResult {
  code: number | null;
  out: string;
}

function runSetup(port: number): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn('node_modules/.bin/tsx', ['scripts/setup-staging-db.ts'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        ADMIN_DATABASE_URL: `postgresql://postgres:postgres@127.0.0.1:${port}/postgres`,
        ADMIN_DATABASE_SSL: 'false',
        STAGING_DB_PASSWORD: PASSWORD,
      },
    });
    let out = '';
    child.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      out += chunk.toString();
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, out }));
  });
}

interface Database {
  db: PGlite;
  port: number;
  socket: PGLiteSocketServer;
  close(): Promise<void>;
}

const open: Database[] = [];

async function startDatabase(sql: string, port: number): Promise<Database> {
  const db = await PGlite.create();
  if (sql.trim()) await db.exec(sql);
  const socket = new PGLiteSocketServer({ db, host: '127.0.0.1', port });
  await socket.start();
  const handle: Database = {
    db,
    port,
    socket,
    async close() {
      await socket.stop();
      await db.close();
    },
  };
  open.push(handle);
  return handle;
}

async function roleExists(db: PGlite): Promise<boolean> {
  const result = await db.query<{ count: string }>(
    "select count(*)::text as count from pg_roles where rolname = 'nexora_staging'",
  );
  return result.rows[0]?.count === '1';
}

afterEach(async () => {
  while (open.length > 0) {
    await open.pop()?.close();
  }
});

describe('setup-staging-db', () => {
  it(
    'verifies isolation against a real legacy table',
    async () => {
      const { db, port } = await startDatabase(
        `create table public.legacy_devices (id serial primary key, device_name text not null, secret text not null);
         insert into public.legacy_devices (device_name, secret) values ('old-phone', 'legacy-token');`,
        54401,
      );

      const result = await runSetup(port);

      expect(result.code).toBe(0);
      expect(result.out).toContain('legacy data: 1 table(s) in public: legacy_devices');
      expect(result.out).toContain('Isolation verified.');
      expect(result.out).not.toContain(PASSWORD);
      expect(await roleExists(db)).toBe(true);

      await db.exec('set role nexora_staging');
      await expect(db.query('select * from public.legacy_devices')).rejects.toThrow(/permission denied/iu);
      await db.exec('reset role');
    },
    VITEST_TIMEOUT,
  );

  it(
    'refuses to call a database with no legacy table isolated',
    async () => {
      const { db, port } = await startDatabase('', 54402);

      const result = await runSetup(port);

      expect(result.code).toBe(4);
      expect(result.out).toContain('has no tables, so isolation cannot be proven');
      expect(result.out).not.toContain('Isolation verified.');
      expect(await roleExists(db)).toBe(false);
    },
    VITEST_TIMEOUT,
  );

  it(
    'stops when PUBLIC can read a legacy table, and does not revoke PUBLIC',
    async () => {
      const { db, port } = await startDatabase(
        `create table public.legacy_devices (id serial primary key, secret text not null);
         insert into public.legacy_devices (secret) values ('legacy-token');
         grant select on public.legacy_devices to public;`,
        54403,
      );

      const result = await runSetup(port);

      expect(result.code).toBe(5);
      expect(result.out).toContain('PUBLIC gives access to legacy or production objects');
      expect(result.out).toContain('SELECT on table public.legacy_devices');
      expect(result.out).not.toContain('Isolation verified.');
      expect(await roleExists(db)).toBe(false);

      const stillGranted = await db.query<{ public_can_read: boolean }>(
        'select has_table_privilege(0, $1, $2) as public_can_read',
        ['public.legacy_devices', 'SELECT'],
      );
      expect(stillGranted.rows[0]?.public_can_read).toBe(true);
    },
    VITEST_TIMEOUT,
  );

  it(
    'stops on an unexpected object in messenger_staging',
    async () => {
      const { db, port } = await startDatabase(
        `create table public.legacy_devices (id serial primary key, secret text not null);
         create role nexora_staging login password 'test-password-0123456789';
         create schema messenger_staging authorization nexora_staging;
         create table messenger_staging.unexpected_object (id integer);`,
        54404,
      );

      const result = await runSetup(port);

      expect(result.code).toBe(6);
      expect(result.out).toContain('holds unexpected objects: table unexpected_object');
      expect(result.out).not.toContain('Isolation verified.');
      expect(await roleExists(db)).toBe(true);
      const kept = await db.query<{ count: string }>(
        "select count(*)::text as count from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'messenger_staging' and c.relname = 'unexpected_object'",
      );
      expect(kept.rows[0]?.count).toBe('1');
    },
    VITEST_TIMEOUT,
  );

  it(
    'keeps the expected table names in step with src/db/schema.ts',
    async () => {
      process.env.DATABASE_SCHEMA = 'messenger';
      const schema = await import('../../src/db/schema.js');
      const { getTableName } = await import('drizzle-orm');
      const names = [schema.users, schema.sessions, schema.chats, schema.chatMembers, schema.messages].map(
        (table) => getTableName(table),
      );
      const script = await import('node:fs/promises').then((fs) =>
        fs.readFile('scripts/setup-staging-db.ts', 'utf8'),
      );
      for (const name of names) {
        expect(script).toContain(`'${name}'`);
      }
    },
    VITEST_TIMEOUT,
  );
});
