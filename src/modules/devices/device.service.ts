import { and, desc, eq, gt, inArray, isNull, lt } from 'drizzle-orm';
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
import { buildTerminalAction, type TerminalActionInput } from './terminal-actions.js';
import { isOtpMessage } from './otp.js';
import type { DeviceEvent, DeviceEventBus } from './event-bus.js';

type DeviceRow = typeof devices.$inferSelect;
type DeviceEventRow = typeof deviceEvents.$inferSelect;

export const PAIRING_TTL_SECONDS = 600;

export interface DeviceServiceDeps {
  db: Database;
  env: Pick<Env, 'DEVICE_PRESENCE_TTL_SECONDS' | 'ENCRYPTION_KEY' | 'COMMAND_EXPIRY_SECONDS'>;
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
  role: string;
  roleUpdatedAt: string | null;
  roleUpdatedBy: string | null;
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
  smsSyncStatus: string;
  smsSyncTotal: number;
  smsSyncedCount: number;
  smsOtpFiltered: number;
  smsSyncError: string | null;
  smsSyncStartedAt: string | null;
  smsSyncCompletedAt: string | null;
  flashlightUpdatedAt: string | null;
  lastSeenAt: string | null;
  pairedAt: string;
  pairedExecutorId: string | null;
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
  action: string;
  destination: string | null;
  bytesTotal: number | null;
  bytesDownloaded: number | null;
  progressPercent: number | null;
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
      role: row.role,
      roleUpdatedAt: row.roleUpdatedAt?.toISOString() ?? null,
      roleUpdatedBy: row.roleUpdatedBy ?? null,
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
      smsSyncStatus: row.smsSyncStatus,
      smsSyncTotal: row.smsSyncTotal,
      smsSyncedCount: row.smsSyncedCount,
      smsOtpFiltered: row.smsOtpFiltered,
      smsSyncError: row.smsSyncError,
      smsSyncStartedAt: row.smsSyncStartedAt?.toISOString() ?? null,
      smsSyncCompletedAt: row.smsSyncCompletedAt?.toISOString() ?? null,
      flashlightUpdatedAt: row.flashlightUpdatedAt?.toISOString() ?? null,
      lastSeenAt: row.lastSeenAt?.toISOString() ?? null,
      pairedAt: row.pairedAt.toISOString(),
      pairedExecutorId: row.pairedExecutorId ?? null,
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
      action: row.action,
      destination: row.destination,
      bytesTotal: row.bytesTotal ?? null,
      bytesDownloaded: row.bytesDownloaded ?? null,
      progressPercent: row.progressPercent ?? null,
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
        // Allow re-pairing an already-active device to rotate its device token.
        // Role and paired executor are preserved (not in the update set).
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

  async function setDeviceRole(
    ownerId: string,
    deviceId: string,
    role: 'primary_host' | 'managed_device' | 'controller',
    meta?: RequestMeta,
  ): Promise<PublicDevice> {
    const existing = (
      await db.select().from(devices).where(and(eq(devices.ownerId, ownerId), eq(devices.id, deviceId))).limit(1)
    )[0];
    if (!existing) {
      throw notFound('Device not found');
    }
    if (existing.status !== 'active') {
      throw conflict('device_revoked', 'A revoked device cannot be assigned a role');
    }
    if (role === 'primary_host') {
      // Atomically unset any other primary host for this owner, including revoked
      // ones, so a revoked primary host cannot block the unique index.
      await db
        .update(devices)
        .set({ role: 'managed_device', roleUpdatedAt: new Date(), roleUpdatedBy: ownerId, updatedAt: new Date() })
        .where(and(eq(devices.ownerId, ownerId), eq(devices.role, 'primary_host')));
    }
    if (role === 'controller') {
      // Atomically unset any other controller for this owner, including revoked ones.
      await db
        .update(devices)
        .set({ role: 'managed_device', roleUpdatedAt: new Date(), roleUpdatedBy: ownerId, updatedAt: new Date() })
        .where(and(eq(devices.ownerId, ownerId), eq(devices.role, 'controller')));
    }
    const now = new Date();
    const updated = await db
      .update(devices)
      .set({ role, roleUpdatedAt: now, roleUpdatedBy: ownerId, updatedAt: now })
      .where(and(eq(devices.ownerId, ownerId), eq(devices.id, deviceId)))
      .returning();
    const row = updated[0] as DeviceRow;
    await audit.record({
      action: 'device.role_changed',
      ownerId,
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
      metadata: { deviceId, role, previousRole: existing.role },
    });
    await recordEvent(ownerId, row, 'role_changed', `Device role changed to ${role}`, {
      deviceId,
      role,
      previousRole: existing.role,
    });
    return toPublicDevice(row);
  }

  async function setPairedExecutor(ownerId: string, controllerDeviceId: string, executorDeviceId: string | null, meta?: RequestMeta): Promise<PublicDevice> {
    const controller = (await db.select().from(devices).where(and(eq(devices.ownerId, ownerId), eq(devices.id, controllerDeviceId))).limit(1))[0];
    if (!controller) throw notFound('Controller device not found');
    if (controller.status !== 'active') throw conflict('device_revoked', 'A revoked device cannot be paired');
    if (controller.role !== 'controller') throw conflict('not_controller', 'Only controller devices can be paired to an executor');
    if (executorDeviceId !== null) {
      const executor = (await db.select().from(devices).where(and(eq(devices.ownerId, ownerId), eq(devices.id, executorDeviceId))).limit(1))[0];
      if (!executor) throw notFound('Execution device not found');
      if (executor.status !== 'active') throw conflict('device_revoked', 'A revoked device cannot be paired');
      if (executor.role !== 'primary_host') throw conflict('not_executor', 'The target must be the primary execution device');
    }
    const now = new Date();
    const updated = await db
      .update(devices)
      .set({ pairedExecutorId: executorDeviceId, updatedAt: now })
      .where(and(eq(devices.ownerId, ownerId), eq(devices.id, controllerDeviceId)))
      .returning();
    const row = updated[0] as DeviceRow;
    await audit.record({
      action: 'device.paired_executor_changed',
      ownerId,
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
      metadata: { controllerDeviceId, executorDeviceId },
    });
    return toPublicDevice(row);
  }

  async function getPairedExecutorId(ownerId: string, controllerDeviceId: string): Promise<string | null> {
    const row = (await db.select({ pairedExecutorId: devices.pairedExecutorId }).from(devices).where(and(eq(devices.ownerId, ownerId), eq(devices.id, controllerDeviceId))).limit(1))[0];
    return row?.pairedExecutorId ?? null;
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
    const smsSync = (input as { smsSync?: Record<string, unknown> }).smsSync;
    if (smsSync && typeof smsSync === 'object') {
      if (typeof smsSync.status === 'string') changes.smsSyncStatus = smsSync.status;
      if (typeof smsSync.total === 'number') changes.smsSyncTotal = smsSync.total;
      if (typeof smsSync.syncedCount === 'number') changes.smsSyncedCount = smsSync.syncedCount;
      if (typeof smsSync.otpFiltered === 'number') changes.smsOtpFiltered = smsSync.otpFiltered;
      if (typeof smsSync.error === 'string') changes.smsSyncError = smsSync.error;
      if (smsSync.completed === true) changes.smsSyncCompletedAt = now;
      if (smsSync.status === 'running') changes.smsSyncStartedAt = now;
    }
    if (input.flashlightOn !== undefined) changes.flashlightUpdatedAt = now;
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
    bus.publish(ownerId, {
      id: Number(row.id.slice(0, 8).replace(/[^0-9]/g, '')) || Date.now(),
      deviceId: row.id,
      deviceName: row.name,
      type: 'state',
      message: 'Device state updated',
      metadata: { device },
      createdAt: now.toISOString(),
    });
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
    // Expire stale terminal runs.
    const expiryCutoff = new Date(Date.now() - env.COMMAND_EXPIRY_SECONDS * 1000);
    await db
      .update(terminalRuns)
      .set({ status: 'expired', completedAt: new Date() })
      .where(and(inArray(terminalRuns.status, ['pending', 'dispatched']), lt(terminalRuns.createdAt, expiryCutoff)));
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
    if (device && input.status !== 'running' && existing.type === 'set_flashlight' && input.result?.on !== undefined) {
      try {
        await db
          .update(devices)
          .set({
            flashlightOn: Boolean(input.result.on),
            flashlightUpdatedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(devices.id, deviceId));
      } catch { /* keep command result anyway */ }
    }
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
    const device = await requireActiveDevice(ownerId, deviceId);
    if (device.role !== 'primary_host') {
      throw conflict('device_not_primary_host', 'Terminal commands run only on the primary execution host');
    }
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
    const expiresAt = new Date(Date.now() + (deps.env.COMMAND_EXPIRY_SECONDS ?? 300) * 1000);
    const queued = await queueCommand(
      ownerId,
      deviceId,
      'exec_termux',
      { command, runId: run.id, action: 'command', destination: null, expiresAt: expiresAt.toISOString() },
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

  async function cancelTerminalRun(ownerId: string, runId: string, meta?: RequestMeta): Promise<PublicTerminalRun> {
    const existing = (
      await db
        .select()
        .from(terminalRuns)
        .where(and(eq(terminalRuns.ownerId, ownerId), eq(terminalRuns.id, runId)))
        .limit(1)
    )[0] as typeof terminalRuns.$inferSelect | undefined;
    if (!existing) {
      throw notFound('Terminal run not found');
    }
    if (existing.status === 'completed' || existing.status === 'failed' || existing.status === 'cancelled') {
      throw conflict('terminal_finished', 'This terminal run has already finished');
    }
    const now = new Date();
    const updated = await db
      .update(terminalRuns)
      .set({ status: 'cancelled', completedAt: now })
      .where(and(eq(terminalRuns.ownerId, ownerId), eq(terminalRuns.id, runId)))
      .returning();
    const row = updated[0] as typeof terminalRuns.$inferSelect;
    if (existing.commandId) {
      await db
        .update(deviceCommands)
        .set({ status: 'cancelled', updatedAt: now, completedAt: now })
        .where(and(eq(deviceCommands.ownerId, ownerId), eq(deviceCommands.id, existing.commandId)));
    }
    const device = (
      await db.select().from(devices).where(eq(devices.id, existing.deviceId)).limit(1)
    )[0];
    if (device) {
      await audit.record({
        action: 'device.terminal_command_cancelled',
        ownerId,
        ipAddress: meta?.ipAddress ?? null,
        userAgent: meta?.userAgent ?? null,
        metadata: { deviceId: existing.deviceId, runId, commandId: existing.commandId },
      });
      await recordEvent(ownerId, device, 'command_cancelled', `Terminal command cancelled: ${existing.command}`, {
        runId,
        commandId: existing.commandId,
      });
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
    // Idempotent: if already final, don't overwrite.
    if ((existing.status === 'completed' || existing.status === 'failed') && input.status !== 'running') {
      return toPublicTerminalRun(existing);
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
        startedAt: existing.startedAt ?? (input.startedAt ? new Date(input.startedAt) : (input.status === 'running' ? now : null)),
        completedAt: isFinal ? (input.completedAt ? new Date(input.completedAt) : now) : null,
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
  ): Promise<{ stored: number; received: number; totalStored: number; otpFiltered: number; complete: boolean }> {
    if (!smsEnabled) {
      throw forbidden('sms_sync_disabled', 'SMS sync is disabled for this device');
    }
    const device = (await db.select().from(devices).where(eq(devices.id, deviceId)).limit(1))[0];
    if (!device) {
      throw notFound('Device not found');
    }
    const mode = input.mode === 'full' ? 'full' : 'incremental';
    const complete = input.complete === true;
    let otpFiltered = 0;
    let stored = 0;
    for (const message of input.messages) {
      const receivedAt = new Date(message.receivedAt);
      if (Number.isNaN(receivedAt.getTime())) {
        continue;
      }
      // Never store one-time passwords, even if an older app build sends them.
      if (isOtpMessage(message.sender, message.body)) {
        otpFiltered += 1;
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
    const smsRows = await db.select().from(smsMessages).where(eq(smsMessages.deviceId, deviceId));
    const totalStored = smsRows.length;
    const now = new Date();
    const changes: Partial<typeof devices.$inferInsert> = {
      smsLastSyncedAt: now,
      smsPermission: true,
      smsSyncedCount: totalStored,
      smsOtpFiltered: device.smsOtpFiltered + otpFiltered,
      smsSyncStatus: complete ? 'complete' : 'running',
      updatedAt: now,
    };
    if (complete) changes.smsSyncCompletedAt = now;
    if (mode === 'full' && !device.smsSyncStartedAt) changes.smsSyncStartedAt = now;
    await db.update(devices).set(changes).where(eq(devices.id, deviceId));
    if (stored > 0) {
      await recordEvent(ownerId, device, 'sms_synced', `SMS synced: ${stored} new message(s)`, { stored, otpFiltered, mode });
    }
    return {
      stored,
      received: input.messages.length,
      totalStored,
      otpFiltered,
      complete,
    };
  }

  async function getSmsSyncStatus(ownerId: string, deviceId: string): Promise<{
    enabled: boolean;
    permission: boolean;
    status: string;
    total: number;
    syncedCount: number;
    otpFiltered: number;
    error: string | null;
    lastSyncedAt: string | null;
    startedAt: string | null;
    completedAt: string | null;
  }> {
    const device = await getDevice(ownerId, deviceId);
    return {
      enabled: device.smsEnabled,
      permission: device.smsPermission,
      status: device.smsSyncStatus,
      total: device.smsSyncTotal,
      syncedCount: device.smsSyncedCount,
      otpFiltered: device.smsOtpFiltered,
      error: device.smsSyncError,
      lastSyncedAt: device.smsLastSyncedAt,
      startedAt: device.smsSyncStartedAt,
      completedAt: device.smsSyncCompletedAt,
    };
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

  async function requestSmsSync(
    ownerId: string,
    deviceId: string,
    mode: 'full' | 'incremental',
    meta?: RequestMeta,
  ): Promise<{ device: PublicDevice; command: PublicCommand }> {
    const device = await requireActiveDevice(ownerId, deviceId);
    await db
      .update(devices)
      .set({
        smsSyncStatus: 'running',
        smsSyncTotal: mode === 'full' ? 0 : device.smsSyncTotal,
        smsSyncedCount: mode === 'full' ? 0 : device.smsSyncedCount,
        smsSyncError: null,
        smsSyncStartedAt: new Date(),
        smsSyncCompletedAt: null,
        updatedAt: new Date(),
      })
      .where(eq(devices.id, device.id));
    const command = await queueCommand(ownerId, deviceId, 'sync_sms', { mode }, ownerId, meta);
    await audit.record({
      action: 'device.sms_sync_requested',
      ownerId,
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
      metadata: { deviceId, mode, commandId: command.id },
    });
    const updated = (await db.select().from(devices).where(eq(devices.id, device.id)).limit(1))[0] as DeviceRow;
    return { device: toPublicDevice(updated), command };
  }

  async function reportSmsProgress(
    ownerId: string,
    deviceId: string,
    input: { status?: string; total?: number; syncedCount?: number; otpFiltered?: number; error?: string; complete?: boolean },
  ): Promise<{ ok: true }> {
    const device = (await db.select().from(devices).where(eq(devices.id, deviceId)).limit(1))[0];
    if (!device) throw notFound('Device not found');
    const now = new Date();
    const changes: Partial<typeof devices.$inferInsert> = { updatedAt: now, smsPermission: true };
    if (typeof input.status === 'string') changes.smsSyncStatus = input.status;
    if (typeof input.total === 'number') changes.smsSyncTotal = input.total;
    if (typeof input.syncedCount === 'number') changes.smsSyncedCount = input.syncedCount;
    if (typeof input.otpFiltered === 'number') changes.smsOtpFiltered = input.otpFiltered + device.smsOtpFiltered;
    if (typeof input.error === 'string') changes.smsSyncError = input.error;
    if (input.complete === true) {
      changes.smsSyncStatus = 'complete';
      changes.smsSyncCompletedAt = now;
    }
    await db.update(devices).set(changes).where(eq(devices.id, deviceId));
    return { ok: true };
  }

  async function queueTerminalAction(
    ownerId: string,
    deviceId: string,
    input: TerminalActionInput,
    meta?: RequestMeta,
  ): Promise<PublicTerminalRun> {
    const built = buildTerminalAction(input);
    const run = await queueTerminalCommand(ownerId, deviceId, built.command, meta);
    await db
      .update(terminalRuns)
      .set({ action: built.action, destination: built.destination })
      .where(eq(terminalRuns.id, run.id));
    // Carry the action and destination in the command payload so the phone can
    // report download progress while the Termux command is still running.
    const runRow = (await db.select().from(terminalRuns).where(eq(terminalRuns.id, run.id)).limit(1))[0] as typeof terminalRuns.$inferSelect;
    if (runRow.commandId) {
      await db
        .update(deviceCommands)
        .set({ payload: { command: built.command, runId: run.id, action: built.action, destination: built.destination } })
        .where(eq(deviceCommands.id, runRow.commandId));
    }
    const updated = (await db.select().from(terminalRuns).where(eq(terminalRuns.id, run.id)).limit(1))[0] as typeof terminalRuns.$inferSelect;
    return toPublicTerminalRun(updated);
  }

  async function reportTerminalProgress(
    ownerId: string,
    deviceId: string,
    runId: string,
    input: { bytesDownloaded?: number; bytesTotal?: number; percent?: number; status?: string },
  ): Promise<PublicTerminalRun> {
    const existing = (
      await db
        .select()
        .from(terminalRuns)
        .where(and(eq(terminalRuns.ownerId, ownerId), eq(terminalRuns.deviceId, deviceId), eq(terminalRuns.id, runId)))
        .limit(1)
    )[0] as typeof terminalRuns.$inferSelect | undefined;
    if (!existing) {
      throw notFound('Terminal run not found');
    }
    const now = new Date();
    const changes: Partial<typeof terminalRuns.$inferInsert> = { status: input.status ?? existing.status };
    if (typeof input.bytesDownloaded === 'number') changes.bytesDownloaded = input.bytesDownloaded;
    if (typeof input.bytesTotal === 'number') changes.bytesTotal = input.bytesTotal;
    if (typeof input.percent === 'number') changes.progressPercent = Math.max(0, Math.min(100, Math.round(input.percent)));
    if (input.status === 'running' && !existing.startedAt) changes.startedAt = now;
    const updated = await db.update(terminalRuns).set(changes).where(eq(terminalRuns.id, runId)).returning();
    return toPublicTerminalRun(updated[0] as typeof terminalRuns.$inferSelect);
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
    setDeviceRole,
    setPairedExecutor,
    getPairedExecutorId,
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
    cancelTerminalRun,
    reportTerminalResult,
    ingestSms,
    listSms,
    getSmsSyncStatus,
    setSmsSync,
    requestSmsSync,
    reportSmsProgress,
    queueTerminalAction,
    reportTerminalProgress,
  };
}
