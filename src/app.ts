import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import { existsSync } from 'node:fs';
import path from 'node:path';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import type { Env } from './config/env.js';
import type { DatabaseHandle } from './db/client.js';
import { messenger } from './db/schema.js';
import { readExpectedMigrationCount, resolveMigrationsDir } from './db/schema-check.js';
import { createAuthService } from './modules/auth/auth.service.js';
import { registerAuthRoutes } from './modules/auth/auth.routes.js';
import { createChatService } from './modules/chat/chat.service.js';
import { registerChatRoutes } from './modules/chat/chat.routes.js';
import { createRealtimeHub } from './modules/chat/realtime.js';
import { registerWsRoutes } from './modules/chat/ws.routes.js';
import { registerHealthRoutes } from './modules/health/health.routes.js';
import { createAuthGuard } from './plugins/auth-guard.js';
import { registerErrorHandlers } from './plugins/error-handler.js';
import { createJwtService } from './security/jwt.js';
import { createPasswordHasher } from './security/password.js';
import { AppError } from './shared/errors.js';

export interface AppDependencies {
  env: Env;
  database: DatabaseHandle;
}

export async function buildApp(deps: AppDependencies): Promise<FastifyInstance> {
  const { env, database } = deps;

  if (messenger.schemaName !== env.DATABASE_SCHEMA) {
    throw new Error(
      `Schema mismatch: queries target "${messenger.schemaName}" but DATABASE_SCHEMA is "${env.DATABASE_SCHEMA}"`,
    );
  }

  const app = Fastify({
    logger: {
      level: env.LOG_LEVEL,
      redact: ['req.headers.authorization', 'req.headers.cookie'],
    },
    trustProxy: env.TRUST_PROXY ? (_address: string, hop: number) => hop < 1 : false,
    bodyLimit: env.BODY_LIMIT_BYTES,
    requestIdHeader: 'x-request-id',
  });

  app.decorateRequest('auth', null);
  app.decorateRequest('clientIp', '');
  app.addHook('onRequest', async (request) => {
    request.clientIp = request.ip;
  });
  app.addHook('onSend', async (request, reply, payload) => {
    if (request.url.startsWith('/api/')) reply.header('cache-control', 'no-store');
    return payload;
  });

  await app.register(cookie);
  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        connectSrc: ["'self'", 'ws:', 'wss:'],
        mediaSrc: ["'self'", 'blob:'],
        fontSrc: ["'self'", 'data:'],
      },
    },
  });
  await app.register(cors, {
    origin: env.ALLOWED_ORIGINS.length > 0 ? env.ALLOWED_ORIGINS : false,
    methods: ['GET', 'POST', 'PATCH', 'DELETE'],
    allowedHeaders: ['content-type', 'authorization', 'x-request-id'],
    credentials: true,
  });
  await app.register(rateLimit, {
    global: true,
    max: env.RATE_LIMIT_GLOBAL_MAX,
    timeWindow: env.RATE_LIMIT_WINDOW_SECONDS * 1000,
    keyGenerator: (request) => request.clientIp || request.ip,
    errorResponseBuilder: (_request, context) =>
      new AppError(429, 'rate_limited', `Rate limit exceeded, retry in ${context.after}`),
  });
  await app.register(websocket);

  registerErrorHandlers(app);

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
  const auth = createAuthService({
    db: database.db,
    env,
    hasher,
    jwt,
  });
  const chats = createChatService(database.db);
  const realtime = createRealtimeHub();
  const authenticate = createAuthGuard({ jwt, auth });

  const migrationsDir = resolveMigrationsDir(env);
  const expectedMigrationCount = await readExpectedMigrationCount(migrationsDir);

  registerHealthRoutes(app, {
    pool: database.pool,
    schema: env.DATABASE_SCHEMA,
    expectedMigrationCount,
    expectedTableCount: 5,
  });
  registerAuthRoutes(app, { env, auth, authenticate });
  registerChatRoutes(app, { chats, realtime, authenticate });
  registerWsRoutes(app, { jwt, auth, realtime });

  const webRoot = path.join(process.cwd(), 'web', 'dist');
  if (existsSync(webRoot)) {
    await app.register(fastifyStatic, {
      root: webRoot,
      prefix: '/',
      index: ['index.html'],
    });
    app.setNotFoundHandler((request, reply) => {
      if (request.method === 'GET' && !request.url.startsWith('/api/')) {
        return reply.sendFile('index.html');
      }
      return reply.status(404).send({ error: { code: 'not_found', message: 'Route not found' } });
    });
  } else {
    app.setNotFoundHandler((request, reply) => {
      return reply.status(404).send({ error: { code: 'not_found', message: 'Route not found' } });
    });
  }

  app.addHook('onClose', async () => {
    await database.pool.end();
  });

  return app;
}
