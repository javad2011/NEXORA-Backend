import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import type { DatabaseEnv } from '../config/env.js';
import { buildSslOption, resolveConnectionString } from './client.js';
import { resolveMigrationsDir } from './schema-check.js';

export const MIGRATION_LOCK_KEY = '7261948301';

const POLL_INTERVAL_MS = 500;

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

async function acquireLock(client: pg.Client, timeoutSeconds: number): Promise<void> {
  const deadline = Date.now() + timeoutSeconds * 1000;
  for (;;) {
    const result = await client.query<{ locked: boolean }>('select pg_try_advisory_lock($1::bigint) as locked', [
      MIGRATION_LOCK_KEY,
    ]);
    if (result.rows[0]?.locked) {
      return;
    }
    if (Date.now() >= deadline) {
      throw new Error(`Timed out after ${timeoutSeconds}s waiting for the migration lock`);
    }
    await sleep(POLL_INTERVAL_MS);
  }
}

export async function runMigrations(env: DatabaseEnv, log: (message: string) => void = () => undefined): Promise<void> {
  const migrationsDir = resolveMigrationsDir(env);
  const client = new pg.Client({
    connectionString: resolveConnectionString(env),
    ssl: buildSslOption(env),
  });
  await client.connect();
  try {
    log('Waiting for migration lock');
    await acquireLock(client, env.MIGRATION_LOCK_TIMEOUT_SECONDS);
    log('Migration lock acquired');
    try {
      await migrate(drizzle(client), { migrationsFolder: migrationsDir });
    } finally {
      await client.query('select pg_advisory_unlock($1::bigint)', [MIGRATION_LOCK_KEY]).catch(() => undefined);
    }
    log('Migration lock released');
  } finally {
    await client.end();
  }
}
