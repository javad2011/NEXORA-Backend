import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { MIGRATION_LOCK_KEY, runMigrations } from '../../src/db/migrator.js';
import { assertSchemaUpToDate, resolveMigrationsDir } from '../../src/db/schema-check.js';
import { buildTestEnv } from '../helpers/context.js';

describe('migrations', () => {
  const env = buildTestEnv();
  const pool = new pg.Pool({ connectionString: env.DATABASE_URL, max: 2 });

  afterAll(async () => {
    await pool.end();
  });

  it('applies cleanly and is idempotent', async () => {
    await runMigrations(env);
    await runMigrations(env);
    await expect(assertSchemaUpToDate(pool, resolveMigrationsDir(env))).resolves.toBeUndefined();
    const tables = await pool.query<{ table_name: string }>(
      "select table_name from information_schema.tables where table_schema = 'public' order by table_name",
    );
    const names = tables.rows.map((row) => row.table_name);
    for (const expected of [
      'audit_logs',
      'bootstrap_state',
      'device_pairings',
      'devices',
      'owners',
      'refresh_tokens',
      'totp_recovery_codes',
    ]) {
      expect(names).toContain(expected);
    }
  });

  it('serializes concurrent runners', async () => {
    await Promise.all([runMigrations(env), runMigrations(env), runMigrations(env)]);
    await expect(assertSchemaUpToDate(pool, resolveMigrationsDir(env))).resolves.toBeUndefined();
  });

  it('waits for a held advisory lock and fails after the timeout', async () => {
    const holder = new pg.Client({ connectionString: env.DATABASE_URL });
    await holder.connect();
    try {
      await holder.query('select pg_advisory_lock($1::bigint)', [MIGRATION_LOCK_KEY]);
      const shortTimeout = buildTestEnv({ MIGRATION_LOCK_TIMEOUT_SECONDS: '1' });
      await expect(runMigrations(shortTimeout)).rejects.toThrow(/migration lock/u);
    } finally {
      await holder.query('select pg_advisory_unlock($1::bigint)', [MIGRATION_LOCK_KEY]);
      await holder.end();
    }
  });
});
