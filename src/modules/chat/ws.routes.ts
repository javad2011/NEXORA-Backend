import type { FastifyInstance } from 'fastify';
import type { AuthService } from '../auth/auth.service.js';
import type { JwtService } from '../../security/jwt.js';
import type { RealtimeHub } from './realtime.js';

export interface WsRoutesDeps {
  jwt: JwtService;
  auth: AuthService;
  realtime: RealtimeHub;
}

interface AuthMessage {
  type?: unknown;
  token?: unknown;
}

export function registerWsRoutes(app: FastifyInstance, deps: WsRoutesDeps): void {
  app.get('/api/v1/ws', { websocket: true }, (socket, request) => {
    let userId: string | null = null;
    const timeout = setTimeout(() => {
      if (!userId) socket.close(4401, 'Authentication timeout');
    }, 10_000);
    timeout.unref();

    socket.on('message', (raw) => {
      void (async () => {
        let message: AuthMessage;
        try {
          message = JSON.parse(raw.toString()) as AuthMessage;
        } catch {
          socket.send(JSON.stringify({ type: 'error', code: 'invalid_json', message: 'Invalid message' }));
          return;
        }

        if (!userId) {
          if (message.type !== 'auth' || typeof message.token !== 'string') {
            socket.close(4401, 'Authentication required');
            return;
          }
          const claims = await deps.jwt.verify(message.token);
          if (!claims || !(await deps.auth.sessionActive(claims.userId, claims.sessionId))) {
            socket.close(4401, 'Invalid or expired token');
            return;
          }
          userId = claims.userId;
          clearTimeout(timeout);
          deps.realtime.add(userId, socket);
          socket.send(JSON.stringify({ type: 'auth_ok', userId }));
          return;
        }

        if (message.type === 'ping') {
          socket.send(JSON.stringify({ type: 'pong', at: Date.now() }));
        }
      })().catch((error: unknown) => {
        request.log.warn({ err: error }, 'websocket message failed');
      });
    });

    socket.on('close', () => {
      clearTimeout(timeout);
      if (userId) deps.realtime.remove(userId, socket);
    });
  });
}
