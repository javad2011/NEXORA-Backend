import type { AccessClaims } from '../security/jwt.js';

declare module 'fastify' {
  interface FastifyRequest {
    auth: AccessClaims | null;
    clientIp: string;
  }

  interface FastifyContextConfig {
    requireAuth?: boolean;
  }
}
