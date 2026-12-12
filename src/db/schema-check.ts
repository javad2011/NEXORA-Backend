import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type pg from 'pg';

export function resolveMigrationsDir(env: { MIGRATIONS_DIR: string }): string {
  return path.resolve(process.cwd(), env.MIGRATIONS_DIR);
}

export async function countAppliedMigrations(pool: pg.Pool): Promise<number> {
  const result = await pool.query<{ count: string }>(
    'select count(*)::text as count from drizzle.__drizzle_migrations',
  );
  return Number(result.rows[0]?.count ?? 0);
}

export async function readExpectedMigrationCount(migrationsDir: string): Promise<number> {
  const journal = JSON.parse(await readFile(path.join(migrationsDir, 'meta', '_journal.json'), 'utf8')) as {
    entries?: unknown[];
  };
  return journal.entries?.length ?? 0;
}

export async function assertSchemaUpToDate(pool: pg.Pool, migrationsDir: string): Promise<void> {
  const expected = await readExpectedMigrationCount(migrationsDir);
  const applied = await countAppliedMigrations(pool);
  if (applied !== expected) {
    throw new Error(`Database schema is behind: ${applied} of ${expected} migrations applied`);
  }
}
