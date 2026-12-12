import type { FastifyRequest } from 'fastify';
import type { AuthService } from '../modules/auth/auth.service.js';
import type { JwtService } from '../security/jwt.js';
import { unauthorized } from '../shared/errors.js';

export type AuthGuard = (request: FastifyRequest) => Promise<void>;

export interface AuthGuardDeps {
  jwt: JwtService;
  auth: AuthService;
}

export function createAuthGuard(deps: AuthGuardDeps): AuthGuard {
  return async function authenticate(request) {
    const header = request.headers.authorization;
    if (typeof header !== 'string' || !header.startsWith('Bearer ')) {
      throw unauthorized();
    }
    const claims = await deps.jwt.verify(header.slice('Bearer '.length).trim());
    if (!claims) throw unauthorized('invalid_token', 'Invalid or expired access token');
    const active = await deps.auth.sessionActive(claims.userId, claims.sessionId);
    if (!active) throw unauthorized('session_revoked', 'Session is no longer active');
    request.auth = claims;
  };
}

export function requireAuth(request: FastifyRequest): { userId: string; sessionId: string } {
  if (!request.auth) throw unauthorized();
  return request.auth;
}
