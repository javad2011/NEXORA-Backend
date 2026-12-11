import {
  bigint,
  bigserial,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

export const owners = pgTable('owners', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  totpEnabled: boolean('totp_enabled').notNull().default(false),
  totpSecretEnc: text('totp_secret_enc'),
  totpPendingSecretEnc: text('totp_pending_secret_enc'),
  totpLastUsedStep: bigint('totp_last_used_step', { mode: 'number' }),
  failedLoginCount: integer('failed_login_count').notNull().default(0),
  lockedUntil: timestamp('locked_until', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const refreshTokens = pgTable(
  'refresh_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => owners.id, { onDelete: 'cascade' }),
    familyId: uuid('family_id').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    userAgent: text('user_agent'),
    ipAddress: text('ip_address'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (table) => [
    index('refresh_tokens_owner_id_idx').on(table.ownerId),
    index('refresh_tokens_family_id_idx').on(table.familyId),
  ],
);

export const totpRecoveryCodes = pgTable(
  'totp_recovery_codes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => owners.id, { onDelete: 'cascade' }),
    codeHash: text('code_hash').notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('totp_recovery_codes_owner_code_idx').on(table.ownerId, table.codeHash)],
);

export const bootstrapState = pgTable('bootstrap_state', {
  id: integer('id').primaryKey().default(1),
  ownerId: uuid('owner_id').references(() => owners.id, { onDelete: 'set null' }),
  completedAt: timestamp('completed_at', { withTimezone: true }).notNull().defaultNow(),
});

export const devices = pgTable(
  'devices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => owners.id, { onDelete: 'cascade' }),
    deviceUid: text('device_uid').notNull(),
    name: text('name').notNull(),
    platform: text('platform').notNull().default('unknown'),
    status: text('status').notNull().default('active'),
    role: text('role').notNull().default('managed_device'),
    roleUpdatedAt: timestamp('role_updated_at', { withTimezone: true }),
    roleUpdatedBy: text('role_updated_by'),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    pairedExecutorId: uuid('paired_executor_id').references((): any => devices.id, { onDelete: 'set null' }),
    credentialHash: text('credential_hash'),
    manufacturer: text('manufacturer'),
    model: text('model'),
    osVersion: text('os_version'),
    appVersion: text('app_version'),
    batteryLevel: integer('battery_level'),
    charging: boolean('charging'),
    networkAvailable: boolean('network_available'),
    networkType: text('network_type'),
    pingMs: integer('ping_ms'),
    reconnectionAttempts: integer('reconnection_attempts').notNull().default(0),
    simInfo: jsonb('sim_info').$type<Record<string, unknown>>().notNull().default({}),
    flashlightOn: boolean('flashlight_on'),
    bluetoothEnabled: boolean('bluetooth_enabled'),
    wifiEnabled: boolean('wifi_enabled'),
    mobileDataEnabled: boolean('mobile_data_enabled'),
    hotspotEnabled: boolean('hotspot_enabled'),
    internetAvailable: boolean('internet_available'),
    wifiSignalDbm: integer('wifi_signal_dbm'),
    cellularSignalDbm: integer('cellular_signal_dbm'),
    serviceRunning: boolean('service_running'),
    termuxInstalled: boolean('termux_installed'),
    termuxApiInstalled: boolean('termux_api_installed'),
    termuxBridgeReady: boolean('termux_bridge_ready'),
    termuxVersion: text('termux_version'),
    termuxStatus: jsonb('termux_status').$type<Record<string, unknown>>().notNull().default({}),
    permissions: jsonb('permissions').$type<Record<string, unknown>>().notNull().default({}),
    installedApps: jsonb('installed_apps').$type<unknown[]>().notNull().default([]),
    appsReportedAt: timestamp('apps_reported_at', { withTimezone: true }),
    smsEnabled: boolean('sms_enabled').notNull().default(false),
    smsPermission: boolean('sms_permission').notNull().default(false),
    smsLastSyncedAt: timestamp('sms_last_synced_at', { withTimezone: true }),
    smsSyncStatus: text('sms_sync_status').notNull().default('idle'),
    smsSyncTotal: integer('sms_sync_total').notNull().default(0),
    smsSyncedCount: integer('sms_synced_count').notNull().default(0),
    smsOtpFiltered: integer('sms_otp_filtered').notNull().default(0),
    smsSyncError: text('sms_sync_error'),
    smsSyncStartedAt: timestamp('sms_sync_started_at', { withTimezone: true }),
    smsSyncCompletedAt: timestamp('sms_sync_completed_at', { withTimezone: true }),
    flashlightUpdatedAt: timestamp('flashlight_updated_at', { withTimezone: true }),
    presence: text('presence').notNull().default('offline'),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
    pairedAt: timestamp('paired_at', { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('devices_owner_device_uid_idx').on(table.ownerId, table.deviceUid),
    index('devices_owner_id_idx').on(table.ownerId),
  ],
);

export const devicePairings = pgTable(
  'device_pairings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => owners.id, { onDelete: 'cascade' }),
    codeHash: text('code_hash').notNull().unique(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('device_pairings_owner_id_idx').on(table.ownerId)],
);

export const deviceEvents = pgTable(
  'device_events',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => owners.id, { onDelete: 'cascade' }),
    deviceId: uuid('device_id')
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    type: text('type').notNull(),
    message: text('message').notNull(),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('device_events_owner_created_idx').on(table.ownerId, table.createdAt),
    index('device_events_device_created_idx').on(table.deviceId, table.createdAt),
  ],
);

export const deviceCommands = pgTable(
  'device_commands',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => owners.id, { onDelete: 'cascade' }),
    deviceId: uuid('device_id')
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    type: text('type').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
    status: text('status').notNull().default('pending'),
    result: jsonb('result').$type<Record<string, unknown> | null>(),
    errorMessage: text('error_message'),
    requestedBy: text('requested_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    dispatchedAt: timestamp('dispatched_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (table) => [
    index('device_commands_owner_created_idx').on(table.ownerId, table.createdAt),
    index('device_commands_device_status_idx').on(table.deviceId, table.status),
  ],
);

export const smsMessages = pgTable(
  'sms_messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => owners.id, { onDelete: 'cascade' }),
    deviceId: uuid('device_id')
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    deviceMessageId: text('device_message_id').notNull(),
    senderEnc: text('sender_enc').notNull(),
    bodyEnc: text('body_enc').notNull(),
    direction: text('direction').notNull().default('inbox'),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('sms_messages_device_message_idx').on(table.deviceId, table.deviceMessageId),
    index('sms_messages_owner_received_idx').on(table.ownerId, table.receivedAt),
  ],
);

export const terminalRuns = pgTable(
  'terminal_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => owners.id, { onDelete: 'cascade' }),
    deviceId: uuid('device_id')
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    commandId: uuid('command_id'),
    command: text('command').notNull(),
    action: text('action').notNull().default('command'),
    destination: text('destination'),
    bytesTotal: bigint('bytes_total', { mode: 'number' }),
    bytesDownloaded: bigint('bytes_downloaded', { mode: 'number' }),
    progressPercent: integer('progress_percent'),
    status: text('status').notNull().default('pending'),
    exitCode: integer('exit_code'),
    stdout: text('stdout'),
    stderr: text('stderr'),
    errorMessage: text('error_message'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (table) => [index('terminal_runs_device_created_idx').on(table.deviceId, table.createdAt)],
);

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    ownerId: uuid('owner_id').references(() => owners.id, { onDelete: 'set null' }),
    action: text('action').notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('audit_logs_owner_id_idx').on(table.ownerId),
    index('audit_logs_created_at_idx').on(table.createdAt),
  ],
);
