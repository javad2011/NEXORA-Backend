import { and, desc, eq, gt, isNull, lt } from 'drizzle-orm';
import type { Env } from '../../config/env.js';
import type { Database } from '../../db/client.js';
import { deviceCommands, deviceEvents, devicePairings, devices, smsMessages, terminalRuns } from '../../db/schema.js';
import { generatePairingCode, hashPairingCode } from '../../security/pairing.js';
import { decryptString, encryptString } from '../../security/crypto.js';
import { randomToken, sha256Hex } from '../../security/tokens.js';
import { badRequest, conflict, forbidden, notFound, unauthorized } from '../../shared/errors.js';
import type { RequestMeta } from '../../shared/request-meta.js';
import type { AuditService } from '../audit/audit.service.js';
import type { HeartbeatBody, PairDeviceBody, SmsIngestBody, TerminalResultBody } from './device.schemas.js';
import { parseCommandPayload } from './commands.js';
import type { DeviceEvent, DeviceEventBus } from './event-bus.js';

type DeviceRow = typeof devices.$inferSelect;
type DeviceEventRow = typeof deviceEvents.$inferSelect;

export const PAIRING_TTL_SECONDS = 600;

export interface DeviceServiceDeps {
  db: Database;
  env: Pick<Env, 'DEVICE_PRESENCE_TTL_SECONDS' | 'ENCRYPTION_KEY'>;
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
  flashlightOn: boolean | null;
  bluetoothEnabled: boolean | null;
  wifiEnabled: boolean | null;
  mobileDataEnabled: boolean | null;
  hotspotEnabled: boolean | null;
  internetAvailable: boolean | null;
  wifiSignalDbm: number | null;
  cellularSignalDbm: number | null;
  serviceRunning: boolean | null;
  termuxInstalled: boolean | null;
  termuxApiInstalled: boolean | null;
  termuxBridgeReady: boolean | null;
  termuxVersion: string | null;
  termuxStatus: Record<string, unknown>;
  permissions: Record<string, unknown>;
  installedApps: unknown[];
  appsReportedAt: string | null;
  smsEnabled: boolean;
  smsPermission: boolean;
  smsLastSyncedAt: string | null;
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

export interface PublicTerminalRun {
  id: string;
  deviceId: string;
  commandId: string | null;
  command: string;
  status: string;
  exitCode: number | null;
  stdout: string | null;
  stderr: string | null;
  errorMessage: string | null;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
}

export interface PublicSmsMessage {
  id: string;
  sender: string;
  body: string;
  direction: string;
  receivedAt: string;
  syncedAt: string;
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
      flashlightOn: row.flashlightOn,
      bluetoothEnabled: row.bluetoothEnabled,
      wifiEnabled: row.wifiEnabled,
      mobileDataEnabled: row.mobileDataEnabled,
      hotspotEnabled: row.hotspotEnabled,
      internetAvailable: row.internetAvailable,
      wifiSignalDbm: row.wifiSignalDbm,
      cellularSignalDbm: row.cellularSignalDbm,
      serviceRunning: row.serviceRunning,
      termuxInstalled: row.termuxInstalled,
      termuxApiInstalled: row.termuxApiInstalled,
      termuxBridgeReady: row.termuxBridgeReady,
      termuxVersion: row.termuxVersion,
      termuxStatus: (row.termuxStatus as Record<string, unknown>) ?? {},
      permissions: (row.permissions as Record<string, unknown>) ?? {},
      installedApps: (row.installedApps as unknown[]) ?? [],
      appsReportedAt: row.appsReportedAt?.toISOString() ?? null,
      smsEnabled: row.smsEnabled,
      smsPermission: row.smsPermission,
      smsLastSyncedAt: row.smsLastSyncedAt?.toISOString() ?? null,
      lastSeenAt: row.lastSeenAt?.toISOString() ?? null,
      pairedAt: row.pairedAt.toISOString(),
      revokedAt: row.revokedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  function toPublicTerminalRun(row: typeof terminalRuns.$inferSelect): PublicTerminalRun {
    return {
      id: row.id,
      deviceId: row.deviceId,
      commandId: row.commandId,
      command: row.command,
      status: row.status,
      exitCode: row.exitCode,
      stdout: row.stdout,
      stderr: row.stderr,
      errorMessage: row.errorMessage,
      createdAt: row.createdAt.toISOString(),
      startedAt: row.startedAt?.toISOString() ?? null,
      completedAt: row.completedAt?.toISOString() ?? null,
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

  async function authenticateDevice(token: string): Promise<{ id: string; ownerId: string; deviceUid: string; smsEnabled: boolean } | null> {
    if (token.length < 20 || token.length > 200) {
      return null;
    }
    const row = (
      await db
        .select({ id: devices.id, ownerId: devices.ownerId, deviceUid: devices.deviceUid, smsEnabled: devices.smsEnabled })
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
    if (input.flashlightOn !== undefined) changes.flashlightOn = input.flashlightOn;
    if (input.bluetoothEnabled !== undefined) changes.bluetoothEnabled = input.bluetoothEnabled;
    if (input.wifiEnabled !== undefined) changes.wifiEnabled = input.wifiEnabled;
    if (input.mobileDataEnabled !== undefined) changes.mobileDataEnabled = input.mobileDataEnabled;
    if (input.hotspotEnabled !== undefined) changes.hotspotEnabled = input.hotspotEnabled;
    if (input.internetAvailable !== undefined) changes.internetAvailable = input.internetAvailable;
    if (input.wifiSignalDbm !== undefined) changes.wifiSignalDbm = input.wifiSignalDbm;
    if (input.cellularSignalDbm !== undefined) changes.cellularSignalDbm = input.cellularSignalDbm;
    if (input.serviceRunning !== undefined) changes.serviceRunning = input.serviceRunning;
    if (input.permissions !== undefined) changes.permissions = input.permissions;
    if (input.smsPermission !== undefined) changes.smsPermission = input.smsPermission;
    if (input.installedApps !== undefined) {
      changes.installedApps = input.installedApps;
      changes.appsReportedAt = now;
    }
    if (input.termux !== undefined) {
      if (input.termux.installed !== undefined) changes.termuxInstalled = input.termux.installed;
      if (input.termux.apiInstalled !== undefined) changes.termuxApiInstalled = input.termux.apiInstalled;
      if (input.termux.bridgeReady !== undefined) changes.termuxBridgeReady = input.termux.bridgeReady;
      if (input.termux.version !== undefined) changes.termuxVersion = input.termux.version;
      changes.termuxStatus = input.termux as Record<string, unknown>;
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

    if (input.termux !== undefined && input.termux.bridgeReady !== undefined && input.termux.bridgeReady !== before.termuxBridgeReady) {
      await recordEvent(
        ownerId,
        row,
        'termux_status',
        input.termux.bridgeReady ? 'Termux bridge ready' : 'Termux bridge not ready',
        { termux: input.termux },
      );
    }

    if (input.smsPermission !== undefined && input.smsPermission !== before.smsPermission) {
      await recordEvent(
        ownerId,
        row,
        'device_state_updated',
        input.smsPermission ? 'SMS permission granted on the device' : 'SMS permission revoked on the device',
        { smsPermission: input.smsPermission },
      );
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

  async function queueCommand(
    ownerId: string,
    deviceId: string,
    type: string,
    payload: Record<string, unknown> = {},
    requestedBy: string | null = null,
    meta?: RequestMeta,
  ): Promise<PublicCommand> {
    const normalizedPayload = parseCommandPayload(type, payload);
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
        payload: normalizedPayload,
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
      payload: normalizedPayload,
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
    input: { status: 'running' | 'completed' | 'failed'; result?: Record<string, unknown>; errorMessage?: string },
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
    const isFinal = input.status !== 'running';
    const updated = await db
      .update(deviceCommands)
      .set({
        status: input.status,
        result: input.result ?? existing.result ?? null,
        errorMessage: input.errorMessage ?? null,
        updatedAt: now,
        completedAt: isFinal ? now : null,
      })
      .where(eq(deviceCommands.id, commandId))
      .returning();
    const row = updated[0] as typeof deviceCommands.$inferSelect;
    const device = (
      await db.select().from(devices).where(eq(devices.id, deviceId)).limit(1)
    )[0];
    if (device && input.status === 'running') {
      await recordEvent(ownerId, device, 'command_running', `Command running: ${existing.type}`, {
        commandId,
        type: existing.type,
      });
      return toPublicCommand(row);
    }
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

  // ---- Terminal (real Termux execution) -------------------------------------

  async function requireActiveDevice(ownerId: string, deviceId: string): Promise<DeviceRow> {
    const device = (
      await db.select().from(devices).where(and(eq(devices.ownerId, ownerId), eq(devices.id, deviceId))).limit(1)
    )[0];
    if (!device) {
      throw notFound('Device not found');
    }
    if (device.status !== 'active') {
      throw conflict('device_revoked', 'This device is revoked');
    }
    return device;
  }

  async function queueTerminalCommand(
    ownerId: string,
    deviceId: string,
    rawCommand: string,
    meta?: RequestMeta,
  ): Promise<PublicTerminalRun> {
    await requireActiveDevice(ownerId, deviceId);
    const command = rawCommand.trim();
    if (command.length === 0) {
      throw badRequest('invalid_command_payload', 'The terminal command is empty');
    }
    if (command.length > 2000) {
      throw badRequest('invalid_command_payload', 'The terminal command is longer than 2000 characters');
    }
    const insertedRun = await db
      .insert(terminalRuns)
      .values({ ownerId, deviceId, command, status: 'pending' })
      .returning();
    const run = insertedRun[0] as typeof terminalRuns.$inferSelect;
    const queued = await queueCommand(
      ownerId,
      deviceId,
      'exec_termux',
      { command, runId: run.id },
      ownerId,
      meta,
    );
    const updated = await db
      .update(terminalRuns)
      .set({ commandId: queued.id, status: 'dispatched' })
      .where(eq(terminalRuns.id, run.id))
      .returning();
    await audit.record({
      action: 'device.terminal_command_queued',
      ownerId,
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
      metadata: { deviceId, runId: run.id, commandId: queued.id },
    });
    return toPublicTerminalRun(updated[0] as typeof terminalRuns.$inferSelect);
  }

  async function listTerminalRuns(ownerId: string, deviceId: string, limit: number): Promise<PublicTerminalRun[]> {
    await getDevice(ownerId, deviceId);
    const rows = await db
      .select()
      .from(terminalRuns)
      .where(and(eq(terminalRuns.ownerId, ownerId), eq(terminalRuns.deviceId, deviceId)))
      .orderBy(desc(terminalRuns.createdAt))
      .limit(limit);
    return rows.map((row) => toPublicTerminalRun(row as typeof terminalRuns.$inferSelect));
  }

  async function getTerminalRun(ownerId: string, runId: string): Promise<PublicTerminalRun> {
    const row = (
      await db
        .select()
        .from(terminalRuns)
        .where(and(eq(terminalRuns.ownerId, ownerId), eq(terminalRuns.id, runId)))
        .limit(1)
    )[0] as typeof terminalRuns.$inferSelect | undefined;
    if (!row) {
      throw notFound('Terminal run not found');
    }
    return toPublicTerminalRun(row);
  }

  // Called by the paired device when Termux returns the execution result.
  async function reportTerminalResult(
    ownerId: string,
    deviceId: string,
    input: TerminalResultBody,
  ): Promise<PublicTerminalRun> {
    const existing = (
      await db
        .select()
        .from(terminalRuns)
        .where(and(eq(terminalRuns.ownerId, ownerId), eq(terminalRuns.deviceId, deviceId), eq(terminalRuns.id, input.runId)))
        .limit(1)
    )[0] as typeof terminalRuns.$inferSelect | undefined;
    if (!existing) {
      throw notFound('Terminal run not found');
    }
    const now = new Date();
    const isFinal = input.status !== 'running';
    const updated = await db
      .update(terminalRuns)
      .set({
        status: input.status,
        exitCode: input.exitCode ?? existing.exitCode,
        stdout: input.stdout ?? existing.stdout,
        stderr: input.stderr ?? existing.stderr,
        errorMessage: input.errorMessage ?? existing.errorMessage,
        startedAt: existing.startedAt ?? (input.status === 'running' ? now : existing.startedAt),
        completedAt: isFinal ? now : null,
      })
      .where(eq(terminalRuns.id, existing.id))
      .returning();
    const row = updated[0] as typeof terminalRuns.$inferSelect;

    if (existing.commandId) {
      await db
        .update(deviceCommands)
        .set({
          status: input.status,
          result: {
            exitCode: input.exitCode ?? null,
            stdout: input.stdout ?? null,
            stderr: input.stderr ?? null,
            runId: existing.id,
          },
          errorMessage: input.errorMessage ?? null,
          updatedAt: now,
          completedAt: isFinal ? now : null,
        })
        .where(eq(deviceCommands.id, existing.commandId));
    }

    const device = (await db.select().from(devices).where(eq(devices.id, deviceId)).limit(1))[0];
    if (device && isFinal) {
      await recordEvent(
        ownerId,
        device,
        input.status === 'completed' ? 'command_completed' : 'command_failed',
        input.status === 'completed' ? 'Termux command completed' : 'Termux command failed',
        { runId: row.id, exitCode: input.exitCode ?? null, errorMessage: input.errorMessage ?? null },
      );
    }
    return toPublicTerminalRun(row);
  }

  // ---- SMS (owner-consented, encrypted at rest) -----------------------------

  const smsContext = (deviceId: string): string => `sms:${deviceId}`;

  async function ingestSms(
    ownerId: string,
    deviceId: string,
    smsEnabled: boolean,
    input: SmsIngestBody,
  ): Promise<{ stored: number; received: number }> {
    if (!smsEnabled) {
      throw forbidden('sms_sync_disabled', 'SMS sync is disabled for this device');
    }
    const device = (await db.select().from(devices).where(eq(devices.id, deviceId)).limit(1))[0];
    if (!device) {
      throw notFound('Device not found');
    }
    let stored = 0;
    for (const message of input.messages) {
      const receivedAt = new Date(message.receivedAt);
      if (Number.isNaN(receivedAt.getTime())) {
        continue;
      }
      const context = smsContext(deviceId);
      const inserted = await db
        .insert(smsMessages)
        .values({
          ownerId,
          deviceId,
          deviceMessageId: message.id,
          senderEnc: encryptString(message.sender, env.ENCRYPTION_KEY, context),
          bodyEnc: encryptString(message.body, env.ENCRYPTION_KEY, context),
          direction: message.direction,
          receivedAt,
        })
        .onConflictDoNothing()
        .returning();
      if (inserted.length > 0) {
        stored += 1;
      }
    }
    await db
      .update(devices)
      .set({ smsLastSyncedAt: new Date(), smsPermission: true, updatedAt: new Date() })
      .where(eq(devices.id, deviceId));
    if (stored > 0) {
      await recordEvent(ownerId, device, 'sms_synced', `SMS synced: ${stored} new message(s)`, { stored });
    }
    return { stored, received: input.messages.length };
  }

  async function listSms(ownerId: string, deviceId: string, limit: number): Promise<PublicSmsMessage[]> {
    await getDevice(ownerId, deviceId);
    const rows = await db
      .select()
      .from(smsMessages)
      .where(and(eq(smsMessages.ownerId, ownerId), eq(smsMessages.deviceId, deviceId)))
      .orderBy(desc(smsMessages.receivedAt))
      .limit(limit);
    const context = smsContext(deviceId);
    return rows.map((row) => {
      let sender = '';
      let body = '';
      try {
        sender = decryptString(row.senderEnc, env.ENCRYPTION_KEY, context);
        body = decryptString(row.bodyEnc, env.ENCRYPTION_KEY, context);
      } catch {
        body = '[unreadable: encryption key changed]';
      }
      return {
        id: row.id,
        sender,
        body,
        direction: row.direction,
        receivedAt: row.receivedAt.toISOString(),
        syncedAt: row.createdAt.toISOString(),
      };
    });
  }

  async function setSmsSync(
    ownerId: string,
    deviceId: string,
    enabled: boolean,
    meta?: RequestMeta,
  ): Promise<{ device: PublicDevice; command: PublicCommand }> {
    const device = await requireActiveDevice(ownerId, deviceId);
    const updated = await db
      .update(devices)
      .set({ smsEnabled: enabled, updatedAt: new Date() })
      .where(eq(devices.id, device.id))
      .returning();
    const row = updated[0] as DeviceRow;
    const command = await queueCommand(ownerId, deviceId, 'set_sms_sync', { enabled }, ownerId, meta);
    await audit.record({
      action: 'device.sms_sync_changed',
      ownerId,
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
      metadata: { deviceId, enabled },
    });
    await recordEvent(
      ownerId,
      row,
      'sms_sync_changed',
      enabled ? 'SMS sync enabled by the owner' : 'SMS sync disabled by the owner',
      { enabled },
    );
    return { device: toPublicDevice(row), command };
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
    queueTerminalCommand,
    listTerminalRuns,
    getTerminalRun,
    reportTerminalResult,
    ingestSms,
    listSms,
    setSmsSync,
  };
}
