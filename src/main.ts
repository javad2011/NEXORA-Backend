// Loaded first so OpenTelemetry patches modules before the app imports them.
import { shutdownTelemetry } from './instrumentation.js';
import { buildApp } from './app.js';
import { loadEnv } from './config/env.js';
import type { Env } from './config/env.js';
import { createDatabase } from './db/client.js';
import { runMigrations } from './db/migrator.js';
import { assertSchemaUpToDate, resolveMigrationsDir } from './db/schema-check.js';

function readEnvOrExit(): Env {
  try {
    return loadEnv();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}

async function main(): Promise<void> {
  const env = readEnvOrExit();
  const database = createDatabase(env);
  const app = await buildApp({ env, database });

  try {
    if (env.RUN_MIGRATIONS_ON_START) {
      await runMigrations(env, (message) => app.log.info(message));
    }
    await assertSchemaUpToDate(database.pool, resolveMigrationsDir(env), env.DATABASE_SCHEMA, 5);
  } catch (error) {
    app.log.fatal({ err: error }, 'Schema check failed');
    await app.close();
    process.exit(1);
  }

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info({ signal }, 'Shutting down');
    await app.close();
    await shutdownTelemetry();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await app.listen({ host: env.HOST, port: env.PORT });
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
