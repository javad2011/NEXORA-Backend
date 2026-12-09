import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type pg from 'pg';

export function resolveMigrationsDir(env: { MIGRATIONS_DIR: string }): string {
  return path.resolve(process.cwd(), env.MIGRATIONS_DIR);
}

export async function readExpectedMigrationCount(migrationsDir: string): Promise<number> {
  const raw = await readFile(path.join(migrationsDir, 'meta', '_journal.json'), 'utf8');
  const journal = JSON.parse(raw) as { entries?: unknown[] };
  return Array.isArray(journal.entries) ? journal.entries.length : 0;
}

export async function countAppliedMigrations(pool: pg.Pool): Promise<number> {
  try {
    const result = await pool.query<{ count: number }>(
      'select count(*)::int as count from drizzle."__drizzle_migrations"',
    );
    return result.rows[0]?.count ?? 0;
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === '42P01' || code === '3F000') {
      return 0;
    }
    throw error;
  }
}

export async function assertSchemaUpToDate(pool: pg.Pool, migrationsDir: string): Promise<void> {
  const expected = await readExpectedMigrationCount(migrationsDir);
  const applied = await countAppliedMigrations(pool);
  if (applied !== expected) {
    throw new Error(
      `Database schema is out of date: ${applied} migrations applied, ${expected} expected. Run the migration command before starting the API.`,
    );
  }
}
