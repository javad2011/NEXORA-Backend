import type { WebSocket } from 'ws';

export interface RealtimeHub {
  add(userId: string, socket: WebSocket): void;
  remove(userId: string, socket: WebSocket): void;
  sendToUser(userId: string, payload: unknown): void;
  sendToUsers(userIds: string[], payload: unknown): void;
}

export function createRealtimeHub(): RealtimeHub {
  const sockets = new Map<string, Set<WebSocket>>();

  function send(socket: WebSocket, payload: unknown): void {
    if (socket.readyState !== 1) return;
    try {
      socket.send(JSON.stringify(payload));
    } catch {
      // A dropped socket must not break the request path.
    }
  }

  return {
    add(userId, socket) {
      const set = sockets.get(userId) ?? new Set<WebSocket>();
      set.add(socket);
      sockets.set(userId, set);
    },
    remove(userId, socket) {
      const set = sockets.get(userId);
      if (!set) return;
      set.delete(socket);
      if (set.size === 0) sockets.delete(userId);
    },
    sendToUser(userId, payload) {
      const set = sockets.get(userId);
      if (!set) return;
      for (const socket of set) send(socket, payload);
    },
    sendToUsers(userIds, payload) {
      for (const userId of userIds) {
        const set = sockets.get(userId);
        if (!set) continue;
        for (const socket of set) send(socket, payload);
      }
    },
  };
}
