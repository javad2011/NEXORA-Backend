import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Env } from '../../config/env.js';
import type { AuthGuard } from '../../plugins/auth-guard.js';
import { protectedRoute, requireAuth } from '../../plugins/auth-guard.js';
import { unauthorized } from '../../shared/errors.js';
import { getRequestMeta } from '../../shared/request-meta.js';
import {
  activityQuerySchema,
  commandParamSchema,
  commandResultBodySchema,
  deviceParamSchema,
  heartbeatBodySchema,
  pairDeviceBodySchema,
  queueCommandBodySchema,
  renameDeviceBodySchema,
  smsIngestBodySchema,
  smsProgressBodySchema,
  smsSyncRequestSchema,
  smsToggleBodySchema,
  terminalActionBodySchema,
  terminalCommandBodySchema,
  terminalProgressBodySchema,
  terminalResultBodySchema,
  deviceRoleBodySchema,
} from './device.schemas.js';
import type { DeviceEventBus } from './event-bus.js';
import type { DeviceService } from './device.service.js';

export interface DeviceRoutesDeps {
  env: Pick<Env, 'AUTH_RATE_LIMIT_MAX' | 'RATE_LIMIT_WINDOW_SECONDS'>;
  devices: DeviceService;
  bus: DeviceEventBus;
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
    const body = heartbeatBodySchema.parse(request.body ?? {});
    return deps.devices.heartbeat(device.ownerId, device.id, body);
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

  app.get('/api/v1/devices/:id/events', protectedRoute(deps.authenticate), async (request) => {
    const { ownerId } = requireAuth(request);
    const params = deviceParamSchema.parse(request.params);
    const query = activityQuerySchema.parse(request.query ?? {});
    return { events: await deps.devices.deviceActivity(ownerId, params.id, query.limit) };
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

  app.patch('/api/v1/devices/:id/role', protectedRoute(deps.authenticate, strictLimit), async (request) => {
    const { ownerId } = requireAuth(request);
    const params = deviceParamSchema.parse(request.params);
    const body = deviceRoleBodySchema.parse(request.body ?? {});
    return deps.devices.setDeviceRole(ownerId, params.id, body.role, getRequestMeta(request));
  });

  // Command queue (owner-facing).
  app.post('/api/v1/devices/:id/commands', protectedRoute(deps.authenticate, strictLimit), async (request, reply) => {
    const { ownerId } = requireAuth(request);
    const params = deviceParamSchema.parse(request.params);
    const body = queueCommandBodySchema.parse(request.body);
    const command = await deps.devices.queueCommand(ownerId, params.id, body.type, body.payload ?? {}, ownerId, getRequestMeta(request));
    return reply.status(201).send(command);
  });

  app.get('/api/v1/devices/:id/commands', protectedRoute(deps.authenticate), async (request) => {
    const { ownerId } = requireAuth(request);
    const params = deviceParamSchema.parse(request.params);
    const query = activityQuerySchema.parse(request.query ?? {});
    const status = (request.query as { status?: string } | undefined)?.status;
    return { commands: await deps.devices.listCommands(ownerId, { deviceId: params.id, status, limit: query.limit }) };
  });

  app.get('/api/v1/devices/:id/commands/:commandId', protectedRoute(deps.authenticate), async (request) => {
    const { ownerId } = requireAuth(request);
    const params = deviceParamSchema.parse(request.params);
    const cmdParams = commandParamSchema.parse(request.params);
    await deps.devices.getDevice(ownerId, params.id);
    return deps.devices.getCommand(ownerId, cmdParams.commandId);
  });

  app.delete('/api/v1/devices/:id/commands/:commandId', protectedRoute(deps.authenticate, strictLimit), async (request) => {
    const { ownerId } = requireAuth(request);
    const params = deviceParamSchema.parse(request.params);
    const cmdParams = commandParamSchema.parse(request.params);
    await deps.devices.getDevice(ownerId, params.id);
    return deps.devices.cancelCommand(ownerId, cmdParams.commandId, getRequestMeta(request));
  });

  // Command result reporting (device-facing).
  app.post('/api/v1/devices/commands/:commandId/result', async (request) => {
    const device = await deps.devices.authenticateDevice(readDeviceToken(request));
    if (!device) {
      throw unauthorized('invalid_device_token', 'Invalid or revoked device token');
    }
    const cmdParams = commandParamSchema.parse(request.params);
    const body = commandResultBodySchema.parse(request.body ?? {});
    return deps.devices.reportCommandResult(device.ownerId, device.id, cmdParams.commandId, {
      status: body.status,
      result: body.result,
      errorMessage: body.errorMessage,
    });
  });

  // ---- Terminal: real Termux command execution --------------------------------

  app.post('/api/v1/devices/:id/terminal', protectedRoute(deps.authenticate, strictLimit), async (request, reply) => {
    const { ownerId } = requireAuth(request);
    const params = deviceParamSchema.parse(request.params);
    const body = terminalCommandBodySchema.parse(request.body ?? {});
    const run = await deps.devices.queueTerminalCommand(ownerId, params.id, body.command, getRequestMeta(request));
    return reply.status(202).send(run);
  });

  app.get('/api/v1/devices/:id/terminal', protectedRoute(deps.authenticate), async (request) => {
    const { ownerId } = requireAuth(request);
    const params = deviceParamSchema.parse(request.params);
    const query = activityQuerySchema.parse(request.query ?? {});
    return { runs: await deps.devices.listTerminalRuns(ownerId, params.id, query.limit) };
  });

  app.get('/api/v1/devices/:id/terminal/:runId', protectedRoute(deps.authenticate), async (request) => {
    const { ownerId } = requireAuth(request);
    const params = deviceParamSchema.parse(request.params);
    const runId = (request.params as { runId?: string }).runId ?? '';
    await deps.devices.getDevice(ownerId, params.id);
    return deps.devices.getTerminalRun(ownerId, runId);
  });

  app.delete('/api/v1/devices/:id/terminal/:runId', protectedRoute(deps.authenticate, strictLimit), async (request) => {
    const { ownerId } = requireAuth(request);
    const params = deviceParamSchema.parse(request.params);
    const runId = (request.params as { runId?: string }).runId ?? '';
    await deps.devices.getDevice(ownerId, params.id);
    return deps.devices.cancelTerminalRun(ownerId, runId, getRequestMeta(request));
  });

  // The device reports the real Termux result here (stdout, stderr, exit code).
  app.post('/api/v1/devices/terminal/:runId/result', async (request) => {
    const device = await deps.devices.authenticateDevice(readDeviceToken(request));
    if (!device) {
      throw unauthorized('invalid_device_token', 'Invalid or revoked device token');
    }
    const runId = (request.params as { runId?: string }).runId ?? '';
    const body = terminalResultBodySchema.parse({ ...(request.body ?? {}), runId });
    return deps.devices.reportTerminalResult(device.ownerId, device.id, body);
  });

  app.post('/api/v1/devices/:id/terminal/actions', protectedRoute(deps.authenticate, strictLimit), async (request, reply) => {
    const { ownerId } = requireAuth(request);
    const params = deviceParamSchema.parse(request.params);
    const body = terminalActionBodySchema.parse(request.body ?? {});
    const run = await deps.devices.queueTerminalAction(ownerId, params.id, body, getRequestMeta(request));
    return reply.status(202).send(run);
  });

  app.post('/api/v1/devices/terminal/:runId/progress', async (request) => {
    const device = await deps.devices.authenticateDevice(readDeviceToken(request));
    if (!device) {
      throw unauthorized('invalid_device_token', 'Invalid or revoked device token');
    }
    const runId = (request.params as { runId?: string }).runId ?? '';
    const body = terminalProgressBodySchema.parse(request.body ?? {});
    return deps.devices.reportTerminalProgress(device.ownerId, device.id, runId, body);
  });

  // ---- SMS: owner-consented sync ---------------------------------------------

  app.get('/api/v1/devices/:id/sms', protectedRoute(deps.authenticate), async (request) => {
    const { ownerId } = requireAuth(request);
    const params = deviceParamSchema.parse(request.params);
    const query = activityQuerySchema.parse(request.query ?? {});
    return { messages: await deps.devices.listSms(ownerId, params.id, query.limit) };
  });

  app.patch('/api/v1/devices/:id/sms', protectedRoute(deps.authenticate, strictLimit), async (request) => {
    const { ownerId } = requireAuth(request);
    const params = deviceParamSchema.parse(request.params);
    const body = smsToggleBodySchema.parse(request.body ?? {});
    return deps.devices.setSmsSync(ownerId, params.id, body.enabled, getRequestMeta(request));
  });

  app.post('/api/v1/devices/sms', async (request) => {
    const device = await deps.devices.authenticateDevice(readDeviceToken(request));
    if (!device) {
      throw unauthorized('invalid_device_token', 'Invalid or revoked device token');
    }
    const body = smsIngestBodySchema.parse(request.body ?? {});
    return deps.devices.ingestSms(device.ownerId, device.id, device.smsEnabled, body);
  });

  app.post('/api/v1/devices/sms/progress', async (request) => {
    const device = await deps.devices.authenticateDevice(readDeviceToken(request));
    if (!device) {
      throw unauthorized('invalid_device_token', 'Invalid or revoked device token');
    }
    const body = smsProgressBodySchema.parse(request.body ?? {});
    return deps.devices.reportSmsProgress(device.ownerId, device.id, body);
  });

  app.get('/api/v1/devices/:id/sms/status', protectedRoute(deps.authenticate), async (request) => {
    const { ownerId } = requireAuth(request);
    const params = deviceParamSchema.parse(request.params);
    return deps.devices.getSmsSyncStatus(ownerId, params.id);
  });

  app.post('/api/v1/devices/:id/sms/sync', protectedRoute(deps.authenticate, strictLimit), async (request, reply) => {
    const { ownerId } = requireAuth(request);
    const params = deviceParamSchema.parse(request.params);
    const body = smsSyncRequestSchema.parse(request.body ?? {});
    const result = await deps.devices.requestSmsSync(ownerId, params.id, body.mode, getRequestMeta(request));
    return reply.status(202).send(result);
  });

  app.get('/api/v1/overview', protectedRoute(deps.authenticate), async (request) => {
    const { ownerId } = requireAuth(request);
    return deps.devices.overview(ownerId);
  });

  app.get('/api/v1/activity', protectedRoute(deps.authenticate), async (request) => {
    const { ownerId } = requireAuth(request);
    const query = activityQuerySchema.parse(request.query ?? {});
    return { events: await deps.devices.listActivity(ownerId, query) };
  });

  app.get('/api/v1/stream', protectedRoute(deps.authenticate, { rateLimit: false }), async (request, reply) => {
    const { ownerId } = requireAuth(request);
    reply.hijack();
    const raw = reply.raw;
    raw.setHeader('Content-Type', 'text/event-stream');
    raw.setHeader('Cache-Control', 'no-store');
    raw.setHeader('Connection', 'keep-alive');
    raw.write(': connected\n\n');
    const unsubscribe = deps.bus.subscribe(ownerId, (event) => {
      raw.write(`event: device-event\ndata: ${JSON.stringify(event)}\n\n`);
    });
    const keepAlive = setInterval(() => {
      try {
        raw.write(': ping\n\n');
      } catch {
        // The client went away; the close handler below cleans up.
      }
    }, 20_000);
    request.raw.on('close', () => {
      clearInterval(keepAlive);
      unsubscribe();
    });
  });
}
