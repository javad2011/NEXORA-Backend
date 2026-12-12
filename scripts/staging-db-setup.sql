-- Staging database isolation.
--
-- Run this once as the database owner (the role that owns the legacy `public`
-- tables). Use psql so the password is not written into this file:
--
--   psql "$ADMIN_DATABASE_URL" -v staging_password='<new strong password>' \
--     -f scripts/staging-db-setup.sql
--
-- Then set the staging service DATABASE_URL to the connection string of
-- `nexora_staging`, with DATABASE_SCHEMA=messenger_staging.
--
-- The staging role gets:
--   * ownership of the `messenger_staging` schema only
--   * no rights on the `public` schema or on any legacy table
--   * no rights on the future production `messenger` schema

\set ON_ERROR_STOP on

SELECT format('CREATE ROLE nexora_staging LOGIN PASSWORD %L', :'staging_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nexora_staging')\gexec

SELECT format('ALTER ROLE nexora_staging LOGIN PASSWORD %L', :'staging_password')\gexec

CREATE SCHEMA IF NOT EXISTS messenger_staging AUTHORIZATION nexora_staging;

REVOKE ALL ON SCHEMA messenger_staging FROM PUBLIC;

-- Block every path to the legacy production tables.
REVOKE ALL ON SCHEMA public FROM nexora_staging;
REVOKE CREATE ON SCHEMA public FROM nexora_staging;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM nexora_staging;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM nexora_staging;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM nexora_staging;

-- Block the future production schema too, if it already exists.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'messenger') THEN
    EXECUTE 'REVOKE ALL ON SCHEMA messenger FROM nexora_staging';
    EXECUTE 'REVOKE ALL ON ALL TABLES IN SCHEMA messenger FROM nexora_staging';
    EXECUTE 'REVOKE ALL ON ALL SEQUENCES IN SCHEMA messenger FROM nexora_staging';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'drizzle') THEN
    EXECUTE 'REVOKE ALL ON SCHEMA drizzle FROM nexora_staging';
    EXECUTE 'REVOKE ALL ON ALL TABLES IN SCHEMA drizzle FROM nexora_staging';
  END IF;
END
$$;

GRANT USAGE, CREATE ON SCHEMA messenger_staging TO nexora_staging;

SELECT format('GRANT CONNECT ON DATABASE %I TO nexora_staging', current_database())\gexec

-- Prove the access rules from inside the staging role.
SET ROLE nexora_staging;
SELECT current_user, current_schema() AS default_schema;
SELECT count(*) AS readable_public_tables
FROM information_schema.tables
WHERE table_schema = 'public'
  AND has_table_privilege(current_user, format('%I.%I', table_schema, table_name), 'SELECT');
RESET ROLE;
