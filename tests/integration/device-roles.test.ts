import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  bearer,
  bootstrapOwner,
  createTestContext,
  loginOwner,
  resetDatabase,
} from '../helpers/context.js';
import type { TestContext } from '../helpers/context.js';

describe('device roles and terminal gating', () => {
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
    return `android-role-${Date.now()}-${counter}`;
  }

  async function pairDevice(name = 'Phone') {
    const pairing = await context.app.inject({
      method: 'POST',
      url: '/api/v1/devices/pairings',
      headers: bearer(accessToken),
    });
    const code = pairing.json().code;
    const response = await context.app.inject({
      method: 'POST',
      url: '/api/v1/devices/pair',
      payload: { pairingCode: code, deviceUid: uniqueDeviceUid(), name, platform: 'android' },
    });
    expect(response.statusCode).toBe(201);
    return response.json() as { device: { id: string; role: string }; deviceToken: string };
  }

  it('defaults a new device to managed_device role', async () => {
    const paired = await pairDevice();
    expect(paired.device.role).toBe('managed_device');
  });

  it('allows promoting a device to primary_host', async () => {
    const paired = await pairDevice('Phone 1');
    const promoted = await context.app.inject({
      method: 'PATCH',
      url: `/api/v1/devices/${paired.device.id}/role`,
      headers: bearer(accessToken),
      payload: { role: 'primary_host' },
    });
    expect(promoted.statusCode).toBe(200);
    expect(promoted.json().role).toBe('primary_host');
  });

  it('enforces exactly one primary_host per owner at the database level', async () => {
    const first = await pairDevice('Phone 1');
    const second = await pairDevice('Phone 2');
    await context.app.inject({
      method: 'PATCH',
      url: `/api/v1/devices/${first.device.id}/role`,
      headers: bearer(accessToken),
      payload: { role: 'primary_host' },
    });
    await context.app.inject({
      method: 'PATCH',
      url: `/api/v1/devices/${second.device.id}/role`,
      headers: bearer(accessToken),
      payload: { role: 'primary_host' },
    });
    // Only the second should be primary now.
    const list = await context.app.inject({
      method: 'GET',
      url: '/api/v1/devices',
      headers: bearer(accessToken),
    });
    const primaries = list.json().devices.filter((d: { role: string }) => d.role === 'primary_host');
    expect(primaries).toHaveLength(1);
    expect(primaries[0].id).toBe(second.device.id);
  });

  it('rejects an invalid role value', async () => {
    const paired = await pairDevice();
    const response = await context.app.inject({
      method: 'PATCH',
      url: `/api/v1/devices/${paired.device.id}/role`,
      headers: bearer(accessToken),
      payload: { role: 'admin' },
    });
    expect(response.statusCode).toBe(400);
  });

  it('requires owner authentication to change role', async () => {
    const paired = await pairDevice();
    const response = await context.app.inject({
      method: 'PATCH',
      url: `/api/v1/devices/${paired.device.id}/role`,
      payload: { role: 'primary_host' },
    });
    expect(response.statusCode).toBe(401);
  });

  it('rejects terminal commands on a managed device', async () => {
    const paired = await pairDevice('Managed phone');
    const response = await context.app.inject({
      method: 'POST',
      url: `/api/v1/devices/${paired.device.id}/terminal`,
      headers: bearer(accessToken),
      payload: { command: 'echo hello' },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe('device_not_primary_host');
  });

  it('allows terminal commands on a primary host', async () => {
    const paired = await pairDevice('Primary phone');
    await context.app.inject({
      method: 'PATCH',
      url: `/api/v1/devices/${paired.device.id}/role`,
      headers: bearer(accessToken),
      payload: { role: 'primary_host' },
    });
    const response = await context.app.inject({
      method: 'POST',
      url: `/api/v1/devices/${paired.device.id}/terminal`,
      headers: bearer(accessToken),
      payload: { command: 'echo hello' },
    });
    expect(response.statusCode).toBe(202);
  });

  it('records an audit entry when role changes', async () => {
    const paired = await pairDevice();
    await context.app.inject({
      method: 'PATCH',
      url: `/api/v1/devices/${paired.device.id}/role`,
      headers: bearer(accessToken),
      payload: { role: 'primary_host' },
    });
    const audit = await context.database.pool.query(
      "select action from audit_logs where action = 'device.role_changed'",
    );
    expect(audit.rows.length).toBeGreaterThan(0);
  });

  it('rejects role change on a revoked device', async () => {
    const paired = await pairDevice();
    await context.app.inject({
      method: 'DELETE',
      url: `/api/v1/devices/${paired.device.id}`,
      headers: bearer(accessToken),
    });
    const response = await context.app.inject({
      method: 'PATCH',
      url: `/api/v1/devices/${paired.device.id}/role`,
      headers: bearer(accessToken),
      payload: { role: 'primary_host' },
    });
    expect(response.statusCode).toBe(409);
  });

  it('allows promoting an execution device while a controller exists', async () => {
    const poco = await pairDevice('Poco');
    const redmi = await pairDevice('Redmi');
    const pocoRole = await context.app.inject({
      method: 'PATCH',
      url: `/api/v1/devices/${poco.device.id}/role`,
      headers: bearer(accessToken),
      payload: { role: 'controller' },
    });
    expect(pocoRole.statusCode).toBe(200);
    expect(pocoRole.json().role).toBe('controller');
    const redmiRole = await context.app.inject({
      method: 'PATCH',
      url: `/api/v1/devices/${redmi.device.id}/role`,
      headers: bearer(accessToken),
      payload: { role: 'primary_host' },
    });
    expect(redmiRole.statusCode).toBe(200);
    expect(redmiRole.json().role).toBe('primary_host');
  });

  it('can promote a device after a previous primary host was revoked', async () => {
    const first = await pairDevice('Old primary');
    const firstPromote = await context.app.inject({
      method: 'PATCH',
      url: `/api/v1/devices/${first.device.id}/role`,
      headers: bearer(accessToken),
      payload: { role: 'primary_host' },
    });
    expect(firstPromote.statusCode).toBe(200);
    const revoke = await context.app.inject({
      method: 'DELETE',
      url: `/api/v1/devices/${first.device.id}`,
      headers: bearer(accessToken),
    });
    expect(revoke.statusCode).toBe(200);
    const second = await pairDevice('New primary');
    const promoted = await context.app.inject({
      method: 'PATCH',
      url: `/api/v1/devices/${second.device.id}/role`,
      headers: bearer(accessToken),
      payload: { role: 'primary_host' },
    });
    expect(promoted.statusCode).toBe(200);
    expect(promoted.json().role).toBe('primary_host');
  });

  it('rejects terminal actions on a managed device', async () => {
    const paired = await pairDevice('Managed phone');
    const response = await context.app.inject({
      method: 'POST',
      url: `/api/v1/devices/${paired.device.id}/terminal/actions`,
      headers: bearer(accessToken),
      payload: { action: 'list', path: '/sdcard/Download' },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe('device_not_primary_host');
  });
});