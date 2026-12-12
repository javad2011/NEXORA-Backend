import { loadEnv } from '../config/env.js';
import { runMigrations } from './migrator.js';

const env = loadEnv();
runMigrations(env, (message) => console.log(message))
  .then(() => process.exit(0))
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
