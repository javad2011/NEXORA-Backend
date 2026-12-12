import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import type { DatabaseEnv } from '../config/env.js';
import * as schema from './schema.js';

export interface DatabaseHandle {
  db: ReturnType<typeof drizzle<typeof schema>>;
  pool: pg.Pool;
}

export function buildSslOption(env: DatabaseEnv): pg.PoolConfig['ssl'] {
  if (!env.DATABASE_SSL) return false;
  if (env.DATABASE_SSL_REJECT_UNAUTHORIZED === false && env.DATABASE_SSL_ALLOW_UNVERIFIED) {
    return { rejectUnauthorized: false };
  }
  return env.DATABASE_SSL_CA
    ? { rejectUnauthorized: true, ca: env.DATABASE_SSL_CA }
    : { rejectUnauthorized: true };
}

export function searchPathOption(env: Pick<DatabaseEnv, 'DATABASE_SCHEMA'>): string {
  // The schema name is validated by assertDatabaseSchema, so quoting is safe.
  return `-c search_path="${env.DATABASE_SCHEMA}"`;
}

export function createDatabase(env: DatabaseEnv): DatabaseHandle {
  const pool = new pg.Pool({
    connectionString: env.DATABASE_URL,
    max: env.DATABASE_POOL_MAX,
    ssl: buildSslOption(env),
    options: searchPathOption(env),
  });
  const db = drizzle(pool, { schema });
  return { db, pool };
}
