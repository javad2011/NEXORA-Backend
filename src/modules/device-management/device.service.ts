import type {
  RegisterDeviceInput,
  UpdateDeviceNameInput,
} from './device.schema';

export type DeviceStatus = 'active' | 'revoked';

export interface DeviceRecord {
  id: string;
  ownerId: string;
  customName: string | null;
  manufacturer: string;
  model: string;
  androidVersion: string;
  appVersion: string;
  status: DeviceStatus;
  lastSeenAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface DeviceRepository {
  create(
    ownerId: string,
    input: RegisterDeviceInput,
  ): Promise<DeviceRecord>;

  findByOwner(ownerId: string): Promise<DeviceRecord[]>;

  findById(
    ownerId: string,
    deviceId: string,
  ): Promise<DeviceRecord | null>;

  updateName(
    ownerId: string,
    deviceId: string,
    customName: string,
  ): Promise<DeviceRecord | null>;

  revoke(
    ownerId: string,
    deviceId: string,
  ): Promise<DeviceRecord | null>;
}

export class DeviceServiceError extends Error {
  constructor(
    public readonly code:
      | 'DEVICE_NOT_FOUND'
      | 'DEVICE_REVOKED'
      | 'INVALID_OWNER_ID',
    message: string,
  ) {
    super(message);
    this.name = 'DeviceServiceError';
  }
}

export class DeviceService {
  constructor(
    private readonly repository: DeviceRepository,
  ) {}

  async registerDevice(
    ownerId: string,
    input: RegisterDeviceInput,
  ): Promise<DeviceRecord> {
    this.validateOwnerId(ownerId);

    return this.repository.create(ownerId, input);
  }

  async getMyDevices(
    ownerId: string,
  ): Promise<DeviceRecord[]> {
    this.validateOwnerId(ownerId);

    return this.repository.findByOwner(ownerId);
  }

  async getDevice(
    ownerId: string,
    deviceId: string,
  ): Promise<DeviceRecord> {
    this.validateOwnerId(ownerId);

    const device = await this.repository.findById(
      ownerId,
      deviceId,
    );

    if (!device) {
      throw new DeviceServiceError(
        'DEVICE_NOT_FOUND',
        'Device was not found.',
      );
    }

    return device;
  }

  async updateDeviceName(
    ownerId: string,
    deviceId: string,
    input: UpdateDeviceNameInput,
  ): Promise<DeviceRecord> {
    this.validateOwnerId(ownerId);

    const device = await this.repository.updateName(
      ownerId,
      deviceId,
      input.customName,
    );

    if (!device) {
      throw new DeviceServiceError(
        'DEVICE_NOT_FOUND',
        'Device was not found.',
      );
    }

    return device;
  }

  async revokeDevice(
    ownerId: string,
    deviceId: string,
  ): Promise<void> {
    this.validateOwnerId(ownerId);

    const device = await this.repository.findById(
      ownerId,
      deviceId,
    );

    if (!device) {
      throw new DeviceServiceError(
        'DEVICE_NOT_FOUND',
        'Device was not found.',
      );
    }

    if (device.status === 'revoked') {
      throw new DeviceServiceError(
        'DEVICE_REVOKED',
        'Device has already been revoked.',
      );
    }

    const revoked = await this.repository.revoke(
      ownerId,
      deviceId,
    );

    if (!revoked) {
      throw new DeviceServiceError(
        'DEVICE_NOT_FOUND',
        'Device was not found.',
      );
    }
  }

  private validateOwnerId(ownerId: string): void {
    const uuidPattern =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

    if (!uuidPattern.test(ownerId)) {
      throw new DeviceServiceError(
        'INVALID_OWNER_ID',
        'Invalid authenticated owner ID.',
      );
    }
  }
}
