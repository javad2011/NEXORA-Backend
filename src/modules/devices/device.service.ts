import { and, desc, eq, gt, isNull, lt } from 'drizzle-orm';
import type { Env } from '../../config/env.js';
import type { Database } from '../../db/client.js';
import { deviceEvents, devicePairings, devices } from '../../db/schema.js';
import { generatePairingCode, hashPairingCode } from '../../security/pairing.js';
import { randomToken, sha256Hex } from '../../security/tokens.js';
import { badRequest, conflict, notFound, unauthorized } from '../../shared/errors.js';
import type { RequestMeta } from '../../shared/request-meta.js';
import type { AuditService } from '../audit/audit.service.js';
import type { HeartbeatBody, PairDeviceBody } from './device.schemas.js';
import type { DeviceEvent, DeviceEventBus } from './event-bus.js';

type DeviceRow = typeof devices.$inferSelect;
type DeviceEventRow = typeof deviceEvents.$inferSelect;

export const PAIRING_TTL_SECONDS = 600;

export interface DeviceServiceDeps {
  db: Database;
  env: Pick<Env, 'DEVICE_PRESENCE_TTL_SECONDS'>;
  audit: AuditService;
  bus: DeviceEventBus;
}

export type DeviceService = ReturnType<typeof createDeviceService>;

export interface PublicDevice {
  id: string;
  deviceUid: string;
  name: string;
  platform: string;
  status: string;
  online: boolean;
  manufacturer: string | null;
  model: string | null;
  osVersion: string | null;
  appVersion: string | null;
  batteryLevel: number | null;
  charging: boolean | null;
  networkAvailable: boolean | null;
  pingMs: number | null;
  lastSeenAt: string | null;
  pairedAt: string;
  revokedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Overview {
  totals: { devices: number; active: number; online: number; offline: number; revoked: number };
  averagePingMs: number | null;
  recentEvents: DeviceEvent[];
}

export function computePresence(lastSeenAt: Date | null, ttlSeconds: number, nowMs: number = Date.now()): boolean {
  return lastSeenAt !== null && nowMs - lastSeenAt.getTime() <= ttlSeconds * 1000;
}

export function createDeviceService(deps: DeviceServiceDeps) {
  const { db, env, audit, bus } = deps;

  function toPublicDevice(row: DeviceRow): PublicDevice {
    return {
      id: row.id,
      deviceUid: row.deviceUid,
      name: row.name,
      platform: row.platform,
      status: row.status,
      online: row.status === 'active' && computePresence(row.lastSeenAt, env.DEVICE_PRESENCE_TTL_SECONDS),
      manufacturer: row.manufacturer,
      model: row.model,
      osVersion: row.osVersion,
      appVersion: row.appVersion,
      batteryLevel: row.batteryLevel,
      charging: row.charging,
      networkAvailable: row.networkAvailable,
      pingMs: row.pingMs,
      lastSeenAt: row.lastSeenAt?.toISOString() ?? null,
      pairedAt: row.pairedAt.toISOString(),
      revokedAt: row.revokedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  function toPublicEvent(row: {
    id: number;
    deviceId: string;
    deviceName: string;
    type: string;
    message: string;
    metadata: Record<string, unknown>;
    createdAt: Date;
  }): DeviceEvent {
    return {
      id: row.id,
      deviceId: row.deviceId,
      deviceName: row.deviceName,
      type: row.type,
      message: row.message,
      metadata: row.metadata,
      createdAt: row.createdAt.toISOString(),
    };
  }

  async function recordEvent(
    ownerId: string,
    device: Pick<DeviceRow, 'id' | 'name'>,
    type: string,
    message: string,
    metadata: Record<string, unknown> = {},
  ): Promise<DeviceEvent> {
    const inserted = await db
      .insert(deviceEvents)
      .values({ ownerId, deviceId: device.id, type, message, metadata })
      .returning();
    const row = inserted[0] as DeviceEventRow;
    const event: DeviceEvent = {
      id: row.id,
      deviceId: row.deviceId,
      deviceName: device.name,
      type: row.type,
      message: row.message,
      metadata: row.metadata,
      createdAt: row.createdAt.toISOString(),
    };
    bus.publish(ownerId, event);
    return event;
  }

  async function createPairing(ownerId: string, meta: RequestMeta) {
    const now = new Date();
    await db
      .delete(devicePairings)
      .where(and(eq(devicePairings.ownerId, ownerId), lt(devicePairings.expiresAt, now)));

    const code = generatePairingCode();
    const expiresAt = new Date(now.getTime() + PAIRING_TTL_SECONDS * 1000);
    await db.insert(devicePairings).values({
      ownerId,
      codeHash: hashPairingCode(code),
      expiresAt,
    });
    await audit.record({
      action: 'device.pairing_created',
      ownerId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });
    return { code, expiresAt: expiresAt.toISOString(), expiresInSeconds: PAIRING_TTL_SECONDS };
  }

  async function pairDevice(input: PairDeviceBody, meta: RequestMeta) {
    const codeHash = hashPairingCode(input.pairingCode);
    const now = new Date();

    const result = await db.transaction(async (tx) => {
      const claimed = await tx
        .update(devicePairings)
        .set({ consumedAt: now })
        .where(
          and(
            eq(devicePairings.codeHash, codeHash),
            isNull(devicePairings.consumedAt),
            gt(devicePairings.expiresAt, now),
          ),
        )
        .returning();
      const pairing = claimed[0];
      if (!pairing) {
        throw badRequest('invalid_pairing_code', 'Pairing code is invalid or expired');
      }

      const token = randomToken(32);
      const credentialHash = sha256Hex(token);

      const existing = (
        await tx
          .select()
          .from(devices)
          .where(and(eq(devices.ownerId, pairing.ownerId), eq(devices.deviceUid, input.deviceUid)))
          .limit(1)
      )[0];

      const hardware = {
        manufacturer: input.manufacturer ?? null,
        model: input.model ?? null,
        osVersion: input.osVersion ?? null,
        appVersion: input.appVersion ?? null,
      };

      let device: DeviceRow;
      if (existing) {
        if (existing.status === 'active') {
          throw conflict('device_already_paired', 'This device is already paired');
        }
        const updated = await tx
          .update(devices)
          .set({
            name: input.name,
            platform: input.platform,
            status: 'active',
            credentialHash,
            presence: 'online',
            lastSeenAt: now,
            revokedAt: null,
            pairedAt: now,
            updatedAt: now,
            ...hardware,
          })
          .where(eq(devices.id, existing.id))
          .returning();
        device = updated[0] as DeviceRow;
      } else {
        const inserted = await tx
          .insert(devices)
          .values({
            ownerId: pairing.ownerId,
            deviceUid: input.deviceUid,
            name: input.name,
            platform: input.platform,
            credentialHash,
            presence: 'online',
            lastSeenAt: now,
            ...hardware,
          })
          .returning();
        device = inserted[0] as DeviceRow;
      }

      return { device, token, ownerId: pairing.ownerId };
    });

    await audit.record({
      action: 'device.paired',
      ownerId: result.ownerId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { deviceId: result.device.id },
    });
    await recordEvent(result.ownerId, result.device, 'registered', 'Device registered', {
      deviceUid: result.device.deviceUid,
      platform: result.device.platform,
    });

    return { device: toPublicDevice(result.device), deviceToken: result.token };
  }

  async function listDevices(ownerId: string): Promise<PublicDevice[]> {
    const rows = await db.select().from(devices).where(eq(devices.ownerId, ownerId)).orderBy(desc(devices.createdAt));
    return rows.map(toPublicDevice);
  }

  async function getDevice(ownerId: string, deviceId: string): Promise<PublicDevice> {
    const row = (await db.select().from(devices).where(and(eq(devices.ownerId, ownerId), eq(devices.id, deviceId))).limit(1))[0];
    if (!row) {
      throw notFound('Device not found');
    }
    return toPublicDevice(row);
  }

  async function renameDevice(ownerId: string, deviceId: string, name: string, meta: RequestMeta): Promise<PublicDevice> {
    const updated = await db
      .update(devices)
      .set({ name, updatedAt: new Date() })
      .where(and(eq(devices.ownerId, ownerId), eq(devices.id, deviceId), eq(devices.status, 'active')))
      .returning();
    const row = updated[0];
    if (!row) {
      const existing = (
        await db.select().from(devices).where(and(eq(devices.ownerId, ownerId), eq(devices.id, deviceId))).limit(1)
      )[0];
      if (!existing) {
        throw notFound('Device not found');
      }
      throw conflict('device_revoked', 'A revoked device cannot be renamed');
    }
    await audit.record({
      action: 'device.renamed',
      ownerId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { deviceId },
    });
    await recordEvent(ownerId, row, 'renamed', `Renamed to ${row.name}`);
    return toPublicDevice(row);
  }

  async function revokeDevice(ownerId: string, deviceId: string, meta: RequestMeta): Promise<PublicDevice> {
    const updated = await db
      .update(devices)
      .set({ status: 'revoked', revokedAt: new Date(), credentialHash: null, presence: 'offline', updatedAt: new Date() })
      .where(and(eq(devices.ownerId, ownerId), eq(devices.id, deviceId), eq(devices.status, 'active')))
      .returning();
    const row = updated[0];
    if (!row) {
      const existing = (
        await db.select().from(devices).where(and(eq(devices.ownerId, ownerId), eq(devices.id, deviceId))).limit(1)
      )[0];
      if (!existing) {
        throw notFound('Device not found');
      }
      throw conflict('device_revoked', 'Device is already revoked');
    }
    await audit.record({
      action: 'device.revoked',
      ownerId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { deviceId },
    });
    await recordEvent(ownerId, row, 'revoked', 'Device access revoked');
    return toPublicDevice(row);
  }

  async function authenticateDevice(token: string): Promise<{ id: string; ownerId: string; deviceUid: string } | null> {
    if (token.length < 20 || token.length > 200) {
      return null;
    }
    const row = (
      await db
        .select({ id: devices.id, ownerId: devices.ownerId, deviceUid: devices.deviceUid })
        .from(devices)
        .where(and(eq(devices.credentialHash, sha256Hex(token)), eq(devices.status, 'active')))
        .limit(1)
    )[0];
    return row ?? null;
  }

  async function heartbeat(ownerId: string, deviceId: string, input: HeartbeatBody): Promise<PublicDevice> {
    const before = (
      await db.select().from(devices).where(and(eq(devices.ownerId, ownerId), eq(devices.id, deviceId), eq(devices.status, 'active'))).limit(1)
    )[0];
    if (!before) {
      throw unauthorized('invalid_device_token', 'Invalid or revoked device token');
    }

    const now = new Date();
    const changes: Partial<typeof devices.$inferInsert> = {
      lastSeenAt: now,
      presence: 'online',
      updatedAt: now,
    };
    if (input.batteryLevel !== undefined) changes.batteryLevel = input.batteryLevel;
    if (input.charging !== undefined) changes.charging = input.charging;
    if (input.networkAvailable !== undefined) changes.networkAvailable = input.networkAvailable;
    if (input.pingMs !== undefined) changes.pingMs = input.pingMs;
    if (input.manufacturer !== undefined) changes.manufacturer = input.manufacturer;
    if (input.model !== undefined) changes.model = input.model;
    if (input.osVersion !== undefined) changes.osVersion = input.osVersion;
    if (input.appVersion !== undefined) changes.appVersion = input.appVersion;

    const updated = await db.update(devices).set(changes).where(eq(devices.id, before.id)).returning();
    const row = updated[0] as DeviceRow;

    const gapMs = before.lastSeenAt === null ? null : now.getTime() - before.lastSeenAt.getTime();
    const missedWindow = gapMs !== null && gapMs > env.DEVICE_PRESENCE_TTL_SECONDS * 1000;
    if (before.presence !== 'online' || missedWindow) {
      const restored = before.lastSeenAt !== null;
      await recordEvent(
        ownerId,
        row,
        restored ? 'reconnected' : 'connected',
        restored ? 'Connection restored' : 'Device connected',
      );
    }

    const lowBattery = input.batteryLevel !== undefined && input.batteryLevel <= 15 && input.charging === false;
    const wasLow = before.batteryLevel !== null && before.batteryLevel <= 15 && before.charging === false;
    if (lowBattery && !wasLow) {
      await recordEvent(ownerId, row, 'battery_low', `Battery low (${row.batteryLevel}%)`, {
        batteryLevel: row.batteryLevel,
      });
    }

    return toPublicDevice(row);
  }

  async function listActivity(
    ownerId: string,
    query: { limit: number; type?: string; deviceId?: string },
  ): Promise<DeviceEvent[]> {
    const conditions = [eq(deviceEvents.ownerId, ownerId)];
    if (query.type !== undefined) conditions.push(eq(deviceEvents.type, query.type));
    if (query.deviceId !== undefined) conditions.push(eq(deviceEvents.deviceId, query.deviceId));

    const rows = await db
      .select({
        id: deviceEvents.id,
        deviceId: deviceEvents.deviceId,
        deviceName: devices.name,
        type: deviceEvents.type,
        message: deviceEvents.message,
        metadata: deviceEvents.metadata,
        createdAt: deviceEvents.createdAt,
      })
      .from(deviceEvents)
      .innerJoin(devices, eq(devices.id, deviceEvents.deviceId))
      .where(and(...conditions))
      .orderBy(desc(deviceEvents.createdAt), desc(deviceEvents.id))
      .limit(query.limit);

    return rows.map((row) => toPublicEvent(row));
  }

  async function deviceActivity(ownerId: string, deviceId: string, limit: number): Promise<DeviceEvent[]> {
    await getDevice(ownerId, deviceId);
    return listActivity(ownerId, { deviceId, limit });
  }

  async function overview(ownerId: string): Promise<Overview> {
    const rows = await db.select().from(devices).where(eq(devices.ownerId, ownerId));
    const active = rows.filter((row) => row.status === 'active');
    const online = active.filter((row) => computePresence(row.lastSeenAt, env.DEVICE_PRESENCE_TTL_SECONDS));
    const pings = online
      .map((row) => row.pingMs)
      .filter((value): value is number => typeof value === 'number');
    const averagePingMs = pings.length > 0 ? Math.round(pings.reduce((sum, value) => sum + value, 0) / pings.length) : null;

    return {
      totals: {
        devices: rows.length,
        active: active.length,
        online: online.length,
        offline: active.length - online.length,
        revoked: rows.filter((row) => row.status === 'revoked').length,
      },
      averagePingMs,
      recentEvents: await listActivity(ownerId, { limit: 10 }),
    };
  }

  // Heartbeats are the only write path for presence. A device that stops sending
  // heartbeats is marked offline here and the change becomes a log entry and a
  // live-monitor event for the owner.
  async function sweepPresence(): Promise<number> {
    const cutoff = new Date(Date.now() - env.DEVICE_PRESENCE_TTL_SECONDS * 1000);
    const rows = await db
      .update(devices)
      .set({ presence: 'offline', updatedAt: new Date() })
      .where(
        and(
          eq(devices.status, 'active'),
          eq(devices.presence, 'online'),
          lt(devices.lastSeenAt, cutoff),
        ),
      )
      .returning();
    for (const row of rows) {
      await recordEvent(row.ownerId, row, 'disconnected', 'Connection lost');
    }
    return rows.length;
  }

  return {
    createPairing,
    pairDevice,
    listDevices,
    getDevice,
    renameDevice,
    revokeDevice,
    authenticateDevice,
    heartbeat,
    listActivity,
    deviceActivity,
    overview,
    sweepPresence,
  };
}
