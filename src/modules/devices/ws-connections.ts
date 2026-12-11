import type { WebSocket } from 'ws';

export interface WsConnection {
  deviceId: string;
  ownerId: string;
  role: string;
  socket: WebSocket;
  connectedAt: number;
  lastPongAt: number;
}

export interface WsConnectionPool {
  register(conn: WsConnection): void;
  unregister(deviceId: string): void;
  get(deviceId: string): WsConnection | undefined;
  getByOwner(ownerId: string): WsConnection[];
  send(deviceId: string, message: unknown): boolean;
  broadcast(ownerId: string, message: unknown): number;
  isConnected(deviceId: string): boolean;
  size(): number;
}

export function createWsConnectionPool(): WsConnectionPool {
  const connections = new Map<string, WsConnection>();

  return {
    register(conn: WsConnection) {
      // Close any existing connection for this device.
      const existing = connections.get(conn.deviceId);
      if (existing && existing.socket !== conn.socket) {
        try {
          existing.socket.close(1000, 'replaced');
        } catch {
          // Ignore close errors.
        }
      }
      connections.set(conn.deviceId, conn);
    },
    unregister(deviceId: string) {
      connections.delete(deviceId);
    },
    get(deviceId: string) {
      return connections.get(deviceId);
    },
    getByOwner(ownerId: string) {
      const result: WsConnection[] = [];
      for (const conn of connections.values()) {
        if (conn.ownerId === ownerId) {
          result.push(conn);
        }
      }
      return result;
    },
    send(deviceId: string, message: unknown) {
      const conn = connections.get(deviceId);
      if (!conn || conn.socket.readyState !== 1) {
        return false;
      }
      try {
        conn.socket.send(JSON.stringify(message));
        return true;
      } catch {
        return false;
      }
    },
    broadcast(ownerId: string, message: unknown) {
      let count = 0;
      for (const conn of connections.values()) {
        if (conn.ownerId === ownerId && conn.socket.readyState === 1) {
          try {
            conn.socket.send(JSON.stringify(message));
            count++;
          } catch {
            // Skip failed sends.
          }
        }
      }
      return count;
    },
    isConnected(deviceId: string) {
      const conn = connections.get(deviceId);
      return !!conn && conn.socket.readyState === 1;
    },
    size() {
      return connections.size;
    },
  };
}
