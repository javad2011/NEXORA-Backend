import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Env } from '../../config/env.js';
import type { AuthGuard } from '../../plugins/auth-guard.js';
import { protectedRoute, requireAuth } from '../../plugins/auth-guard.js';
import { unauthorized } from '../../shared/errors.js';
import { getRequestMeta } from '../../shared/request-meta.js';
import { deviceParamSchema, pairDeviceBodySchema, renameDeviceBodySchema } from './device.schemas.js';
import type { DeviceService } from './device.service.js';

export interface DeviceRoutesDeps {
  env: Pick<Env, 'AUTH_RATE_LIMIT_MAX' | 'RATE_LIMIT_WINDOW_SECONDS'>;
  devices: DeviceService;
  authenticate: AuthGuard;
}

function readDeviceToken(request: FastifyRequest): string {
  const header = request.headers['x-device-token'];
  return typeof header === 'string' ? header.trim() : '';
}

export function registerDeviceRoutes(app: FastifyInstance, deps: DeviceRoutesDeps): void {
  const strictLimit = {
    rateLimit: { max: deps.env.AUTH_RATE_LIMIT_MAX, timeWindow: deps.env.RATE_LIMIT_WINDOW_SECONDS * 1000 },
  };

  app.post('/api/v1/devices/pairings', protectedRoute(deps.authenticate, strictLimit), async (request, reply) => {
    const { ownerId } = requireAuth(request);
    const pairing = await deps.devices.createPairing(ownerId, getRequestMeta(request));
    return reply.status(201).send(pairing);
  });

  app.post('/api/v1/devices/pair', { config: strictLimit }, async (request, reply) => {
    const body = pairDeviceBodySchema.parse(request.body);
    const paired = await deps.devices.pairDevice(body, getRequestMeta(request));
    return reply.status(201).send(paired);
  });

  app.post('/api/v1/devices/heartbeat', async (request) => {
    const device = await deps.devices.authenticateDevice(readDeviceToken(request));
    if (!device) {
      throw unauthorized('invalid_device_token', 'Invalid or revoked device token');
    }
    return deps.devices.heartbeat(device.ownerId, device.id);
  });

  app.get('/api/v1/devices', protectedRoute(deps.authenticate), async (request) => {
    const { ownerId } = requireAuth(request);
    return { devices: await deps.devices.listDevices(ownerId) };
  });

  app.get('/api/v1/devices/:id', protectedRoute(deps.authenticate), async (request) => {
    const { ownerId } = requireAuth(request);
    const params = deviceParamSchema.parse(request.params);
    return deps.devices.getDevice(ownerId, params.id);
  });

  app.patch('/api/v1/devices/:id', protectedRoute(deps.authenticate), async (request) => {
    const { ownerId } = requireAuth(request);
    const params = deviceParamSchema.parse(request.params);
    const body = renameDeviceBodySchema.parse(request.body);
    return deps.devices.renameDevice(ownerId, params.id, body.name, getRequestMeta(request));
  });

  app.delete('/api/v1/devices/:id', protectedRoute(deps.authenticate), async (request) => {
    const { ownerId } = requireAuth(request);
    const params = deviceParamSchema.parse(request.params);
    return deps.devices.revokeDevice(ownerId, params.id, getRequestMeta(request));
  });
}
