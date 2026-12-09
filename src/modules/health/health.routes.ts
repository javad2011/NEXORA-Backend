import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { countAppliedMigrations } from '../../db/schema-check.js';

export interface HealthRoutesDeps {
  pool: pg.Pool;
  expectedMigrationCount: number;
}

export function registerHealthRoutes(app: FastifyInstance, deps: HealthRoutesDeps): void {
  app.get('/health', { config: { rateLimit: false } }, async () => {
    return { status: 'ok' };
  });

  app.get('/ready', { config: { rateLimit: false } }, async (_request, reply) => {
    const checks: { database: string; migrations: string } = { database: 'ok', migrations: 'ok' };

    try {
      await deps.pool.query('select 1');
    } catch {
      checks.database = 'unavailable';
    }

    if (checks.database === 'ok') {
      try {
        const applied = await countAppliedMigrations(deps.pool);
        if (applied !== deps.expectedMigrationCount) {
          checks.migrations = 'pending';
        }
      } catch {
        checks.migrations = 'unknown';
      }
    } else {
      checks.migrations = 'unknown';
    }

    const ready = checks.database === 'ok' && checks.migrations === 'ok';
    return reply.status(ready ? 200 : 503).send({ status: ready ? 'ready' : 'not_ready', checks });
  });
}
