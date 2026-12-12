/**
 * Creates the staging database role and schema inside the existing Render
 * database, and removes every right that role has on the legacy tables.
 *
 * Needs two values from the environment (never put them in a file):
 *   ADMIN_DATABASE_URL    connection string of the existing database owner
 *   STAGING_DB_PASSWORD   password to set for the nexora_staging role
 *
 * Run: npm run setup:staging-db
 *
 * The script never prints a password. It prints the staging connection string
 * with a <password> placeholder, so the value can be typed into the Render
 * dashboard.
 */
import pg from 'pg';
import { resolveDatabaseSchema } from '../src/db/schema-name.js';

const STAGING_ROLE = 'nexora_staging';
const STAGING_SCHEMA = 'messenger_staging';

function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    console.error(`Missing environment variable ${name}`);
    process.exit(2);
  }
  return value;
}

function useSsl(): pg.ClientConfig['ssl'] {
  if (process.env.ADMIN_DATABASE_SSL === 'false') return false;
  return { rejectUnauthorized: false };
}

async function main(): Promise<void> {
  const adminUrl = required('ADMIN_DATABASE_URL');
  const password = required('STAGING_DB_PASSWORD');
  if (password.length < 16) {
    console.error('STAGING_DB_PASSWORD must be at least 16 characters');
    process.exit(2);
  }
  resolveDatabaseSchema(STAGING_SCHEMA);

  const parsed = new URL(adminUrl);
  const database = decodeURIComponent(parsed.pathname.replace(/^\//u, ''));
  const client = new pg.Client({ connectionString: adminUrl, ssl: useSsl() });
  await client.connect();
  try {
    const who = await client.query<{
      current_user: string;
      rolcreaterole: boolean;
      rolsuper: boolean;
    }>(`
      select current_user,
             (select rolcreaterole from pg_roles where rolname = current_user) as rolcreaterole,
             (select rolsuper from pg_roles where rolname = current_user) as rolsuper
    `);
    const row = who.rows[0];
    if (!row) throw new Error('Could not read the current database role');
    console.log(`Connected as ${row.current_user} to database ${database}`);
    console.log(`Superuser: ${row.rolsuper}, can create roles: ${row.rolcreaterole}`);

    if (!row.rolsuper && !row.rolcreaterole) {
      console.error(
        'This role cannot create database roles. Staging needs a role that cannot read public, so this database cannot be isolated this way.',
      );
      process.exit(3);
    }

    const exists = await client.query('select 1 from pg_roles where rolname = $1', [STAGING_ROLE]);
    if (exists.rowCount) {
      await client.query(`alter role ${STAGING_ROLE} with login password ${quote(password)}`);
      console.log(`Role ${STAGING_ROLE} already existed; password reset`);
    } else {
      await client.query(`create role ${STAGING_ROLE} with login password ${quote(password)}`);
      console.log(`Created role ${STAGING_ROLE}`);
    }
    await client.query(`alter role ${STAGING_ROLE} set search_path = ${STAGING_SCHEMA}`);

    const schemaExists = await client.query('select 1 from pg_namespace where nspname = $1', [STAGING_SCHEMA]);
    if (schemaExists.rowCount) {
      await client.query(`alter schema ${STAGING_SCHEMA} owner to ${STAGING_ROLE}`);
      console.log(`Schema ${STAGING_SCHEMA} already existed; owner is ${STAGING_ROLE}`);
    } else {
      await client.query(`create schema ${STAGING_SCHEMA} authorization ${STAGING_ROLE}`);
      console.log(`Created schema ${STAGING_SCHEMA}`);
    }

    await client.query(`revoke all on schema ${STAGING_SCHEMA} from public`);
    await client.query(`revoke all on schema public from ${STAGING_ROLE}`);
    await client.query(`revoke create on schema public from ${STAGING_ROLE}`);
    await client.query(`revoke all on all tables in schema public from ${STAGING_ROLE}`);
    await client.query(`revoke all on all sequences in schema public from ${STAGING_ROLE}`);
    await client.query(`revoke all on all functions in schema public from ${STAGING_ROLE}`);
    await client.query(`grant usage, create on schema ${STAGING_SCHEMA} to ${STAGING_ROLE}`);
    await client.query(`grant connect on database ${quoteIdent(database)} to ${STAGING_ROLE}`);
    console.log('Removed every right on public and granted use of the staging schema only');

    const stagingSchemaExists = await client.query('select 1 from pg_namespace where nspname = $1', ['messenger']);
    if (stagingSchemaExists.rowCount) {
      await client.query(`revoke all on schema messenger from ${STAGING_ROLE}`);
      await client.query(`revoke all on all tables in schema messenger from ${STAGING_ROLE}`);
      await client.query(`revoke all on all sequences in schema messenger from ${STAGING_ROLE}`);
      console.log('Removed every right on the future production schema messenger');
    }

    const publicTables = await client.query<{ count: string }>(
      `select count(*)::text as count from information_schema.tables where table_schema = 'public'`,
    );
    const publicCount = publicTables.rows[0]?.count ?? '?';

    // Prove the rules from inside the staging role.
    await client.query(`set role ${STAGING_ROLE}`);
    const readable = await client.query<{ count: string }>(`
      select count(*)::text as count
      from information_schema.tables
      where table_schema = 'public'
        and has_table_privilege(current_user, format('%I.%I', table_schema, table_name), 'SELECT')
    `);
    const readableCount = readable.rows[0]?.count ?? '?';
    console.log(`Public tables the staging role can read: ${readableCount} (public has ${publicCount})`);

    let blocked = false;
    try {
      await client.query('select * from public.users limit 1');
    } catch (error) {
      blocked = true;
      const message = error instanceof Error ? error.message : String(error);
      console.log(`Legacy read test: blocked (${message.split('\n')[0]})`);
    }
    if (!blocked) console.log('Legacy read test: NOT blocked (public.users was readable)');

    await client.query('reset role');

    const host = parsed.hostname;
    const port = parsed.port || '5432';
    console.log('');
    console.log('Staging DATABASE_URL to paste into the Render dashboard:');
    console.log(`postgresql://${STAGING_ROLE}:<password>@${host}:${port}/${database}?sslmode=require`);
    console.log('');
    console.log(`Staging DATABASE_SCHEMA: ${STAGING_SCHEMA}`);

    if (readableCount !== '0' || !blocked) {
      console.error('Isolation is not complete. Do not use this setup.');
      process.exit(4);
    }
    console.log('Isolation verified.');
  } finally {
    await client.end();
  }
}

function quote(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function quoteIdent(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
