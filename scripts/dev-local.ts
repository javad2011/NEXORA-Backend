import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { buildApp } from '../src/app.js';
import { loadEnv } from '../src/config/env.js';
import { createDatabase } from '../src/db/client.js';

const schema = process.env.DATABASE_SCHEMA ?? 'messenger';
const pglite = await PGlite.create();
await pglite.exec(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
await pglite.exec(`SET search_path TO "${schema}"`);
await pglite.exec(await readFile('drizzle/messenger/0000_messenger_schema.sql', 'utf8'));
await pglite.exec(`
  CREATE TABLE IF NOT EXISTS "${schema}"."__drizzle_migrations" (
    id serial PRIMARY KEY,
    hash text NOT NULL,
    created_at bigint NOT NULL
  );
`);
for (let index = 0; index < 1; index += 1) {
  await pglite.exec(
    `INSERT INTO "${schema}"."__drizzle_migrations" (hash, created_at) VALUES ('local-${index}', ${Date.now() + index})`,
  );
}

const socket = new PGLiteSocketServer({ db: pglite, host: '127.0.0.1', port: 54320 });
await socket.start();

process.env.NODE_ENV = 'development';
process.env.HOST = '0.0.0.0';
process.env.PORT = '3000';
process.env.LOG_LEVEL = 'warn';
process.env.DATABASE_URL = 'postgresql://postgres:postgres@127.0.0.1:54320/postgres';
process.env.DATABASE_SCHEMA = schema;
process.env.DATABASE_POOL_MAX = '1';
process.env.DATABASE_SSL = 'false';
process.env.JWT_ACCESS_SECRET = 'local-development-secret-that-is-long-enough';
process.env.RUN_MIGRATIONS_ON_START = 'false';

const env = loadEnv();
const database = createDatabase(env);
const app = await buildApp({ env, database });
await app.listen({ host: '0.0.0.0', port: 3000 });
console.log('local messenger ready on http://127.0.0.1:3000');

const shutdown = async (): Promise<void> => {
  await app.close();
  await socket.stop();
  await pglite.close();
  process.exit(0);
};
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
