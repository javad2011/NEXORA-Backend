import type { FastifyInstance } from 'fastify';
import type { Env } from '../../config/env.js';
import { protectedRoute, requireAuth } from '../../plugins/auth-guard.js';
import type { AuthGuard } from '../../plugins/auth-guard.js';
import { getRequestMeta } from '../../shared/request-meta.js';
import {
  changePasswordBodySchema,
  loginBodySchema,
  refreshBodySchema,
  totpConfirmBodySchema,
} from './auth.schemas.js';
import type { AuthService } from './auth.service.js';
import type { SessionService } from './session.service.js';
import type { TotpService } from './totp.service.js';

export interface AuthRoutesDeps {
  env: Pick<Env, 'AUTH_RATE_LIMIT_MAX' | 'RATE_LIMIT_WINDOW_SECONDS'>;
  auth: AuthService;
  sessions: SessionService;
  totp: TotpService;
  authenticate: AuthGuard;
}

export function registerAuthRoutes(app: FastifyInstance, deps: AuthRoutesDeps): void {
  const strictLimit = {
    rateLimit: { max: deps.env.AUTH_RATE_LIMIT_MAX, timeWindow: deps.env.RATE_LIMIT_WINDOW_SECONDS * 1000 },
  };

  app.post('/api/v1/auth/login', { config: strictLimit }, async (request, reply) => {
    const body = loginBodySchema.parse(request.body);
    const tokens = await deps.auth.login(body, getRequestMeta(request));
    return reply.send(tokens);
  });

  app.post('/api/v1/auth/refresh', { config: strictLimit }, async (request, reply) => {
    const body = refreshBodySchema.parse(request.body);
    const tokens = await deps.sessions.rotate(body.refreshToken, getRequestMeta(request));
    return reply.send(tokens);
  });

  app.post('/api/v1/auth/logout', { config: strictLimit }, async (request, reply) => {
    const body = refreshBodySchema.parse(request.body);
    await deps.sessions.revokeByRefreshToken(body.refreshToken, getRequestMeta(request));
    return reply.status(204).send();
  });

  app.post('/api/v1/auth/password', protectedRoute(deps.authenticate, strictLimit), async (request, reply) => {
    const { ownerId } = requireAuth(request);
    const body = changePasswordBodySchema.parse(request.body);
    await deps.auth.changePassword(ownerId, body, getRequestMeta(request));
    return reply.status(204).send();
  });

  app.get('/api/v1/auth/me', protectedRoute(deps.authenticate), async (request) => {
    const { ownerId } = requireAuth(request);
    return deps.auth.getProfile(ownerId);
  });

  app.post('/api/v1/auth/2fa/setup', protectedRoute(deps.authenticate, strictLimit), async (request) => {
    const { ownerId } = requireAuth(request);
    return deps.totp.beginSetup(ownerId, getRequestMeta(request));
  });

  app.post('/api/v1/auth/2fa/verify', protectedRoute(deps.authenticate, strictLimit), async (request) => {
    const { ownerId } = requireAuth(request);
    const body = totpConfirmBodySchema.parse(request.body);
    return deps.totp.confirmSetup(ownerId, body.code, getRequestMeta(request));
  });
}
