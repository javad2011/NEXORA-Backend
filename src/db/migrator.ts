import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import type { DatabaseEnv } from '../config/env.js';
import { buildSslOption, searchPathOption } from './client.js';
import { quoteIdentifier } from './schema-name.js';
import { resolveMigrationsDir } from './schema-check.js';

export const MIGRATION_LOCK_KEY = '7261948302';

export const MIGRATIONS_TABLE = '__drizzle_migrations';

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
    if (result.rows[0]?.locked) return;
    if (Date.now() >= deadline) {
      throw new Error(`Timed out after ${timeoutSeconds}s waiting for the migration lock`);
    }
    await sleep(500);
  }
}

/**
 * Create the target schema when the role is allowed to. A staging role may be
 * limited to a schema that an operator already created; in that case the
 * schema must exist and the role must own it.
 */
async function ensureSchema(client: pg.Client, schema: string): Promise<void> {
  const existing = await client.query('select 1 from pg_namespace where nspname = $1', [schema]);
  if (existing.rowCount) return;
  try {
    await client.query(`create schema ${quoteIdentifier(schema)}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Schema "${schema}" does not exist and this role cannot create it: ${message}`);
  }
}

export async function runMigrations(env: DatabaseEnv, log: (message: string) => void = () => undefined): Promise<void> {
  const migrationsDir = resolveMigrationsDir(env);
  const schema = env.DATABASE_SCHEMA;
  const client = new pg.Client({
    connectionString: env.DATABASE_URL,
    ssl: buildSslOption(env),
    options: searchPathOption(env),
  });
  await client.connect();
  try {
    await ensureSchema(client, schema);
    log(`Using schema ${schema}`);
    log('Waiting for migration lock');
    await acquireLock(client, env.MIGRATION_LOCK_TIMEOUT_SECONDS);
    log('Migration lock acquired');
    try {
      await migrate(drizzle(client), {
        migrationsFolder: migrationsDir,
        migrationsSchema: schema,
        migrationsTable: MIGRATIONS_TABLE,
      });
    } finally {
      await client.query('select pg_advisory_unlock($1::bigint)', [MIGRATION_LOCK_KEY]).catch(() => undefined);
    }
    log('Migration lock released');
  } finally {
    await client.end();
  }
}
