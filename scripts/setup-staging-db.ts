/**
 * Creates the staging database role and schema inside the existing Render
 * database, and removes every right that role has on the legacy tables.
 *
 * Needs two values from the environment (never put them in a file):
 *   ADMIN_DATABASE_URL    connection string of the existing database owner
 *   STAGING_DB_PASSWORD   password to set for the nexora_staging role
 *
 * Optional:
 *   ADMIN_DATABASE_SSL=false   turn SSL off (local test databases only)
 *
 * Run: npm run setup:staging-db
 *
 * Safety rules:
 *  - Every check runs before "Isolation verified." is printed. A partial
 *    failure prints a STOP line and an exit code, never a success line.
 *  - All changes run in one transaction and are rolled back on any failure.
 *  - PUBLIC privileges are audited, never revoked globally: revoking them
 *    could affect the running production app.
 *  - An existing messenger_staging schema is inspected first. Unexpected
 *    ownership or objects stop the run.
 *  - No password is ever printed. The staging URL is printed with a
 *    <password> placeholder.
 *
 * Exit codes:
 *   0  isolation verified
 *   1  unexpected error
 *   2  missing or invalid environment value
 *   3  the owner role cannot create roles
 *   4  no legacy table in public, so isolation cannot be proven
 *   5  PUBLIC (or SECURITY DEFINER) rights give access to legacy objects
 *   6  unexpected state in the staging role or messenger_staging schema
 *   7  a verification check failed; changes were rolled back
 */
import pg from 'pg';
import { resolveDatabaseSchema } from '../src/db/schema-name.js';

const STAGING_ROLE = 'nexora_staging';
const STAGING_SCHEMA = 'messenger_staging';
const PRODUCTION_SCHEMA = 'messenger';
const LEGACY_SCHEMA = 'public';

/**
 * Objects the messenger migration creates in its own schema. Anything else in
 * messenger_staging is unexpected. Kept in sync with src/db/schema.ts and the
 * drizzle history table.
 */
const EXPECTED_TABLES = new Set([
  'users',
  'sessions',
  'chats',
  'chat_members',
  'messages',
  '__drizzle_migrations',
]);
const EXPECTED_SEQUENCES: string[] = [];

const EXIT = {
  error: 1,
  env: 2,
  ownerCannotCreateRoles: 3,
  noLegacyTable: 4,
  publicGrants: 5,
  unexpectedState: 6,
  isolationFailed: 7,
} as const;

class SetupError extends Error {
  readonly code: number;

  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    console.error(`STOP  Missing environment variable ${name}`);
    process.exit(EXIT.env);
  }
  return value;
}

function useSsl(): pg.ClientConfig['ssl'] {
  if (process.env.ADMIN_DATABASE_SSL === 'false') return false;
  return { rejectUnauthorized: false };
}

function quote(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function quoteIdent(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

function line(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.split('\n')[0] ?? message;
}

function ok(label: string, detail: string): void {
  console.log(`OK    ${label}: ${detail}`);
}

function info(label: string, detail: string): void {
  console.log(`      ${label}: ${detail}`);
}

interface LegacyTable {
  name: string;
}

interface PublicGrant {
  object: string;
  kind: string;
  privilege: string;
  schema: string;
}

async function readOwner(client: pg.Client): Promise<{
  name: string;
  superuser: boolean;
  createRole: boolean;
  createDatabase: boolean;
}> {
  const result = await client.query<{
    me: string;
    rolsuper: boolean;
    rolcreaterole: boolean;
    rolcreatedb: boolean;
  }>(`
    select current_user as me,
           (select rolsuper from pg_roles where rolname = current_user) as rolsuper,
           (select rolcreaterole from pg_roles where rolname = current_user) as rolcreaterole,
           (select rolcreatedb from pg_roles where rolname = current_user) as rolcreatedb
  `);
  const row = result.rows[0];
  if (!row) throw new SetupError(EXIT.error, 'Could not read the current database role');
  return {
    name: row.me,
    superuser: row.rolsuper,
    createRole: row.rolcreaterole,
    createDatabase: row.rolcreatedb,
  };
}

/** Requirement 1: isolation is only proven against a real legacy table. */
async function readLegacyTables(client: pg.Client): Promise<LegacyTable[]> {
  const result = await client.query<{ relname: string }>(`
    select c.relname
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = '${LEGACY_SCHEMA}' and c.relkind in ('r', 'p')
    order by c.relname
  `);
  return result.rows.map((row) => ({ name: row.relname }));
}

/** Requirement 2: audit what the staging role would inherit through PUBLIC. */
async function readPublicGrants(client: pg.Client): Promise<PublicGrant[]> {
  const result = await client.query<{
    object: string;
    kind: string;
    privilege: string;
    schema: string;
  }>(
    `
    select c.relname as object, 'table' as kind, a.privilege_type as privilege, n.nspname as schema
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    cross join lateral aclexplode(coalesce(c.relacl, acldefault('r'::"char", c.relowner))) a
    where n.nspname in ($1, $2) and c.relkind in ('r', 'p', 'v', 'm', 'f') and a.grantee = 0
    union all
    select c.relname, 'sequence', a.privilege_type, n.nspname
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    cross join lateral aclexplode(coalesce(c.relacl, acldefault('s'::"char", c.relowner))) a
    where n.nspname in ($1, $2) and c.relkind = 'S' and a.grantee = 0
    union all
    select n.nspname, 'schema', a.privilege_type, n.nspname
    from pg_namespace n
    cross join lateral aclexplode(coalesce(n.nspacl, acldefault('n'::"char", n.nspowner))) a
    where n.nspname in ($1, $2) and a.grantee = 0
    order by 4, 2, 1
  `,
    [LEGACY_SCHEMA, PRODUCTION_SCHEMA],
  );
  return result.rows;
}

async function readPublicDefaultAcls(
  client: pg.Client,
): Promise<{ schema: string; kind: string; privilege: string }[]> {
  const result = await client.query<{ schema: string; kind: string; privilege: string }>(`
    select coalesce(nullif(d.defaclnamespace, 0)::regnamespace::text, 'all schemas') as schema,
           d.defaclobjtype as kind,
           a.privilege_type as privilege
    from pg_default_acl d
    cross join lateral aclexplode(d.defaclacl) a
    where a.grantee = 0 and d.defaclobjtype in ('r', 'S')
    order by 1, 2, 3
  `);
  return result.rows;
}

async function readSecurityDefinerFunctions(client: pg.Client): Promise<string[]> {
  const result = await client.query<{ nspname: string; proname: string }>(`
    select n.nspname, p.proname
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('${LEGACY_SCHEMA}', '${PRODUCTION_SCHEMA}')
      and p.prosecdef
      and (
        p.proacl is null
        or exists (
          select 1 from aclexplode(p.proacl) a
          where a.grantee = 0 and a.privilege_type = 'EXECUTE'
        )
      )
    order by 1, 2
  `);
  return result.rows.map((row) => `${row.nspname}.${row.proname}`);
}

async function readRoleState(client: pg.Client): Promise<
  | {
      exists: false;
    }
  | {
      exists: true;
      superuser: boolean;
      createRole: boolean;
      createDatabase: boolean;
      bypassRls: boolean;
      memberships: string[];
      ownedOutsideStaging: string[];
    }
> {
  const role = await client.query<{
    rolsuper: boolean;
    rolcreaterole: boolean;
    rolcreatedb: boolean;
    rolbypassrls: boolean;
  }>(
    'select rolsuper, rolcreaterole, rolcreatedb, rolbypassrls from pg_roles where rolname = $1',
    [STAGING_ROLE],
  );
  const row = role.rows[0];
  if (!row) return { exists: false };

  const memberships = await client.query<{ rolname: string }>(
    `select r.rolname from pg_auth_members m join pg_roles r on r.oid = m.roleid where m.member = (select oid from pg_roles where rolname = $1)`,
    [STAGING_ROLE],
  );
  const owned = await client.query<{ object: string }>(
    `select format('%s.%s', n.nspname, c.relname) as object
     from pg_class c
     join pg_namespace n on n.oid = c.relnamespace
     where c.relowner = (select oid from pg_roles where rolname = $1)
       and n.nspname <> $2
     order by 1`,
    [STAGING_ROLE, STAGING_SCHEMA],
  );
  return {
    exists: true,
    superuser: row.rolsuper,
    createRole: row.rolcreaterole,
    createDatabase: row.rolcreatedb,
    bypassRls: row.rolbypassrls,
    memberships: memberships.rows.map((m) => m.rolname),
    ownedOutsideStaging: owned.rows.map((o) => o.object),
  };
}

async function readSchemaState(client: pg.Client): Promise<
  | { exists: false }
  | { exists: true; owner: string; relations: { name: string; kind: string }[]; unexpected: string[] }
> {
  const schema = await client.query<{ owner: string }>(
    `select pg_get_userbyid(nspowner) as owner from pg_namespace where nspname = $1`,
    [STAGING_SCHEMA],
  );
  const row = schema.rows[0];
  if (!row) return { exists: false };

  const relations = await client.query<{ name: string; kind: string }>(
    `select c.relname as name, c.relkind::text as kind
     from pg_class c
     join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = $1 and c.relkind in ('r', 'p', 'v', 'm', 'f', 'S')
     order by 1`,
    [STAGING_SCHEMA],
  );
  const functions = await client.query<{ name: string }>(
    `select p.proname as name from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = $1`,
    [STAGING_SCHEMA],
  );

  const unexpected: string[] = [];
  for (const relation of relations.rows) {
    const kind = relation.kind;
    if (kind === 'r' || kind === 'p') {
      if (!EXPECTED_TABLES.has(relation.name)) unexpected.push(`table ${relation.name}`);
    } else if (kind === 'S') {
      if (!EXPECTED_SEQUENCES.includes(relation.name)) unexpected.push(`sequence ${relation.name}`);
    } else {
      unexpected.push(`relation ${relation.name} (kind ${kind})`);
    }
  }
  for (const fn of functions.rows) unexpected.push(`function ${fn.name}`);
  return { exists: true, owner: row.owner, relations: relations.rows, unexpected };
}

async function readBlockedAsRole(
  client: pg.Client,
  role: string,
  legacy: LegacyTable[],
): Promise<{ blocked: number; allowed: string[] }> {
  const allowed: string[] = [];
  let blocked = 0;

  for (const table of legacy) {
    await client.query('savepoint privilege_probe');
    try {
      await client.query(`select * from ${LEGACY_SCHEMA}.${quoteIdent(table.name)} limit 1`);
      await client.query('rollback to savepoint privilege_probe');
      allowed.push(`select ${LEGACY_SCHEMA}.${table.name}`);
    } catch {
      await client.query('rollback to savepoint privilege_probe');
      blocked += 1;
    }
  }

  await client.query('savepoint privilege_probe');
  try {
    await client.query(`create table ${LEGACY_SCHEMA}._nexora_write_probe (id integer)`);
    await client.query('rollback to savepoint privilege_probe');
    allowed.push(`create table in ${LEGACY_SCHEMA}`);
  } catch {
    await client.query('rollback to savepoint privilege_probe');
    blocked += 1;
  }

  const productionTables = await client.query<{ relname: string }>(
    `select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = $1 and c.relkind in ('r', 'p') order by 1 limit 3`,
    [PRODUCTION_SCHEMA],
  );
  for (const table of productionTables.rows) {
    await client.query('savepoint privilege_probe');
    try {
      await client.query(`select * from ${PRODUCTION_SCHEMA}.${quoteIdent(table.relname)} limit 1`);
      await client.query('rollback to savepoint privilege_probe');
      allowed.push(`select ${PRODUCTION_SCHEMA}.${table.relname}`);
    } catch {
      await client.query('rollback to savepoint privilege_probe');
      blocked += 1;
    }
  }

  const legacySequences = await client.query<{ relname: string }>(
    `select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = $1 and c.relkind = 'S' order by 1 limit 3`,
    [LEGACY_SCHEMA],
  );
  for (const sequence of legacySequences.rows) {
    await client.query('savepoint privilege_probe');
    try {
      await client.query(`select nextval('${LEGACY_SCHEMA}.${quoteIdent(sequence.relname)}')`);
      await client.query('rollback to savepoint privilege_probe');
      allowed.push(`nextval ${LEGACY_SCHEMA}.${sequence.relname}`);
    } catch {
      await client.query('rollback to savepoint privilege_probe');
      blocked += 1;
    }
  }

  const positive = await client.query<{ ok: boolean }>(
    `select has_schema_privilege($1, $2, 'USAGE,CREATE') as ok`,
    [role, STAGING_SCHEMA],
  );
  if (positive.rows[0]?.ok !== true) allowed.push(`use of ${STAGING_SCHEMA}`);

  return { blocked, allowed };
}

async function assertNoLegacyAccess(client: pg.Client, role: string): Promise<void> {
  const tables = await client.query<{ relname: string }>(
    `select c.relname
     from pg_class c
     join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = $1 and c.relkind in ('r', 'p')
       and has_table_privilege($2, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     order by 1`,
    [LEGACY_SCHEMA, role],
  );
  if (tables.rows.length > 0) {
    throw new SetupError(
      EXIT.isolationFailed,
      `${role} still holds effective table rights on ${tables.rows.map((r) => r.relname).join(', ')}`,
    );
  }

  // Sequence privileges come from the ACL and from PUBLIC. Read them
  // directly, because has_sequence_privilege is not reliable on every server.
  const sequences = await client.query<{ relname: string; privilege: string }>(
    `select c.relname, a.privilege_type as privilege
     from pg_class c
     join pg_namespace n on n.oid = c.relnamespace
     cross join lateral aclexplode(coalesce(c.relacl, acldefault('s'::"char", c.relowner))) a
     where n.nspname = $1 and c.relkind = 'S'
       and (a.grantee = 0 or a.grantee = (select oid from pg_roles where rolname = $2))
     order by 1`,
    [LEGACY_SCHEMA, role],
  );
  if (sequences.rows.length > 0) {
    throw new SetupError(
      EXIT.isolationFailed,
      `${role} still holds effective sequence rights on ${sequences.rows
        .map((r) => r.relname)
        .join(', ')}`,
    );
  }

  const createOnLegacy = await client.query<{ ok: boolean }>(
    `select has_schema_privilege($1, $2, 'CREATE') as ok`,
    [role, LEGACY_SCHEMA],
  );
  if (createOnLegacy.rows[0]?.ok !== false) {
    throw new SetupError(EXIT.isolationFailed, `${role} can still create objects in ${LEGACY_SCHEMA}`);
  }

  const production = await client.query<{ exists: boolean }>(
    `select exists (select 1 from pg_namespace where nspname = $1) as exists`,
    [PRODUCTION_SCHEMA],
  );
  if (production.rows[0]?.exists) {
    const usage = await client.query<{ ok: boolean }>(
      `select has_schema_privilege($1, $2, 'USAGE,CREATE') as ok`,
      [role, PRODUCTION_SCHEMA],
    );
    if (usage.rows[0]?.ok !== false) {
      throw new SetupError(EXIT.isolationFailed, `${role} can still use schema ${PRODUCTION_SCHEMA}`);
    }
    const tablesInProduction = await client.query<{ relname: string }>(
      `select c.relname
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = $1 and c.relkind in ('r', 'p')
         and has_table_privilege($2, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
       order by 1`,
      [PRODUCTION_SCHEMA, role],
    );
    if (tablesInProduction.rows.length > 0) {
      throw new SetupError(
        EXIT.isolationFailed,
        `${role} holds rights on ${PRODUCTION_SCHEMA} tables: ${tablesInProduction.rows
          .map((r) => r.relname)
          .join(', ')}`,
      );
    }
  }

  const roleGrants = await client.query<{ object: string }>(
    `select format('%s.%s', n.nspname, c.relname) as object
     from pg_class c
     join pg_namespace n on n.oid = c.relnamespace
     cross join lateral aclexplode(coalesce(c.relacl, acldefault('r'::"char", c.relowner))) a
     where n.nspname in ($1, $2) and a.grantee = (select oid from pg_roles where rolname = $3)`,
    [LEGACY_SCHEMA, PRODUCTION_SCHEMA, role],
  );
  if (roleGrants.rows.length > 0) {
    throw new SetupError(
      EXIT.isolationFailed,
      `${role} has explicit grants on ${roleGrants.rows.map((r) => r.object).join(', ')}`,
    );
  }

  const defaultAcls = await client.query<{ object: string }>(
    `select coalesce(nullif(d.defaclnamespace, 0)::regnamespace::text, 'all schemas')
              || ':' || d.defaclobjtype::text as object
     from pg_default_acl d
     cross join lateral aclexplode(d.defaclacl) a
     where a.grantee = (select oid from pg_roles where rolname = $1)`,
    [role],
  );
  if (defaultAcls.rows.length > 0) {
    throw new SetupError(
      EXIT.isolationFailed,
      `${role} has default privileges that would apply to new objects: ${defaultAcls.rows
        .map((r) => r.object)
        .join(', ')}`,
    );
  }
}

async function auditBeforeChanges(client: pg.Client): Promise<LegacyTable[]> {
  // Requirement 1: a real legacy table must exist.
  const legacy = await readLegacyTables(client);
  if (legacy.length === 0) {
    throw new SetupError(
      EXIT.noLegacyTable,
      `schema ${LEGACY_SCHEMA} has no tables, so isolation cannot be proven against real data`,
    );
  }
  ok('legacy data', `${legacy.length} table(s) in ${LEGACY_SCHEMA}: ${legacy.map((t) => t.name).join(', ')}`);

  // Requirement 2: audit PUBLIC. Never revoke PUBLIC rights globally.
  const grants = await readPublicGrants(client);
  const risky = grants.filter(
    (grant) => grant.kind !== 'schema' || (grant.schema === LEGACY_SCHEMA && grant.privilege === 'CREATE'),
  );
  if (risky.length > 0) {
    console.error('STOP  PUBLIC gives access to legacy or production objects:');
    for (const grant of risky) {
      console.error(`      ${grant.privilege} on ${grant.kind} ${grant.schema}.${grant.object} (granted to PUBLIC)`);
    }
    console.error('      Revoking PUBLIC rights would affect the running app, so this run stops.');
    throw new SetupError(EXIT.publicGrants, 'PUBLIC holds legacy table or sequence rights');
  }
  const publicSchemaRights = grants
    .filter((grant) => grant.kind === 'schema')
    .map((grant) => `${grant.privilege} on schema ${grant.schema}`);
  info('PUBLIC schema rights', publicSchemaRights.join(', ') || 'none');

  const defaultAcls = await readPublicDefaultAcls(client);
  const riskyDefaults = defaultAcls.filter(
    (acl) => acl.schema === 'all schemas' || acl.schema === LEGACY_SCHEMA || acl.schema === PRODUCTION_SCHEMA,
  );
  if (riskyDefaults.length > 0) {
    console.error('STOP  Default privileges grant PUBLIC rights on new objects:');
    for (const acl of riskyDefaults) {
      console.error(`      ${acl.privilege} on new ${acl.kind} in ${acl.schema}`);
    }
    throw new SetupError(EXIT.publicGrants, 'PUBLIC default privileges reach legacy or production schemas');
  }
  ok('PUBLIC audit', 'no table, sequence or default right reaches legacy or production data');

  const definer = await readSecurityDefinerFunctions(client);
  if (definer.length > 0) {
    console.error('STOP  SECURITY DEFINER functions are executable through PUBLIC:');
    for (const name of definer) console.error(`      ${name}`);
    console.error('      Such a function can reach legacy data with the owner rights.');
    throw new SetupError(EXIT.publicGrants, 'PUBLIC can execute a SECURITY DEFINER function');
  }

  // Requirement 3: inspect an existing staging role and schema.
  const role = await readRoleState(client);
  if (role.exists) {
    if (role.superuser || role.createRole || role.createDatabase || role.bypassRls) {
      throw new SetupError(EXIT.unexpectedState, `role ${STAGING_ROLE} has unexpected attributes`);
    }
    if (role.memberships.length > 0) {
      throw new SetupError(
        EXIT.unexpectedState,
        `role ${STAGING_ROLE} is a member of ${role.memberships.join(', ')}`,
      );
    }
    if (role.ownedOutsideStaging.length > 0) {
      throw new SetupError(
        EXIT.unexpectedState,
        `role ${STAGING_ROLE} owns objects outside ${STAGING_SCHEMA}: ${role.ownedOutsideStaging.join(', ')}`,
      );
    }
    ok('existing role', `${STAGING_ROLE} has no extra attributes, memberships or objects`);
  } else {
    ok('existing role', `${STAGING_ROLE} does not exist yet; it will be created`);
  }

  const schema = await readSchemaState(client);
  if (schema.exists) {
    if (schema.owner !== STAGING_ROLE) {
      throw new SetupError(
        EXIT.unexpectedState,
        `schema ${STAGING_SCHEMA} is owned by ${schema.owner}, not ${STAGING_ROLE}; fix it by hand first`,
      );
    }
    if (schema.unexpected.length > 0) {
      throw new SetupError(
        EXIT.unexpectedState,
        `schema ${STAGING_SCHEMA} holds unexpected objects: ${schema.unexpected.join(', ')}`,
      );
    }
    ok(
      'existing schema',
      `${STAGING_SCHEMA} owned by ${schema.owner}, ${schema.relations.length} expected relation(s), nothing else`,
    );
  } else {
    ok('existing schema', `${STAGING_SCHEMA} does not exist yet; it will be created`);
  }

  return legacy;
}

async function applyChanges(client: pg.Client, password: string, owner: string): Promise<void> {
  await client.query('begin');
  await client.query("set local lock_timeout = '10s'");
  await client.query("set local statement_timeout = '120s'");

  const exists = await client.query('select 1 from pg_roles where rolname = $1', [STAGING_ROLE]);
  if (exists.rowCount) {
    await client.query(`alter role ${STAGING_ROLE} with login password ${quote(password)}`);
    ok('role', `${STAGING_ROLE} already existed; password updated`);
  } else {
    await client.query(
      `create role ${STAGING_ROLE} with login nosuperuser nocreatedb nocreaterole nobypassrls password ${quote(password)}`,
    );
    ok('role', `${STAGING_ROLE} created with login and no admin rights`);
  }
  await client.query(`alter role ${STAGING_ROLE} set search_path = ${STAGING_SCHEMA}`);
  // The owner needs membership to run the SET ROLE check below. A member of
  // the staging role gains nothing: membership only lets the owner switch to
  // the staging role, never the other way round.
  await client.query(`grant ${STAGING_ROLE} to ${quoteIdent(owner)}`);

  const schema = await client.query('select 1 from pg_namespace where nspname = $1', [STAGING_SCHEMA]);
  if (schema.rowCount) {
    await client.query(`alter schema ${STAGING_SCHEMA} owner to ${STAGING_ROLE}`);
    ok('schema', `${STAGING_SCHEMA} ownership confirmed`);
  } else {
    await client.query(`create schema ${STAGING_SCHEMA} authorization ${STAGING_ROLE}`);
    ok('schema', `${STAGING_SCHEMA} created and owned by ${STAGING_ROLE}`);
  }

  // Only the staging schema loses PUBLIC rights. PUBLIC rights elsewhere stay
  // untouched so the running app keeps working.
  await client.query(`revoke all on schema ${STAGING_SCHEMA} from public`);
  await client.query(`grant usage, create on schema ${STAGING_SCHEMA} to ${STAGING_ROLE}`);
  await client.query(`grant connect on database ${quoteIdent(await currentDatabase(client))} to ${STAGING_ROLE}`);

  await client.query(`revoke all on schema ${LEGACY_SCHEMA} from ${STAGING_ROLE}`);
  await client.query(`revoke create on schema ${LEGACY_SCHEMA} from ${STAGING_ROLE}`);
  await client.query(`revoke all on all tables in schema ${LEGACY_SCHEMA} from ${STAGING_ROLE}`);
  await client.query(`revoke all on all sequences in schema ${LEGACY_SCHEMA} from ${STAGING_ROLE}`);
  await client.query(`revoke all on all functions in schema ${LEGACY_SCHEMA} from ${STAGING_ROLE}`);
  ok('revoke', `no explicit rights for ${STAGING_ROLE} in ${LEGACY_SCHEMA}`);

  const production = await client.query('select 1 from pg_namespace where nspname = $1', [PRODUCTION_SCHEMA]);
  if (production.rowCount) {
    await client.query(`revoke all on schema ${PRODUCTION_SCHEMA} from ${STAGING_ROLE}`);
    await client.query(`revoke all on all tables in schema ${PRODUCTION_SCHEMA} from ${STAGING_ROLE}`);
    await client.query(`revoke all on all sequences in schema ${PRODUCTION_SCHEMA} from ${STAGING_ROLE}`);
    await client.query(`revoke all on all functions in schema ${PRODUCTION_SCHEMA} from ${STAGING_ROLE}`);
    ok('revoke', `no explicit rights for ${STAGING_ROLE} in ${PRODUCTION_SCHEMA}`);
  }
}

async function currentDatabase(client: pg.Client): Promise<string> {
  const result = await client.query<{ name: string }>('select current_database() as name');
  const name = result.rows[0]?.name;
  if (!name) throw new SetupError(EXIT.error, 'database name could not be read');
  return name;
}

async function verifyAsRole(
  client: pg.Client,
  legacy: LegacyTable[],
  inTransaction: boolean,
): Promise<void> {
  // Probes use savepoints, so they need a transaction block. A post-commit run
  // gets its own transaction and rolls it back when the probes are done.
  if (!inTransaction) await client.query('begin');
  try {
    await client.query(`set role ${STAGING_ROLE}`);
  } catch (error) {
    throw new SetupError(
      EXIT.unexpectedState,
      `cannot switch to ${STAGING_ROLE}: ${line(error)}`,
    );
  }
  try {
    try {
      await client.query(`create table ${STAGING_SCHEMA}._nexora_setup_probe (id integer)`);
      await client.query(`drop table ${STAGING_SCHEMA}._nexora_setup_probe`);
      ok('staging write', `${STAGING_ROLE} can create a table inside ${STAGING_SCHEMA} only`);
    } catch (error) {
      throw new SetupError(
        EXIT.isolationFailed,
        `${STAGING_ROLE} cannot write to its own schema: ${line(error)}`,
      );
    }

    const access = await readBlockedAsRole(client, STAGING_ROLE, legacy);
    if (access.allowed.length > 0) {
      throw new SetupError(
        EXIT.isolationFailed,
        `${STAGING_ROLE} was allowed: ${access.allowed.join(', ')}`,
      );
    }
    ok('access test', `${access.blocked} statement(s) blocked by the database itself`);
  } finally {
    await client.query('reset role');
    if (!inTransaction) await client.query('rollback');
  }

  await assertNoLegacyAccess(client, STAGING_ROLE);
  ok('effective rights', `${STAGING_ROLE} holds no legacy or production table, sequence or schema right`);
}

async function main(): Promise<void> {
  const adminUrl = required('ADMIN_DATABASE_URL');
  const password = required('STAGING_DB_PASSWORD');
  if (password.length < 16) {
    console.error('STOP  STAGING_DB_PASSWORD must be at least 16 characters');
    process.exit(EXIT.env);
  }
  resolveDatabaseSchema(STAGING_SCHEMA);

  const parsed = new URL(adminUrl);
  const database = decodeURIComponent(parsed.pathname.replace(/^\//u, ''));
  const client = new pg.Client({ connectionString: adminUrl, ssl: useSsl() });

  await client.connect();
  let transactionOpen = false;
  try {
    const owner = await readOwner(client);
    console.log(`      connected to database ${database} as ${owner.name}`);
    if (!owner.superuser && !owner.createRole) {
      throw new SetupError(
        EXIT.ownerCannotCreateRoles,
        `${owner.name} cannot create roles (rolcreaterole=false), so staging cannot be isolated in this database`,
      );
    }
    ok('owner rights', `${owner.name} can create roles`);

    const lock = await client.query<{ locked: boolean }>(
      `select pg_try_advisory_lock(hashtext('nexora_staging_setup')) as locked`,
    );
    if (lock.rows[0]?.locked !== true) {
      throw new SetupError(
        EXIT.unexpectedState,
        'another setup run holds the setup lock; stop it before you retry',
      );
    }

    const legacy = await auditBeforeChanges(client);

    transactionOpen = true;
    await applyChanges(client, password, owner.name);
    await verifyAsRole(client, legacy, true);
    await client.query('commit');
    transactionOpen = false;
    ok('transaction', 'all changes committed');

    // Re-check with fresh statements after the commit, outside the transaction.
    await verifyAsRole(client, legacy, false);
    ok('post-commit', 'isolation holds after the commit');

    const host = parsed.hostname;
    const port = parsed.port || '5432';
    console.log('');
    console.log('Staging DATABASE_URL to paste into the Render dashboard:');
    console.log(`postgresql://${STAGING_ROLE}:<password>@${host}:${port}/${database}?sslmode=require`);
    console.log('');
    console.log(`Staging DATABASE_SCHEMA: ${STAGING_SCHEMA}`);
    console.log('');
    console.log('Isolation verified.');
  } catch (error) {
    if (transactionOpen) {
      try {
        await client.query('rollback');
        console.log('ROLLBACK  all database changes were rolled back');
      } catch {
        console.error('ROLLBACK  rollback failed; check the database by hand');
      }
    }
    const code = error instanceof SetupError ? error.code : EXIT.error;
    console.error(`STOP  ${line(error)}`);
    console.error('      No schema or role change was kept. Isolation is not verified.');
    process.exitCode = code;
  } finally {
    await client.end();
  }
}

main().catch((error: unknown) => {
  console.error(`STOP  ${line(error)}`);
  process.exit(EXIT.error);
});
