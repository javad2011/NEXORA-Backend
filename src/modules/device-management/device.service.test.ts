import { describe, it, expect, beforeEach, vi } from 'vitest';

import {
  DeviceService,
  DeviceServiceError,
  type DeviceRecord,
  type DeviceRepository,
} from './device.service';

import type {
  RegisterDeviceInput,
  UpdateDeviceNameInput,
} from './device.schema';

const OWNER_ID = '550e8400-e29b-41d4-a716-446655440000';
const DEVICE_ID = '550e8400-e29b-41d4-a716-446655440001';

function createDevice(
  overrides: Partial<DeviceRecord> = {},
): DeviceRecord {
  return {
    id: DEVICE_ID,
    ownerId: OWNER_ID,
    customName: 'My Phone',
    manufacturer: 'Xiaomi',
    model: 'Poco X3 Pro',
    androidVersion: '12',
    appVersion: '1.0.0',
    status: 'active',
    lastSeenAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

describe('DeviceService', () => {
  let service: DeviceService;

  let repository: {
    create: ReturnType<typeof vi.fn>;
    findByOwner: ReturnType<typeof vi.fn>;
    findById: ReturnType<typeof vi.fn>;
    updateName: ReturnType<typeof vi.fn>;
    revoke: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    repository = {
      create: vi.fn(),
      findByOwner: vi.fn(),
      findById: vi.fn(),
      updateName: vi.fn(),
      revoke: vi.fn(),
    };

    service = new DeviceService(
      repository as unknown as DeviceRepository,
    );
  });

  it('registers a device for the authenticated owner', async () => {
    const input: RegisterDeviceInput = {
      manufacturer: 'Xiaomi',
      model: 'Poco X3 Pro',
      androidVersion: '12',
      appVersion: '1.0.0',
      customName: 'My Phone',
    };

    const expected = createDevice();

    repository.create.mockResolvedValue(expected);

    const result = await service.registerDevice(
      OWNER_ID,
      input,
    );

    expect(result).toEqual(expected);
    expect(repository.create).toHaveBeenCalledWith(
      OWNER_ID,
      input,
    );
  });

  it('rejects an invalid owner ID', async () => {
    await expect(
      service.getMyDevices('invalid-owner'),
    ).rejects.toThrow(DeviceServiceError);

    expect(repository.findByOwner).not.toHaveBeenCalled();
  });

  it('returns only the authenticated owner devices', async () => {
    const devices = [createDevice()];

    repository.findByOwner.mockResolvedValue(devices);

    const result = await service.getMyDevices(OWNER_ID);

    expect(result).toEqual(devices);
    expect(repository.findByOwner).toHaveBeenCalledWith(
      OWNER_ID,
    );
  });

  it('returns a device owned by the requested owner', async () => {
    const device = createDevice();

    repository.findById.mockResolvedValue(device);

    const result = await service.getDevice(
      OWNER_ID,
      DEVICE_ID,
    );

    expect(result).toEqual(device);
  });

  it('does not return a device belonging to another owner', async () => {
    repository.findById.mockResolvedValue(null);

    await expect(
      service.getDevice(OWNER_ID, DEVICE_ID),
    ).rejects.toMatchObject({
      code: 'DEVICE_NOT_FOUND',
    });
  });

  it('updates a device custom name', async () => {
    const input: UpdateDeviceNameInput = {
      customName: 'Work Phone',
    };

    const updated = createDevice({
      customName: 'Work Phone',
    });

    repository.updateName.mockResolvedValue(updated);

    const result = await service.updateDeviceName(
      OWNER_ID,
      DEVICE_ID,
      input,
    );

    expect(result.customName).toBe('Work Phone');

    expect(repository.updateName).toHaveBeenCalledWith(
      OWNER_ID,
      DEVICE_ID,
      'Work Phone',
    );
  });

  it('throws when updating a device that does not exist', async () => {
    repository.updateName.mockResolvedValue(null);

    await expect(
      service.updateDeviceName(
        OWNER_ID,
        DEVICE_ID,
        { customName: 'New Name' },
      ),
    ).rejects.toMatchObject({
      code: 'DEVICE_NOT_FOUND',
    });
  });

  it('revokes an active device without deleting it', async () => {
    repository.findById.mockResolvedValue(
      createDevice(),
    );

    repository.revoke.mockResolvedValue(
      createDevice({ status: 'revoked' }),
    );

    await expect(
      service.revokeDevice(OWNER_ID, DEVICE_ID),
    ).resolves.toBeUndefined();

    expect(repository.revoke).toHaveBeenCalledWith(
      OWNER_ID,
      DEVICE_ID,
    );
  });

  it('does not revoke an already revoked device', async () => {
    repository.findById.mockResolvedValue(
      createDevice({ status: 'revoked' }),
    );

    await expect(
      service.revokeDevice(OWNER_ID, DEVICE_ID),
    ).rejects.toMatchObject({
      code: 'DEVICE_REVOKED',
    });

    expect(repository.revoke).not.toHaveBeenCalled();
  });

  it('throws when revoking a nonexistent device', async () => {
    repository.findById.mockResolvedValue(null);

    await expect(
      service.revokeDevice(OWNER_ID, DEVICE_ID),
    ).rejects.toMatchObject({
      code: 'DEVICE_NOT_FOUND',
    });

    expect(repository.revoke).not.toHaveBeenCalled();
  });
});
