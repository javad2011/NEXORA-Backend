import { loadDatabaseEnv } from '../config/env.js';
import { runMigrations } from './migrator.js';

async function main(): Promise<void> {
  const env = loadDatabaseEnv();
  await runMigrations(env, (message) => {
    console.log(message);
  });
  console.log('Migrations complete');
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
