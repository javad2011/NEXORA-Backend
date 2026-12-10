import { drizzle } from 'drizzle-orm/node-postgres';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import type { DatabaseEnv } from '../config/env.js';
import * as schema from './schema.js';

export type Database = NodePgDatabase<typeof schema>;

export interface DatabaseHandle {
  pool: pg.Pool;
  db: Database;
}

export function buildSslOption(env: DatabaseEnv): pg.ClientConfig['ssl'] {
  if (!env.DATABASE_SSL) {
    return undefined;
  }
  const ssl: { rejectUnauthorized: boolean; ca?: string } = {
    rejectUnauthorized: env.DATABASE_SSL_REJECT_UNAUTHORIZED,
  };
  if (env.DATABASE_SSL_CA !== undefined) {
    ssl.ca = env.DATABASE_SSL_CA;
  }
  return ssl;
}

/**
 * node-postgres lets `sslmode` in the connection string replace the explicit `ssl` object.
 * Remove those parameters so DATABASE_SSL_* stays the single source of truth when TLS is on.
 */
export function resolveConnectionString(env: DatabaseEnv): string {
  if (!env.DATABASE_SSL) {
    return env.DATABASE_URL;
  }
  const url = new URL(env.DATABASE_URL);
  url.searchParams.delete('sslmode');
  url.searchParams.delete('sslrootcert');
  url.searchParams.delete('sslcert');
  url.searchParams.delete('sslkey');
  return url.toString();
}

export function createDatabase(env: DatabaseEnv): DatabaseHandle {
  const pool = new pg.Pool({
    connectionString: resolveConnectionString(env),
    max: env.DATABASE_POOL_MAX,
    ssl: buildSslOption(env),
  });
  const db = drizzle(pool, { schema });
  return { pool, db };
}
