import { and, desc, eq, gt, isNull, lt } from 'drizzle-orm';
import type { Env } from '../../config/env.js';
import type { Database } from '../../db/client.js';
import { devicePairings, devices } from '../../db/schema.js';
import { generatePairingCode, hashPairingCode } from '../../security/pairing.js';
import { randomToken, sha256Hex } from '../../security/tokens.js';
import { badRequest, conflict, notFound, unauthorized } from '../../shared/errors.js';
import type { RequestMeta } from '../../shared/request-meta.js';
import type { AuditService } from '../audit/audit.service.js';
import type { PairDeviceBody } from './device.schemas.js';

type DeviceRow = typeof devices.$inferSelect;

export const PAIRING_TTL_SECONDS = 600;

export interface DeviceServiceDeps {
  db: Database;
  env: Pick<Env, 'DEVICE_PRESENCE_TTL_SECONDS'>;
  audit: AuditService;
}

export type DeviceService = ReturnType<typeof createDeviceService>;

export interface PublicDevice {
  id: string;
  deviceUid: string;
  name: string;
  platform: string;
  status: string;
  online: boolean;
  lastSeenAt: string | null;
  pairedAt: string;
  revokedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export function computePresence(lastSeenAt: Date | null, ttlSeconds: number, nowMs: number = Date.now()): boolean {
  return lastSeenAt !== null && nowMs - lastSeenAt.getTime() <= ttlSeconds * 1000;
}

export function createDeviceService(deps: DeviceServiceDeps) {
  const { db, env, audit } = deps;

  function toPublicDevice(row: DeviceRow): PublicDevice {
    return {
      id: row.id,
      deviceUid: row.deviceUid,
      name: row.name,
      platform: row.platform,
      status: row.status,
      online: row.status === 'active' && computePresence(row.lastSeenAt, env.DEVICE_PRESENCE_TTL_SECONDS),
      lastSeenAt: row.lastSeenAt?.toISOString() ?? null,
      pairedAt: row.pairedAt.toISOString(),
      revokedAt: row.revokedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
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
            lastSeenAt: now,
            revokedAt: null,
            pairedAt: now,
            updatedAt: now,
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
            lastSeenAt: now,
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
    return toPublicDevice(row);
  }

  async function revokeDevice(ownerId: string, deviceId: string, meta: RequestMeta): Promise<PublicDevice> {
    const updated = await db
      .update(devices)
      .set({ status: 'revoked', revokedAt: new Date(), credentialHash: null, updatedAt: new Date() })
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
    if (!row) {
      return null;
    }
    await db.update(devices).set({ lastSeenAt: new Date() }).where(eq(devices.id, row.id));
    return row;
  }

  async function heartbeat(ownerId: string, deviceId: string): Promise<PublicDevice> {
    const updated = await db
      .update(devices)
      .set({ lastSeenAt: new Date(), updatedAt: new Date() })
      .where(and(eq(devices.ownerId, ownerId), eq(devices.id, deviceId), eq(devices.status, 'active')))
      .returning();
    const row = updated[0];
    if (!row) {
      throw unauthorized('invalid_device_token', 'Invalid or revoked device token');
    }
    return toPublicDevice(row);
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
  };
}
