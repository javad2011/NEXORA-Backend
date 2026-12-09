import { DeviceServiceError } from './device.service';

export interface DeviceErrorResponse {
  statusCode: number;
  error: string;
  message: string;
  code: string;
}

export function mapDeviceError(
  error: unknown,
): DeviceErrorResponse | null {
  if (!(error instanceof DeviceServiceError)) {
    return null;
  }

  switch (error.code) {
    case 'INVALID_OWNER_ID':
      return {
        statusCode: 401,
        error: 'Unauthorized',
        message: 'Authentication is required.',
        code: error.code,
      };

    case 'DEVICE_NOT_FOUND':
      return {
        statusCode: 404,
        error: 'Not Found',
        message: 'Device was not found.',
        code: error.code,
      };

    case 'DEVICE_REVOKED':
      return {
        statusCode: 409,
        error: 'Conflict',
        message: 'Device has already been revoked.',
        code: error.code,
      };

    default:
      return null;
  }
}
