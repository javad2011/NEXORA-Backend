import type { FastifyInstance } from 'fastify';
import type { Env } from '../../config/env.js';
import { getRequestMeta } from '../../shared/request-meta.js';
import { bootstrapBodySchema } from '../auth/auth.schemas.js';
import type { BootstrapService } from './bootstrap.service.js';

export interface BootstrapRoutesDeps {
  env: Pick<Env, 'AUTH_RATE_LIMIT_MAX' | 'RATE_LIMIT_WINDOW_SECONDS'>;
  bootstrap: BootstrapService;
}

export function registerBootstrapRoutes(app: FastifyInstance, deps: BootstrapRoutesDeps): void {
  app.post(
    '/api/v1/bootstrap/owner',
    {
      config: {
        rateLimit: { max: deps.env.AUTH_RATE_LIMIT_MAX, timeWindow: deps.env.RATE_LIMIT_WINDOW_SECONDS * 1000 },
      },
    },
    async (request, reply) => {
      const body = bootstrapBodySchema.parse(request.body);
      const header = request.headers['x-bootstrap-token'];
      const owner = await deps.bootstrap.createFirstOwner(
        {
          email: body.email,
          password: body.password,
          providedToken: typeof header === 'string' ? header : undefined,
        },
        getRequestMeta(request),
      );
      return reply.status(201).send({ owner: { id: owner.id, email: owner.email } });
    },
  );

  app.post(
    '/api/v1/bootstrap/recover',
    {
      config: {
        rateLimit: { max: deps.env.AUTH_RATE_LIMIT_MAX, timeWindow: deps.env.RATE_LIMIT_WINDOW_SECONDS * 1000 },
      },
    },
    async (request, reply) => {
      const body = bootstrapBodySchema.parse(request.body);
      const header = request.headers['x-bootstrap-token'];
      const owner = await deps.bootstrap.recoverOwner(
        {
          email: body.email,
          password: body.password,
          providedToken: typeof header === 'string' ? header : undefined,
        },
        getRequestMeta(request),
      );
      return reply.status(200).send({ owner: { id: owner.id, email: owner.email } });
    },
  );
}