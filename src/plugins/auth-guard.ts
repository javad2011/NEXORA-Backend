import type { FastifyContextConfig, FastifyRequest } from 'fastify';
import type { SessionService } from '../modules/auth/session.service.js';
import type { JwtService } from '../security/jwt.js';
import { unauthorized } from '../shared/errors.js';

export type AuthGuard = (request: FastifyRequest) => Promise<void>;

export interface AuthGuardDeps {
  jwt: JwtService;
  sessions: SessionService;
}

export function createAuthGuard(deps: AuthGuardDeps): AuthGuard {
  return async function authenticate(request) {
    const header = request.headers.authorization;
    if (typeof header !== 'string' || !header.startsWith('Bearer ')) {
      throw unauthorized();
    }
    const claims = await deps.jwt.verifyAccessToken(header.slice('Bearer '.length).trim());
    if (!claims) {
      throw unauthorized('invalid_token', 'Invalid or expired access token');
    }
    const active = await deps.sessions.isSessionActive(claims.ownerId, claims.sessionId);
    if (!active) {
      throw unauthorized('session_revoked', 'Session is no longer active');
    }
    request.auth = claims;
  };
}

export function requireAuth(request: FastifyRequest): { ownerId: string; sessionId: string } {
  if (!request.auth) {
    throw unauthorized();
  }
  return request.auth;
}

export function protectedRoute(guard: AuthGuard, config: FastifyContextConfig = {}) {
  return { preHandler: guard, config: { ...config, requireAuth: true } };
}
