export const DEFAULT_DATABASE_SCHEMA = 'messenger';

const SCHEMA_PATTERN = /^[a-z_][a-z0-9_]{0,62}$/u;

const RESERVED_SCHEMAS = new Set(['public', 'drizzle', 'information_schema', 'pg_catalog', 'pg_toast']);

/**
 * Schema names become SQL identifiers, so only a strict lowercase pattern is
 * accepted. The caller can then quote the name without further escaping.
 */
export function assertDatabaseSchema(value: string): string {
  if (!SCHEMA_PATTERN.test(value)) {
    throw new Error(`Invalid database schema "${value}": use lowercase letters, digits and underscores`);
  }
  if (RESERVED_SCHEMAS.has(value) || value.startsWith('pg_')) {
    throw new Error(`Invalid database schema "${value}": this name is reserved`);
  }
  return value;
}

export function resolveDatabaseSchema(value: string | undefined): string {
  if (value === undefined || value.trim() === '') return DEFAULT_DATABASE_SCHEMA;
  return assertDatabaseSchema(value.trim());
}

export function quoteIdentifier(value: string): string {
  assertDatabaseSchema(value);
  return `"${value}"`;
}
