import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { countAppliedMigrations, countSchemaTables } from '../../db/schema-check.js';

export interface HealthRoutesDeps {
  pool: pg.Pool;
  schema: string;
  expectedMigrationCount: number;
  expectedTableCount: number;
}

export function registerHealthRoutes(app: FastifyInstance, deps: HealthRoutesDeps): void {
  app.get('/health', { config: { rateLimit: false } }, async () => ({ status: 'ok' }));

  app.get('/ready', { config: { rateLimit: false } }, async (_request, reply) => {
    const checks = { database: 'ok', migrations: 'ok', tables: 'ok' };
    try {
      await deps.pool.query('select 1');
    } catch {
      checks.database = 'unavailable';
    }
    if (checks.database === 'ok') {
      try {
        const applied = await countAppliedMigrations(deps.pool, deps.schema);
        if (applied !== deps.expectedMigrationCount) checks.migrations = 'pending';
      } catch {
        checks.migrations = 'missing';
      }
      try {
        const tables = await countSchemaTables(deps.pool, deps.schema);
        if (tables < deps.expectedTableCount) checks.tables = 'missing';
      } catch {
        checks.tables = 'missing';
      }
    } else {
      checks.migrations = 'unknown';
      checks.tables = 'unknown';
    }
    const ready =
      checks.database === 'ok' && checks.migrations === 'ok' && checks.tables === 'ok';
    return reply
      .status(ready ? 200 : 503)
      .send({ status: ready ? 'ready' : 'not_ready', schema: deps.schema, checks });
  });
}
