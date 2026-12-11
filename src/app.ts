import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import path from 'node:path';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import type { Env } from './config/env.js';
import type { DatabaseHandle } from './db/client.js';
import { readExpectedMigrationCount, resolveMigrationsDir } from './db/schema-check.js';
import { createAuditService } from './modules/audit/audit.service.js';
import { registerAuthRoutes } from './modules/auth/auth.routes.js';
import { createAuthService } from './modules/auth/auth.service.js';
import { createSessionService } from './modules/auth/session.service.js';
import { createTotpService } from './modules/auth/totp.service.js';
import { registerBootstrapRoutes } from './modules/bootstrap/bootstrap.routes.js';
import { registerDeviceRoutes } from './modules/devices/device.routes.js';
import { createDeviceService } from './modules/devices/device.service.js';
import { createDeviceEventBus } from './modules/devices/event-bus.js';
import { createWsConnectionPool } from './modules/devices/ws-connections.js';
import { createBootstrapService } from './modules/bootstrap/bootstrap.service.js';
import { createOwnerSignupMailer } from './lib/mailer/owner-signup.js';
import { registerHealthRoutes } from './modules/health/health.routes.js';
import { createAuthGuard } from './plugins/auth-guard.js';
import { registerErrorHandlers } from './plugins/error-handler.js';
import { createJwtService } from './security/jwt.js';
import { createPasswordHasher } from './security/password.js';
import { resolveClientIp } from './shared/client-ip.js';
import { AppError } from './shared/errors.js';
import type { RouteRecord } from './shared/route-registry.js';

export interface AppDependencies {
  env: Env;
  database: DatabaseHandle;
}

export async function buildApp(deps: AppDependencies): Promise<FastifyInstance> {
  const { env, database } = deps;

  const app = Fastify({
    logger: {
      level: env.LOG_LEVEL,
      redact: ['req.headers.authorization', 'req.headers["x-bootstrap-token"]', 'req.headers.cookie'],
    },
    // Trust one hop: the Render or nginx proxy in front of the app. A bare `true` would
    // trust client-supplied X-Forwarded-For entries, which would let a caller spoof the IP.
    trustProxy: env.TRUST_PROXY ? (_address: string, hop: number) => hop < 1 : false,
    bodyLimit: env.BODY_LIMIT_BYTES,
    requestIdHeader: 'x-request-id',
  });

  const routeRegistry: RouteRecord[] = [];
  app.decorate('routeRegistry', routeRegistry);
  app.decorateRequest('auth', null);
  app.decorateRequest('clientIp', '');
  app.addHook('onRequest', async (request) => {
    request.clientIp = resolveClientIp(request, env.TRUSTED_CLIENT_IP_HEADER);
  });
  app.addHook('onRoute', (route) => {
    const methods = Array.isArray(route.method) ? route.method : [route.method];
    routeRegistry.push({
      methods: methods.map((method) => String(method)),
      url: route.url,
      requireAuth: route.config?.requireAuth === true,
    });
  });

  app.addHook('onSend', async (_request, reply, payload) => {
    // The console is small and hashed; it should not be re-sent on every load,
    // but it also must not come from a stale cache after a deploy.
    reply.header('cache-control', 'no-store');
    return payload;
  });

  await app.register(helmet);
  await app.register(websocket);
  await app.register(cors, {
    origin: env.ALLOWED_ORIGINS.length > 0 ? env.ALLOWED_ORIGINS : false,
    methods: ['GET', 'POST', 'PATCH', 'DELETE'],
    allowedHeaders: ['content-type', 'authorization', 'x-device-token', 'x-bootstrap-token', 'x-request-id'],
  });
  await app.register(rateLimit, {
    global: true,
    max: env.RATE_LIMIT_GLOBAL_MAX,
    timeWindow: env.RATE_LIMIT_WINDOW_SECONDS * 1000,
    // One bucket per real client, not per proxy.
    keyGenerator: (request) => request.clientIp || request.ip,
    errorResponseBuilder: (_request, context) =>
      new AppError(429, 'rate_limited', `Rate limit exceeded, retry in ${context.after}`),
  });

  registerErrorHandlers(app);

  const { db, pool } = database;
  const audit = createAuditService(db);
  const hasher = createPasswordHasher({
    memoryCost: env.ARGON2_MEMORY_KIB,
    timeCost: env.ARGON2_TIME_COST,
    parallelism: env.ARGON2_PARALLELISM,
  });
  const jwt = createJwtService({
    secret: env.JWT_ACCESS_SECRET,
    issuer: env.JWT_ISSUER,
    audience: env.JWT_AUDIENCE,
    accessTtlSeconds: env.ACCESS_TOKEN_TTL_SECONDS,
  });
  const sessions = createSessionService({ db, jwt, audit, env });
  const auth = createAuthService({ db, env, hasher, sessions, audit });
  const totp = createTotpService({ db, env, audit });
  const ownerMailer = createOwnerSignupMailer({
    apiKey: env.ONESEND_KEY,
    enabled: env.ONESEND_SIGNUP_EMAILS_ENABLED,
    logger: app.log,
  });
  const bootstrap = createBootstrapService({ db, env, hasher, audit, sessions, ownerMailer });
  const bus = createDeviceEventBus();
  const devices = createDeviceService({ db, env, audit, bus });
  const wsPool = createWsConnectionPool();
  const authenticate = createAuthGuard({ jwt, sessions });

  const sweeper = setInterval(() => {
    void devices.sweepPresence().catch((error) => app.log.warn({ err: error }, 'presence sweep failed'));
  }, 15_000);
  sweeper.unref();
  app.addHook('onClose', async () => {
    clearInterval(sweeper);
  });

  const migrationsDir = resolveMigrationsDir(env);
  const expectedMigrationCount = await readExpectedMigrationCount(migrationsDir);

  registerHealthRoutes(app, { pool, expectedMigrationCount });
  registerBootstrapRoutes(app, { env, bootstrap });
  registerAuthRoutes(app, { env, auth, sessions, totp, authenticate });
  registerDeviceRoutes(app, { env, devices, bus, authenticate, wsPool });

  app.get('/', async (_request, reply) => reply.redirect('/dashboard/', 302));
  await app.register(fastifyStatic, {
    root: path.join(process.cwd(), 'dashboard'),
    prefix: '/dashboard/',
    index: ['index.html'],
  });

  app.addHook('onClose', async () => {
    await pool.end();
  });

  return app;
}
