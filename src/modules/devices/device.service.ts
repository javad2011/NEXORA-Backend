import { and, desc, eq, gt, isNull, lt } from 'drizzle-orm';
import type { Env } from '../../config/env.js';
import type { Database } from '../../db/client.js';
import { deviceCommands, deviceEvents, devicePairings, devices } from '../../db/schema.js';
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
  networkType: string | null;
  pingMs: number | null;
  reconnectionAttempts: number;
  simInfo: Record<string, unknown>;
  lastSeenAt: string | null;
  pairedAt: string;
  revokedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PublicCommand {
  id: string;
  deviceId: string;
  type: string;
  payload: Record<string, unknown>;
  status: string;
  result: Record<string, unknown> | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
  dispatchedAt: string | null;
  completedAt: string | null;
}

export interface HeartbeatResult extends PublicDevice {
  pendingCommands: PublicCommand[];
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
      networkType: row.networkType,
      pingMs: row.pingMs,
      reconnectionAttempts: row.reconnectionAttempts,
      simInfo: (row.simInfo as Record<string, unknown>) ?? {},
      lastSeenAt: row.lastSeenAt?.toISOString() ?? null,
      pairedAt: row.pairedAt.toISOString(),
      revokedAt: row.revokedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  function toPublicCommand(row: typeof deviceCommands.$inferSelect): PublicCommand {
    return {
      id: row.id,
      deviceId: row.deviceId,
      type: row.type,
      payload: row.payload ?? {},
      status: row.status,
      result: row.result ?? null,
      errorMessage: row.errorMessage,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      dispatchedAt: row.dispatchedAt?.toISOString() ?? null,
      completedAt: row.completedAt?.toISOString() ?? null,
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

  async function heartbeat(ownerId: string, deviceId: string, input: HeartbeatBody): Promise<HeartbeatResult> {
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
    if (input.networkType !== undefined) changes.networkType = input.networkType;
    if (input.pingMs !== undefined) changes.pingMs = input.pingMs;
    if (input.reconnectionAttempts !== undefined) changes.reconnectionAttempts = input.reconnectionAttempts;
    if (input.manufacturer !== undefined) changes.manufacturer = input.manufacturer;
    if (input.model !== undefined) changes.model = input.model;
    if (input.osVersion !== undefined) changes.osVersion = input.osVersion;
    if (input.appVersion !== undefined) changes.appVersion = input.appVersion;
    if (input.simInfo !== undefined) {
      changes.simInfo = input.simInfo as Record<string, unknown>;
    }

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

    if (input.simInfo !== undefined) {
      await recordEvent(ownerId, row, 'sim_info_updated', 'SIM information updated', {
        simInfo: input.simInfo,
      });
    }

    // Dispatch pending commands to the device via the heartbeat response.
    const pendingRows = await db
      .select()
      .from(deviceCommands)
      .where(and(eq(deviceCommands.ownerId, ownerId), eq(deviceCommands.deviceId, row.id), eq(deviceCommands.status, 'pending')))
      .orderBy(deviceCommands.createdAt);
    const pendingCommands: PublicCommand[] = [];
    for (const cmdRow of pendingRows) {
      await db
        .update(deviceCommands)
        .set({ status: 'dispatched', dispatchedAt: now, updatedAt: now })
        .where(eq(deviceCommands.id, cmdRow.id));
      pendingCommands.push(toPublicCommand({ ...cmdRow, status: 'dispatched', dispatchedAt: now, updatedAt: now }));
      await recordEvent(ownerId, row, 'command_dispatched', `Command dispatched: ${cmdRow.type}`, {
        commandId: cmdRow.id,
        type: cmdRow.type,
      });
    }

    const device = toPublicDevice(row);
    return { ...device, pendingCommands };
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

  const ALLOWED_COMMAND_TYPES = new Set([
    'request_service_start',
    'request_service_stop',
    'request_connection_recovery',
    'refresh_status',
    'get_sim_info',
  ]);

  async function queueCommand(
    ownerId: string,
    deviceId: string,
    type: string,
    payload: Record<string, unknown> = {},
    requestedBy: string | null = null,
    meta?: RequestMeta,
  ): Promise<PublicCommand> {
    if (!ALLOWED_COMMAND_TYPES.has(type)) {
      throw badRequest('invalid_command_type', 'Command type is not allowed');
    }
    const device = (
      await db.select().from(devices).where(and(eq(devices.ownerId, ownerId), eq(devices.id, deviceId))).limit(1)
    )[0];
    if (!device) {
      throw notFound('Device not found');
    }
    if (device.status !== 'active') {
      throw conflict('device_revoked', 'Commands cannot be queued for a revoked device');
    }
    const inserted = await db
      .insert(deviceCommands)
      .values({
        ownerId,
        deviceId,
        type,
        payload,
        status: 'pending',
        requestedBy,
      })
      .returning();
    const row = inserted[0] as typeof deviceCommands.$inferSelect;
    await audit.record({
      action: 'device.command_queued',
      ownerId,
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
      metadata: { deviceId, commandId: row.id, type },
    });
    await recordEvent(ownerId, device, 'command_queued', `Command queued: ${type}`, {
      commandId: row.id,
      type,
      payload,
    });
    return toPublicCommand(row);
  }

  async function listCommands(
    ownerId: string,
    filters: { deviceId?: string; status?: string; limit: number },
  ): Promise<PublicCommand[]> {
    const conditions = [eq(deviceCommands.ownerId, ownerId)];
    if (filters.deviceId !== undefined) conditions.push(eq(deviceCommands.deviceId, filters.deviceId));
    if (filters.status !== undefined) conditions.push(eq(deviceCommands.status, filters.status));
    const rows = await db
      .select()
      .from(deviceCommands)
      .where(and(...conditions))
      .orderBy(desc(deviceCommands.createdAt), desc(deviceCommands.id))
      .limit(filters.limit);
    return rows.map((row) => toPublicCommand(row as typeof deviceCommands.$inferSelect));
  }

  async function getCommand(ownerId: string, commandId: string): Promise<PublicCommand> {
    const row = (
      await db.select().from(deviceCommands).where(and(eq(deviceCommands.ownerId, ownerId), eq(deviceCommands.id, commandId))).limit(1)
    )[0] as typeof deviceCommands.$inferSelect | undefined;
    if (!row) {
      throw notFound('Command not found');
    }
    return toPublicCommand(row);
  }

  async function cancelCommand(ownerId: string, commandId: string, meta?: RequestMeta): Promise<PublicCommand> {
    const existing = (
      await db.select().from(deviceCommands).where(and(eq(deviceCommands.ownerId, ownerId), eq(deviceCommands.id, commandId))).limit(1)
    )[0] as typeof deviceCommands.$inferSelect | undefined;
    if (!existing) {
      throw notFound('Command not found');
    }
    if (existing.status === 'completed' || existing.status === 'failed' || existing.status === 'cancelled') {
      throw conflict('command_finished', 'This command has already finished');
    }
    const updated = await db
      .update(deviceCommands)
      .set({ status: 'cancelled', updatedAt: new Date(), completedAt: new Date() })
      .where(and(eq(deviceCommands.ownerId, ownerId), eq(deviceCommands.id, commandId)))
      .returning();
    const row = updated[0] as typeof deviceCommands.$inferSelect;
    const device = (
      await db.select().from(devices).where(eq(devices.id, existing.deviceId)).limit(1)
    )[0];
    if (device) {
      await audit.record({
        action: 'device.command_cancelled',
        ownerId,
        ipAddress: meta?.ipAddress ?? null,
        userAgent: meta?.userAgent ?? null,
        metadata: { deviceId: existing.deviceId, commandId, type: existing.type },
      });
      await recordEvent(ownerId, device, 'command_cancelled', `Command cancelled: ${existing.type}`, {
        commandId,
        type: existing.type,
      });
    }
    return toPublicCommand(row);
  }

  async function reportCommandResult(
    ownerId: string,
    deviceId: string,
    commandId: string,
    input: { status: 'completed' | 'failed'; result?: Record<string, unknown>; errorMessage?: string },
  ): Promise<PublicCommand> {
    const existing = (
      await db
        .select()
        .from(deviceCommands)
        .where(
          and(
            eq(deviceCommands.ownerId, ownerId),
            eq(deviceCommands.deviceId, deviceId),
            eq(deviceCommands.id, commandId),
          ),
        )
        .limit(1)
    )[0] as typeof deviceCommands.$inferSelect | undefined;
    if (!existing) {
      throw notFound('Command not found');
    }
    if (existing.status === 'completed' || existing.status === 'failed' || existing.status === 'cancelled') {
      throw conflict('command_finished', 'This command has already finished');
    }
    const now = new Date();
    const updated = await db
      .update(deviceCommands)
      .set({
        status: input.status,
        result: input.result ?? null,
        errorMessage: input.errorMessage ?? null,
        updatedAt: now,
        completedAt: now,
      })
      .where(eq(deviceCommands.id, commandId))
      .returning();
    const row = updated[0] as typeof deviceCommands.$inferSelect;
    const device = (
      await db.select().from(devices).where(eq(devices.id, deviceId)).limit(1)
    )[0];
    if (device) {
      await audit.record({
        action: input.status === 'completed' ? 'device.command_completed' : 'device.command_failed',
        ownerId,
        metadata: { deviceId, commandId, type: existing.type, status: input.status },
      });
      await recordEvent(
        ownerId,
        device,
        input.status === 'completed' ? 'command_completed' : 'command_failed',
        input.status === 'completed' ? `Command completed: ${existing.type}` : `Command failed: ${existing.type}`,
        { commandId, type: existing.type, result: input.result ?? null, errorMessage: input.errorMessage ?? null },
      );
    }
    return toPublicCommand(row);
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
    queueCommand,
    listCommands,
    getCommand,
    cancelCommand,
    reportCommandResult,
  };
}
