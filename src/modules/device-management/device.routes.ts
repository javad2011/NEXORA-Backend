import type {
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
} from 'fastify';

import { DeviceController } from './device.controller';
import { DeviceService } from './device.service';
import { DeviceRepository } from './device.repository';

export interface DeviceRouteOptions {
  repository?: DeviceRepository;
  authenticate: (
    request: FastifyRequest,
    reply: FastifyReply,
  ) => Promise<void> | void;
}

export async function deviceRoutes(
  fastify: FastifyInstance,
  options: DeviceRouteOptions,
): Promise<void> {
  const repository =
    options.repository ?? new DeviceRepository();

  const service = new DeviceService(repository);
  const controller = new DeviceController(service);

  fastify.addHook('preHandler', options.authenticate);

  fastify.post(
    '/devices',
    controller.register.bind(controller),
  );

  fastify.get(
    '/devices',
    controller.list.bind(controller),
  );

  fastify.get(
    '/devices/:id',
    controller.get.bind(controller),
  );

  fastify.patch(
    '/devices/:id/name',
    controller.updateName.bind(controller),
  );

  fastify.delete(
    '/devices/:id',
    controller.revoke.bind(controller),
  );
}
