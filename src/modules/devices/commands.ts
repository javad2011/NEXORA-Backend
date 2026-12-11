import { z } from 'zod';
import { badRequest } from '../../shared/errors.js';

/**
 * Command types the NEXORA website can queue for a paired Android device.
 * Every one of these maps to a real Android operation on the device. Nothing is
 * simulated: when Android blocks an operation, the device reports the blocker in
 * the command result and the dashboard shows that text.
 */
export const COMMAND_TYPES = [
  'request_service_start',
  'request_service_stop',
  'request_connection_recovery',
  'refresh_status',
  'get_sim_info',
  'get_device_state',
  'set_flashlight',
  'get_network_state',
  'open_network_settings',
  'list_apps',
  'check_termux',
  'exec_termux',
  'request_termux_setup',
  'request_sms_permission',
  'set_sms_sync',
  'sync_sms',
] as const;

export type CommandType = (typeof COMMAND_TYPES)[number];

const emptyPayload = z.object({}).strict();

const networkPanelSchema = z.enum(['wifi', 'internet', 'hotspot', 'bluetooth', 'location', 'app']);

const payloadSchemas: Record<CommandType, z.ZodType<Record<string, unknown>>> = {
  request_service_start: emptyPayload,
  request_service_stop: emptyPayload,
  request_connection_recovery: emptyPayload,
  refresh_status: emptyPayload,
  get_sim_info: emptyPayload,
  get_device_state: emptyPayload,
  get_network_state: emptyPayload,
  list_apps: emptyPayload,
  check_termux: emptyPayload,
  request_termux_setup: emptyPayload,
  request_sms_permission: emptyPayload,
  sync_sms: z.object({ mode: z.enum(['full', 'incremental']).optional() }).strict().default({}),
  set_flashlight: z
    .object({
      on: z.boolean(),
    })
    .strict(),
  open_network_settings: z
    .object({
      panel: networkPanelSchema,
    })
    .strict(),
  set_sms_sync: z
    .object({
      enabled: z.boolean(),
    })
    .strict(),
  exec_termux: z
    .object({
      command: z.string().min(1).max(2000),
      runId: z.string().uuid().optional(),
      action: z.string().trim().max(40).optional(),
      destination: z.string().trim().max(400).nullable().optional(),
      expiresAt: z.string().trim().max(64).optional(),
    })
    .strict(),
};

export function isCommandType(value: string): value is CommandType {
  return (COMMAND_TYPES as readonly string[]).includes(value);
}

/**
 * Validates the payload for a command type and returns the parsed payload.
 * A payload that does not belong to the command type is rejected, so the website
 * cannot smuggle extra fields (for example a different shell command) into a
 * harmless command.
 */
export function parseCommandPayload(type: string, payload: Record<string, unknown>): Record<string, unknown> {
  if (!isCommandType(type)) {
    throw badRequest('invalid_command_type', 'Command type is not allowed');
  }
  const schema = payloadSchemas[type];
  const result = schema.safeParse(payload);
  if (!result.success) {
    throw badRequest('invalid_command_payload', `Invalid payload for ${type}: ${result.error.issues[0]?.message ?? 'bad payload'}`);
  }
  const parsed = result.data as Record<string, unknown>;
  if (type === 'exec_termux') {
    const raw = parsed.command;
    if (typeof raw !== 'string' || raw.trim().length === 0) {
      throw badRequest('invalid_command_payload', 'The terminal command is empty');
    }
    if (raw.includes('\u0000')) {
      throw badRequest('invalid_command_payload', 'The terminal command contains a null byte');
    }
    parsed.command = raw.trim();
  }
  return parsed;
}

/** Text shown on the website for a queued command. */
export function describeCommand(type: string): string {
  switch (type) {
    case 'set_flashlight':
      return 'Flashlight';
    case 'exec_termux':
      return 'Termux command';
    case 'sync_sms':
      return 'SMS sync';
    case 'list_apps':
      return 'Installed apps';
    case 'check_termux':
      return 'Termux check';
    default:
      return type;
  }
}
