import type {
  FastifyReply,
  FastifyRequest,
} from 'fastify';

import {
  deviceIdSchema,
  registerDeviceSchema,
  updateDeviceNameSchema,
} from './device.schema';

import {
  DeviceService,
} from './device.service';

import {
  mapDeviceError,
} from './device.errors';

export class DeviceController {
  constructor(
    private readonly service: DeviceService,
  ) {}

  private getOwnerId(request: FastifyRequest): string {
    const user = (
      request as FastifyRequest & {
        user?: { id?: string };
      }
    ).user;

    if (!user?.id) {
      throw new Error('AUTHENTICATION_REQUIRED');
    }

    return user.id;
  }

  private getDeviceId(request: FastifyRequest): string {
    const params = request.params as { id?: unknown };
    return deviceIdSchema.parse(params.id);
  }

  private async handleError(
    error: unknown,
    reply: FastifyReply,
  ) {
    if (
      error instanceof Error &&
      error.message === 'AUTHENTICATION_REQUIRED'
    ) {
      return reply.code(401).send({
        error: 'Unauthorized',
        message: 'Authentication is required.',
      });
    }

    const mapped = mapDeviceError(error);

    if (mapped) {
      return reply.code(mapped.statusCode).send({
        error: mapped.error,
        message: mapped.message,
        code: mapped.code,
      });
    }

    throw error;
  }

  async register(
    request: FastifyRequest,
    reply: FastifyReply,
  ) {
    try {
      const ownerId = this.getOwnerId(request);
      const input = registerDeviceSchema.parse(request.body);

      const device = await this.service.registerDevice(
        ownerId,
        input,
      );

      return reply.code(201).send({
        success: true,
        data: device,
      });
    } catch (error) {
      return this.handleError(error, reply);
    }
  }

  async list(
    request: FastifyRequest,
    reply: FastifyReply,
  ) {
    try {
      const ownerId = this.getOwnerId(request);
      const devices = await this.service.getMyDevices(ownerId);

      return reply.send({
        success: true,
        data: devices,
      });
    } catch (error) {
      return this.handleError(error, reply);
    }
  }

  async get(
    request: FastifyRequest,
    reply: FastifyReply,
  ) {
    try {
      const ownerId = this.getOwnerId(request);
      const deviceId = this.getDeviceId(request);

      const device = await this.service.getDevice(
        ownerId,
        deviceId,
      );

      return reply.send({
        success: true,
        data: device,
      });
    } catch (error) {
      return this.handleError(error, reply);
    }
  }

  async updateName(
    request: FastifyRequest,
    reply: FastifyReply,
  ) {
    try {
      const ownerId = this.getOwnerId(request);
      const deviceId = this.getDeviceId(request);
      const input = updateDeviceNameSchema.parse(request.body);

      const device = await this.service.updateDeviceName(
        ownerId,
        deviceId,
        input,
      );

      return reply.send({
        success: true,
        data: device,
      });
    } catch (error) {
      return this.handleError(error, reply);
    }
  }

  async revoke(
    request: FastifyRequest,
    reply: FastifyReply,
  ) {
    try {
      const ownerId = this.getOwnerId(request);
      const deviceId = this.getDeviceId(request);

      await this.service.revokeDevice(
        ownerId,
        deviceId,
      );

      return reply.code(204).send();
    } catch (error) {
      return this.handleError(error, reply);
    }
  }
        }
