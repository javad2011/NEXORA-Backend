export interface DeviceEvent {
  id: number;
  deviceId: string;
  deviceName: string;
  type: string;
  message: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

type Listener = (event: DeviceEvent) => void;

export interface DeviceEventBus {
  publish(ownerId: string, event: DeviceEvent): void;
  subscribe(ownerId: string, listener: Listener): () => void;
  subscriberCount(ownerId: string): number;
}

// One API instance only (see README): the registry lives in process memory.
export function createDeviceEventBus(): DeviceEventBus {
  const listeners = new Map<string, Set<Listener>>();

  return {
    publish(ownerId, event) {
      for (const listener of listeners.get(ownerId) ?? []) {
        try {
          listener(event);
        } catch {
          // A broken stream must not stop the other listeners.
        }
      }
    },
    subscribe(ownerId, listener) {
      const set = listeners.get(ownerId) ?? new Set<Listener>();
      set.add(listener);
      listeners.set(ownerId, set);
      return () => {
        set.delete(listener);
        if (set.size === 0) {
          listeners.delete(ownerId);
        }
      };
    },
    subscriberCount(ownerId) {
      return listeners.get(ownerId)?.size ?? 0;
    },
  };
}
