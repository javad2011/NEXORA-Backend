import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type pg from 'pg';
import { MIGRATIONS_TABLE } from './migrator.js';
import { quoteIdentifier } from './schema-name.js';

export function resolveMigrationsDir(env: { MIGRATIONS_DIR: string }): string {
  return path.resolve(process.cwd(), env.MIGRATIONS_DIR);
}

export async function countAppliedMigrations(pool: pg.Pool, schema: string): Promise<number> {
  const table = `${quoteIdentifier(schema)}."${MIGRATIONS_TABLE}"`;
  const result = await pool.query<{ count: string }>(`select count(*)::text as count from ${table}`);
  return Number(result.rows[0]?.count ?? 0);
}

export async function countSchemaTables(pool: pg.Pool, schema: string): Promise<number> {
  const result = await pool.query<{ count: string }>(
    'select count(*)::text as count from information_schema.tables where table_schema = $1',
    [schema],
  );
  return Number(result.rows[0]?.count ?? 0);
}

export async function readExpectedMigrationCount(migrationsDir: string): Promise<number> {
  const journal = JSON.parse(await readFile(path.join(migrationsDir, 'meta', '_journal.json'), 'utf8')) as {
    entries?: unknown[];
  };
  return journal.entries?.length ?? 0;
}

export async function assertSchemaUpToDate(
  pool: pg.Pool,
  migrationsDir: string,
  schema: string,
  expectedTables: number,
): Promise<void> {
  const expected = await readExpectedMigrationCount(migrationsDir);
  const applied = await countAppliedMigrations(pool, schema);
  if (applied !== expected) {
    throw new Error(`Database schema ${schema} is behind: ${applied} of ${expected} migrations applied`);
  }
  const tables = await countSchemaTables(pool, schema);
  if (tables < expectedTables) {
    throw new Error(`Database schema ${schema} has ${tables} tables, expected at least ${expectedTables}`);
  }
}
