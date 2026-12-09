import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { owners } from '../../src/db/schema.js';
import { createPasswordHasher } from '../../src/security/password.js';
import {
  OWNER_PASSWORD,
  bearer,
  bootstrapOwner,
  createTestContext,
  loginOwner,
  resetDatabase,
} from '../helpers/context.js';
import type { TestContext } from '../helpers/context.js';

const SECOND_OWNER_EMAIL = 'second-owner@example.test';

describe('device management', () => {
  let context: TestContext;
  let accessToken: string;
  let counter = 0;

  beforeAll(async () => {
    context = await createTestContext();
  });

  afterAll(async () => {
    await context.app.close();
  });

  beforeEach(async () => {
    await resetDatabase(context.database);
    await bootstrapOwner(context.app);
    accessToken = (await loginOwner(context.app)).accessToken;
  });

  function uniqueDeviceUid(): string {
    counter += 1;
    return `android-test-${Date.now()}-${counter}`;
  }

  async function createPairing(): Promise<{ code: string }> {
    const response = await context.app.inject({
      method: 'POST',
      url: '/api/v1/devices/pairings',
      headers: bearer(accessToken),
    });
    expect(response.statusCode).toBe(201);
    return response.json();
  }

  async function pairDevice(overrides: Record<string, unknown> = {}) {
    const pairing = await createPairing();
    return context.app.inject({
      method: 'POST',
      url: '/api/v1/devices/pair',
      payload: {
        pairingCode: pairing.code,
        deviceUid: uniqueDeviceUid(),
        name: 'Pixel 9',
        platform: 'android',
        ...overrides,
      },
    });
  }

  async function pairedDevice(overrides: Record<string, unknown> = {}) {
    const response = await pairDevice(overrides);
    expect(response.statusCode).toBe(201);
    return response.json() as { device: { id: string; deviceUid: string; online: boolean }; deviceToken: string };
  }

  async function secondOwnerToken(): Promise<string> {
    const hasher = createPasswordHasher({ memoryCost: 1024, timeCost: 2, parallelism: 1 });
    await context.database.db.insert(owners).values({
      email: SECOND_OWNER_EMAIL,
      passwordHash: await hasher.hash(OWNER_PASSWORD),
    });
    const login = await context.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: SECOND_OWNER_EMAIL, password: OWNER_PASSWORD },
    });
    expect(login.statusCode).toBe(200);
    return login.json().accessToken;
  }

  it('pairs a device and returns a device token only once', async () => {
    const result = await pairedDevice();
    expect(result.device.deviceUid).toMatch(/^android-test-/u);
    expect(result.deviceToken).toMatch(/^[A-Za-z0-9_-]{40,}$/u);
    expect(result.device.online).toBe(true);

    const stored = await context.database.pool.query(
      'select credential_hash, status, device_uid from devices where id = $1',
      [result.device.id],
    );
    expect(stored.rows[0].status).toBe('active');
    expect(stored.rows[0].credential_hash).toMatch(/^[0-9a-f]{64}$/u);
    expect(stored.rows[0].credential_hash).not.toBe(result.deviceToken);
  });

  it('stores only a hash of the pairing code', async () => {
    const pairing = await createPairing();
    const stored = await context.database.pool.query('select code_hash, consumed_at from device_pairings');
    expect(stored.rows).toHaveLength(1);
    expect(stored.rows[0].code_hash).toMatch(/^[0-9a-f]{64}$/u);
    expect(stored.rows[0].code_hash).not.toContain(pairing.code);
    expect(stored.rows[0].consumed_at).toBeNull();
  });

  it('accepts a pairing code only once', async () => {
    const pairing = await createPairing();
    const payload = { pairingCode: pairing.code, deviceUid: uniqueDeviceUid(), name: 'Phone', platform: 'android' };

    const first = await context.app.inject({ method: 'POST', url: '/api/v1/devices/pair', payload });
    expect(first.statusCode).toBe(201);

    const second = await context.app.inject({ method: 'POST', url: '/api/v1/devices/pair', payload });
    expect(second.statusCode).toBe(400);
    expect(second.json().error.code).toBe('invalid_pairing_code');
  });

  it('rejects an expired pairing code', async () => {
    const pairing = await createPairing();
    await context.database.pool.query("update device_pairings set expires_at = now() - interval '1 minute'");

    const response = await context.app.inject({
      method: 'POST',
      url: '/api/v1/devices/pair',
      payload: { pairingCode: pairing.code, deviceUid: uniqueDeviceUid(), name: 'Phone', platform: 'android' },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('invalid_pairing_code');
  });

  it('rejects a duplicate active device uid for the same owner', async () => {
    const uid = uniqueDeviceUid();
    await pairedDevice({ deviceUid: uid });

    const duplicate = await pairDevice({ deviceUid: uid });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json().error.code).toBe('device_already_paired');
  });

  it('lists only the owner devices and reports presence', async () => {
    const paired = await pairedDevice();
    const list = await context.app.inject({ method: 'GET', url: '/api/v1/devices', headers: bearer(accessToken) });
    expect(list.statusCode).toBe(200);
    expect(list.json().devices).toHaveLength(1);
    expect(list.json().devices[0].id).toBe(paired.device.id);
    expect(list.json().devices[0].online).toBe(true);

    await context.database.pool.query("update devices set last_seen_at = now() - interval '10 minutes'");
    const stale = await context.app.inject({ method: 'GET', url: '/api/v1/devices', headers: bearer(accessToken) });
    expect(stale.json().devices[0].online).toBe(false);
  });

  it('records a heartbeat from the device credential', async () => {
    const paired = await pairedDevice();
    const heartbeat = await context.app.inject({
      method: 'POST',
      url: '/api/v1/devices/heartbeat',
      headers: { 'x-device-token': paired.deviceToken },
    });
    expect(heartbeat.statusCode).toBe(200);
    expect(heartbeat.json().online).toBe(true);
    expect(typeof heartbeat.json().lastSeenAt).toBe('string');

    const stored = await context.database.pool.query('select last_seen_at from devices where id = $1', [
      paired.device.id,
    ]);
    expect(stored.rows[0].last_seen_at).not.toBeNull();
  });

  it('rejects a missing or unknown device token', async () => {
    const missing = await context.app.inject({ method: 'POST', url: '/api/v1/devices/heartbeat' });
    expect(missing.statusCode).toBe(401);
    expect(missing.json().error.code).toBe('invalid_device_token');

    const unknown = await context.app.inject({
      method: 'POST',
      url: '/api/v1/devices/heartbeat',
      headers: { 'x-device-token': 'not-a-real-device-token-0123456789' },
    });
    expect(unknown.statusCode).toBe(401);
  });

  it('renames a device and validates the new name', async () => {
    const paired = await pairedDevice();
    const renamed = await context.app.inject({
      method: 'PATCH',
      url: `/api/v1/devices/${paired.device.id}`,
      headers: bearer(accessToken),
      payload: { name: 'Office phone' },
    });
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json().name).toBe('Office phone');

    const empty = await context.app.inject({
      method: 'PATCH',
      url: `/api/v1/devices/${paired.device.id}`,
      headers: bearer(accessToken),
      payload: { name: '   ' },
    });
    expect(empty.statusCode).toBe(400);
    expect(empty.json().error.code).toBe('validation_error');

    const unknownField = await context.app.inject({
      method: 'PATCH',
      url: `/api/v1/devices/${paired.device.id}`,
      headers: bearer(accessToken),
      payload: { name: 'Renamed', status: 'revoked' },
    });
    expect(unknownField.statusCode).toBe(400);
  });

  it('revokes a device and invalidates its credential', async () => {
    const paired = await pairedDevice();
    const revoked = await context.app.inject({
      method: 'DELETE',
      url: `/api/v1/devices/${paired.device.id}`,
      headers: bearer(accessToken),
    });
    expect(revoked.statusCode).toBe(200);
    expect(revoked.json().status).toBe('revoked');
    expect(revoked.json().online).toBe(false);

    const heartbeat = await context.app.inject({
      method: 'POST',
      url: '/api/v1/devices/heartbeat',
      headers: { 'x-device-token': paired.deviceToken },
    });
    expect(heartbeat.statusCode).toBe(401);

    const stored = await context.database.pool.query('select credential_hash from devices where id = $1', [
      paired.device.id,
    ]);
    expect(stored.rows[0].credential_hash).toBeNull();

    const rename = await context.app.inject({
      method: 'PATCH',
      url: `/api/v1/devices/${paired.device.id}`,
      headers: bearer(accessToken),
      payload: { name: 'Again' },
    });
    expect(rename.statusCode).toBe(409);
    expect(rename.json().error.code).toBe('device_revoked');

    const again = await context.app.inject({
      method: 'DELETE',
      url: `/api/v1/devices/${paired.device.id}`,
      headers: bearer(accessToken),
    });
    expect(again.statusCode).toBe(409);
  });

  it('re-pairs a revoked device with a new credential', async () => {
    const paired = await pairedDevice({ deviceUid: 'android-rotate-me-0001' });
    await context.app.inject({
      method: 'DELETE',
      url: `/api/v1/devices/${paired.device.id}`,
      headers: bearer(accessToken),
    });

    const again = await pairedDevice({ deviceUid: 'android-rotate-me-0001' });
    expect(again.device.id).toBe(paired.device.id);
    expect(again.deviceToken).not.toBe(paired.deviceToken);

    const heartbeat = await context.app.inject({
      method: 'POST',
      url: '/api/v1/devices/heartbeat',
      headers: { 'x-device-token': again.deviceToken },
    });
    expect(heartbeat.statusCode).toBe(200);

    const old = await context.app.inject({
      method: 'POST',
      url: '/api/v1/devices/heartbeat',
      headers: { 'x-device-token': paired.deviceToken },
    });
    expect(old.statusCode).toBe(401);
  });

  it('does not expose devices to another owner', async () => {
    const paired = await pairedDevice();
    const otherToken = await secondOwnerToken();

    const list = await context.app.inject({ method: 'GET', url: '/api/v1/devices', headers: bearer(otherToken) });
    expect(list.statusCode).toBe(200);
    expect(list.json().devices).toHaveLength(0);

    const read = await context.app.inject({
      method: 'GET',
      url: `/api/v1/devices/${paired.device.id}`,
      headers: bearer(otherToken),
    });
    expect(read.statusCode).toBe(404);

    const rename = await context.app.inject({
      method: 'PATCH',
      url: `/api/v1/devices/${paired.device.id}`,
      headers: bearer(otherToken),
      payload: { name: 'Stolen' },
    });
    expect(rename.statusCode).toBe(404);

    const revoke = await context.app.inject({
      method: 'DELETE',
      url: `/api/v1/devices/${paired.device.id}`,
      headers: bearer(otherToken),
    });
    expect(revoke.statusCode).toBe(404);

    const ownerView = await context.app.inject({
      method: 'GET',
      url: `/api/v1/devices/${paired.device.id}`,
      headers: bearer(accessToken),
    });
    expect(ownerView.statusCode).toBe(200);
    expect(ownerView.json().name).toBe('Pixel 9');
  });

  it('allows two owners to pair devices with the same uid', async () => {
    const uid = 'shared-device-uid-0001';
    await pairedDevice({ deviceUid: uid });

    const otherToken = await secondOwnerToken();
    const pairing = await context.app.inject({
      method: 'POST',
      url: '/api/v1/devices/pairings',
      headers: bearer(otherToken),
    });
    expect(pairing.statusCode).toBe(201);

    const response = await context.app.inject({
      method: 'POST',
      url: '/api/v1/devices/pair',
      payload: { pairingCode: pairing.json().code, deviceUid: uid, name: 'Other phone', platform: 'android' },
    });
    expect(response.statusCode).toBe(201);
  });

  it('requires owner authentication to create a pairing code', async () => {
    const response = await context.app.inject({ method: 'POST', url: '/api/v1/devices/pairings' });
    expect(response.statusCode).toBe(401);
  });
});
