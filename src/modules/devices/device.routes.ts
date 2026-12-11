import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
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
import type { WsConnectionPool } from './ws-connections.js';

export interface DeviceRoutesDeps {
  env: Pick<Env, 'AUTH_RATE_LIMIT_MAX' | 'RATE_LIMIT_WINDOW_SECONDS' | 'COMMAND_EXPIRY_SECONDS'>;
  devices: DeviceService;
  bus: DeviceEventBus;
  authenticate: AuthGuard;
  wsPool: WsConnectionPool;
}

function readDeviceToken(request: FastifyRequest): string {
  const header = request.headers['x-device-token'];
  if (typeof header === 'string' && header.trim()) {
    return header.trim();
  }
  const auth = request.headers['authorization'];
  if (typeof auth === 'string') {
    const match = auth.match(/^Bearer\s+(.+)$/i);
    if (match && match[1]) {
      return match[1].trim();
    }
  }
  return '';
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

  app.patch('/api/v1/devices/:id/paired-executor', protectedRoute(deps.authenticate, strictLimit), async (request) => {
    const { ownerId } = requireAuth(request);
    const params = deviceParamSchema.parse(request.params);
    const body = z.object({ executorDeviceId: z.string().uuid().nullable() }).parse(request.body ?? {});
    return deps.devices.setPairedExecutor(ownerId, params.id, body.executorDeviceId, getRequestMeta(request));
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

  app.post('/api/v1/devices/:id/terminal', { config: strictLimit }, async (request, reply) => {
    // Support both owner JWT and device token auth.
    let ownerId: string;
    const deviceToken = readDeviceToken(request);
    if (deviceToken) {
      const device = await deps.devices.authenticateDevice(deviceToken);
      if (!device) {
        throw unauthorized('invalid_device_token', 'Invalid or revoked device token');
      }
      const deviceInfo = await deps.devices.getDevice(device.ownerId, device.id);
      if (deviceInfo.role !== 'controller' && deviceInfo.role !== 'primary_host') {
        throw unauthorized('device_not_controller', 'Only controller devices can send terminal commands');
      }
      ownerId = device.ownerId;
    } else {
      const auth = requireAuth(request);
      ownerId = auth.ownerId;
    }
    const params = deviceParamSchema.parse(request.params);
    const body = terminalCommandBodySchema.parse(request.body ?? {});
    const run = await deps.devices.queueTerminalCommand(ownerId, params.id, body.command, getRequestMeta(request));
    return reply.status(202).send(run);
  });

  app.get('/api/v1/devices/:id/terminal', async (request) => {
    let ownerId: string;
    const deviceToken = readDeviceToken(request);
    if (deviceToken) {
      const device = await deps.devices.authenticateDevice(deviceToken);
      if (!device) {
        throw unauthorized('invalid_device_token', 'Invalid or revoked device token');
      }
      ownerId = device.ownerId;
    } else {
      const auth = requireAuth(request);
      ownerId = auth.ownerId;
    }
    const params = deviceParamSchema.parse(request.params);
    const query = activityQuerySchema.parse(request.query ?? {});
    return { runs: await deps.devices.listTerminalRuns(ownerId, params.id, query.limit) };
  });

  app.get('/api/v1/devices/:id/terminal/:runId', async (request) => {
    let ownerId: string;
    const deviceToken = readDeviceToken(request);
    if (deviceToken) {
      const device = await deps.devices.authenticateDevice(deviceToken);
      if (!device) {
        throw unauthorized('invalid_device_token', 'Invalid or revoked device token');
      }
      ownerId = device.ownerId;
    } else {
      const auth = requireAuth(request);
      ownerId = auth.ownerId;
    }
    const params = deviceParamSchema.parse(request.params);
    const runId = (request.params as { runId?: string }).runId ?? '';
    await deps.devices.getDevice(ownerId, params.id);
    return deps.devices.getTerminalRun(ownerId, runId);
  });

  app.delete('/api/v1/devices/:id/terminal/:runId', { config: strictLimit }, async (request) => {
    let ownerId: string;
    const deviceToken = readDeviceToken(request);
    if (deviceToken) {
      const device = await deps.devices.authenticateDevice(deviceToken);
      if (!device) {
        throw unauthorized('invalid_device_token', 'Invalid or revoked device token');
      }
      ownerId = device.ownerId;
    } else {
      const auth = requireAuth(request);
      ownerId = auth.ownerId;
    }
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

  // ---- WebSocket: real-time terminal command streaming -----------------------

  // ---- WebSocket: real-time terminal command streaming -----------------------
  // Secure handshake: the device token is NEVER passed in the URL query string.
  // The client opens the socket, then sends { type: 'auth', token } as the first
  // message. The backend authenticates, registers the connection, and replies
  // { type: 'auth_ok' }. All subsequent messages require an authenticated session.

  app.get('/api/v1/devices/:id/terminal/stream', { websocket: true }, async (socket, request) => {
    const params = deviceParamSchema.parse(request.params);
    const deviceIdParam = params.id;

    let authenticated = false;
    let device: { id: string; ownerId: string; deviceUid: string; smsEnabled: boolean } | null = null;
    let deviceInfo: { id: string; role: string; ownerId?: string } | null = null;
    let pingInterval: ReturnType<typeof setInterval> | null = null;

    const authTimeout = setTimeout(() => {
      if (!authenticated) {
        try { socket.close(4001, 'auth_timeout'); } catch { /* ignore */ }
      }
    }, 10_000);

    const cleanup = () => {
      if (pingInterval) { clearInterval(pingInterval); pingInterval = null; }
      clearTimeout(authTimeout);
      if (device) {
        try { deps.wsPool.unregister(device.id); } catch { /* ignore */ }
      }
    };

    socket.on('close', cleanup);
    socket.on('error', cleanup);

    socket.on('message', async (raw: Buffer | string) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(typeof raw === 'string' ? raw : raw.toString());
      } catch {
        socket.send(JSON.stringify({ type: 'error', message: 'invalid_json' }));
        return;
      }

      // ---- Secure authentication handshake ---------------------------------
      if (!authenticated) {
        if (msg.type !== 'auth') {
          socket.send(JSON.stringify({ type: 'error', message: 'auth_required' }));
          return;
        }
        const token = typeof msg.token === 'string' ? msg.token.trim() : '';
        const dev = await deps.devices.authenticateDevice(token);
        if (!dev) {
          socket.send(JSON.stringify({ type: 'error', message: 'invalid_device_token' }));
          socket.close(4001, 'invalid_device_token');
          return;
        }
        // The token is authoritative. The path id is informational; register the
        // connection under the authenticated device's own id.
        const info = await deps.devices.getDevice(dev.ownerId, dev.id).catch(() => null);
        if (!info) {
          socket.send(JSON.stringify({ type: 'error', message: 'device_not_found' }));
          socket.close(4002, 'device_not_found');
          return;
        }

        device = dev;
        deviceInfo = info as { id: string; role: string; ownerId?: string };
        authenticated = true;
        clearTimeout(authTimeout);

        // Register the connection.
        const conn = {
          deviceId: dev.id,
          ownerId: dev.ownerId,
          role: (info as { role: string }).role,
          socket,
          connectedAt: Date.now(),
          lastPongAt: Date.now(),
        };
        deps.wsPool.register(conn);

        // Push any pending terminal runs to a (re)connecting executor.
        if ((info as { role: string }).role === 'primary_host') {
          void deps.devices.listTerminalRuns(dev.ownerId, dev.id, 50).then((runs) => {
            for (const run of runs) {
              if (run.status === 'pending' || run.status === 'dispatched') {
                deps.wsPool.send(dev.id, {
                  type: 'exec_termux',
                  runId: run.id,
                  command: run.command,
                  backendTimestamp: Date.now(),
                  expiresAt: new Date(Date.now() + deps.env.COMMAND_EXPIRY_SECONDS * 1000).toISOString(),
                });
              }
            }
          }).catch(() => { /* ignore */ });
        }

        // Ping/pong keepalive.
        pingInterval = setInterval(() => {
          if (socket.readyState === 1) {
            try {
              socket.send(JSON.stringify({ type: 'ping', timestamp: Date.now() }));
            } catch {
              // Connection may be closing.
            }
          }
        }, 30_000);

        socket.send(JSON.stringify({ type: 'auth_ok', deviceId: dev.id, role: (info as { role: string }).role, timestamp: Date.now() }));
        socket.send(JSON.stringify({ type: 'connected', deviceId: dev.id, role: (info as { role: string }).role, timestamp: Date.now() }));
        return;
      }

      const dev = device!;
      const info = deviceInfo!;

      // Handle pong.
      if (msg.type === 'pong') {
        const c = deps.wsPool.get(dev.id);
        if (c) c.lastPongAt = Date.now();
        return;
      }

      // Handle command from controller.
      if (msg.type === 'command' && info.role === 'controller') {
        let targetDeviceId = typeof msg.targetDeviceId === 'string' ? msg.targetDeviceId : deviceIdParam;
        // Explicit pairing: a controller targets its paired executor, not an arbitrary device.
        if (info.role === 'controller') {
          const paired = await deps.devices.getPairedExecutorId(dev.ownerId, dev.id);
          if (paired) {
            targetDeviceId = paired;
          }
        }
        const command = typeof msg.command === 'string' ? msg.command.trim() : '';
        const clientTimestamp = typeof msg.clientTimestamp === 'number' ? msg.clientTimestamp : Date.now();
        const requestId = typeof msg.requestId === 'string' ? msg.requestId : `req-${Date.now()}`;
        const backendReceiveTs = Date.now();

        if (command.length === 0 || command.length > 2000) {
          socket.send(JSON.stringify({ type: 'error', requestId, message: 'invalid_command' }));
          return;
        }

        try {
          const run = await deps.devices.queueTerminalCommand(dev.ownerId, targetDeviceId, command, {
            ipAddress: null,
            userAgent: 'websocket-controller',
          });

          const backendPushTs = Date.now();
          // Push the command to the executor if connected.
          const expiresAt = new Date(backendPushTs + deps.env.COMMAND_EXPIRY_SECONDS * 1000).toISOString();
          const pushed = deps.wsPool.send(targetDeviceId, {
            type: 'exec_termux',
            runId: run.id,
            command,
            backendTimestamp: backendPushTs,
            expiresAt,
          });

          socket.send(JSON.stringify({
            type: 'queued',
            runId: run.id,
            requestId,
            status: run.status,
            pushed,
            timestamp: Date.now(),
            timings: {
              submissionMs: backendReceiveTs - clientTimestamp,
              queueMs: backendPushTs - backendReceiveTs,
            },
          }));
        } catch (err: unknown) {
          const errMsg = err instanceof Error ? err.message : 'queue_failed';
          socket.send(JSON.stringify({
            type: 'error',
            requestId,
            message: errMsg,
            code: 'unknown',
          }));
        }
        return;
      }

      // Handle result from executor.
      if (msg.type === 'result' && (info.role === 'primary_host' || info.role === 'managed_device')) {
        const runId = typeof msg.runId === 'string' ? msg.runId : '';
        if (!runId) {
          socket.send(JSON.stringify({ type: 'error', message: 'missing_runId' }));
          return;
        }

        try {
          const status = typeof msg.status === 'string' ? msg.status : 'completed';
          const stdout = typeof msg.stdout === 'string' ? msg.stdout : null;
          const stderr = typeof msg.stderr === 'string' ? msg.stderr : null;
          const exitCode = typeof msg.exitCode === 'number' ? msg.exitCode : null;
          const errorMessage = typeof msg.errorMessage === 'string' ? msg.errorMessage : null;
          const startedAt = typeof msg.startedAt === 'number' || typeof msg.startedAt === 'string' ? new Date(msg.startedAt as string | number).toISOString() : undefined;
          const completedAt = typeof msg.completedAt === 'number' || typeof msg.completedAt === 'string' ? new Date(msg.completedAt as string | number).toISOString() : undefined;
          const result = await deps.devices.reportTerminalResult(dev.ownerId, dev.id, {
            runId,
            status: status as 'running' | 'completed' | 'failed',
            stdout: stdout ?? undefined,
            stderr: stderr ?? undefined,
            exitCode: exitCode ?? undefined,
            errorMessage: errorMessage ?? undefined,
            startedAt,
            completedAt,
          });

          const backendReceiveResultTs = Date.now();
          const executorReceivedAt = typeof msg.executorReceivedAt === 'number' ? msg.executorReceivedAt : null;
          const backendTimestamp = typeof msg.backendTimestamp === 'number' ? msg.backendTimestamp : null;
          const deliveryMs = (executorReceivedAt !== null && backendTimestamp !== null) ? executorReceivedAt - backendTimestamp : null;
          const executionMs = (typeof msg.startedAt === 'number' && typeof msg.completedAt === 'number') ? msg.completedAt - msg.startedAt : null;
          const resultDeliveryMs = (typeof msg.completedAt === 'number') ? backendReceiveResultTs - msg.completedAt : null;

          // Relay result to the controller if connected.
          const controllers = deps.wsPool.getByOwner(dev.ownerId).filter((c) => c.role === 'controller');
          for (const ctrl of controllers) {
            deps.wsPool.send(ctrl.deviceId, {
              type: 'result',
              runId,
              status: result.status,
              exitCode: result.exitCode,
              stdout: result.stdout,
              stderr: result.stderr,
              errorMessage: result.errorMessage,
              backendReceiveResultTs,
              timings: {
                executionMs,
                deliveryMs,
                resultDeliveryMs,
              },
            });
          }

          socket.send(JSON.stringify({ type: 'ack', runId }));
        } catch (err: unknown) {
          const errMsg = err instanceof Error ? err.message : 'result_failed';
          socket.send(JSON.stringify({ type: 'error', runId, message: errMsg }));
        }
        return;
      }

      // Handle stdout/stderr chunks from executor.
      if ((msg.type === 'stdout' || msg.type === 'stderr') && (info.role === 'primary_host' || info.role === 'managed_device')) {
        const runId = typeof msg.runId === 'string' ? msg.runId : '';
        const chunk = typeof msg.chunk === 'string' ? msg.chunk : '';
        if (!runId || !chunk) return;

        const controllers = deps.wsPool.getByOwner(dev.ownerId).filter((c) => c.role === 'controller');
        for (const ctrl of controllers) {
          deps.wsPool.send(ctrl.deviceId, { type: msg.type, runId, chunk });
        }
        return;
      }

      socket.send(JSON.stringify({ type: 'error', message: 'unknown_message_type' }));
    });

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
