import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Env } from '../../config/env.js';
import { requireAuth } from '../../plugins/auth-guard.js';
import type { AuthGuard } from '../../plugins/auth-guard.js';
import type { AuthService, RequestMeta } from './auth.service.js';
import { loginBodySchema, refreshBodySchema, registerBodySchema } from './auth.schemas.js';

const REFRESH_COOKIE = 'nexora_refresh';

export interface AuthRoutesDeps {
  env: Pick<
    Env,
    'NODE_ENV' | 'AUTH_RATE_LIMIT_MAX' | 'RATE_LIMIT_WINDOW_SECONDS' | 'REFRESH_TOKEN_TTL_SECONDS'
  >;
  auth: AuthService;
  authenticate: AuthGuard;
}

function meta(request: FastifyRequest): RequestMeta {
  const userAgent = request.headers['user-agent'];
  return {
    ipAddress: request.clientIp || request.ip,
    userAgent: typeof userAgent === 'string' ? userAgent : null,
  };
}

function setRefreshCookie(reply: FastifyReply, token: string, deps: AuthRoutesDeps): void {
  reply.setCookie(REFRESH_COOKIE, token, {
    httpOnly: true,
    sameSite: 'strict',
    secure: deps.env.NODE_ENV === 'production',
    path: '/api/v1/auth',
    maxAge: deps.env.REFRESH_TOKEN_TTL_SECONDS,
  });
}

function clearRefreshCookie(reply: FastifyReply): void {
  reply.clearCookie(REFRESH_COOKIE, { path: '/api/v1/auth' });
}

export function registerAuthRoutes(app: FastifyInstance, deps: AuthRoutesDeps): void {
  const strictLimit = {
    rateLimit: { max: deps.env.AUTH_RATE_LIMIT_MAX, timeWindow: deps.env.RATE_LIMIT_WINDOW_SECONDS * 1000 },
  };

  app.post('/api/v1/auth/register', { config: strictLimit }, async (request, reply) => {
    const body = registerBodySchema.parse(request.body);
    const result = await deps.auth.register(body, meta(request));
    setRefreshCookie(reply, result.refreshToken, deps);
    return reply.status(201).send(result);
  });

  app.post('/api/v1/auth/login', { config: strictLimit }, async (request, reply) => {
    const body = loginBodySchema.parse(request.body);
    const result = await deps.auth.login(body, meta(request));
    setRefreshCookie(reply, result.refreshToken, deps);
    return reply.send(result);
  });

  app.post('/api/v1/auth/refresh', { config: strictLimit }, async (request, reply) => {
    const body = refreshBodySchema.parse(request.body ?? {});
    const token = request.cookies[REFRESH_COOKIE] ?? body.refreshToken;
    if (!token) {
      return reply.status(401).send({ error: { code: 'invalid_refresh', message: 'Session expired. Sign in again.' } });
    }
    const result = await deps.auth.refresh(token, meta(request));
    setRefreshCookie(reply, result.refreshToken, deps);
    return reply.send(result);
  });

  app.post('/api/v1/auth/logout', { config: strictLimit }, async (request, reply) => {
    const body = refreshBodySchema.parse(request.body ?? {});
    const token = request.cookies[REFRESH_COOKIE] ?? body.refreshToken;
    if (token) await deps.auth.logout(token);
    clearRefreshCookie(reply);
    return reply.status(204).send();
  });

  app.get('/api/v1/auth/me', { preHandler: deps.authenticate, config: { requireAuth: true } }, async (request) => {
    const { userId } = requireAuth(request);
    return { user: await deps.auth.me(userId) };
  });
}
