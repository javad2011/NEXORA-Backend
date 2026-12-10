import type { RouteRecord } from '../shared/route-registry.js';

declare module 'fastify' {
  interface FastifyInstance {
    routeRegistry: RouteRecord[];
  }

  interface FastifyRequest {
    auth: { ownerId: string; sessionId: string } | null;
    clientIp: string;
  }

  interface FastifyContextConfig {
    requireAuth?: boolean;
  }
}
