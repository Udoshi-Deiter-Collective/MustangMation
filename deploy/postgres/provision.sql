-- Least-privilege provisioning for the studio database on host PostgreSQL (16/17).
-- Run once as a PostgreSQL superuser. Passwords must be URL-safe (hex), e.g. `openssl rand -hex 24`:
--
--   psql -v ON_ERROR_STOP=1 -v db=mustangmation \
--        -v owner=mustangmation_owner -v owner_password=<hex> \
--        -v app=mustangmation_app -v app_password=<hex> \
--        -f deploy/postgres/provision.sql
--
-- Migrations run as the owner role (DATABASE_MIGRATION_URL); the studio runs as the app role
-- (DATABASE_URL), which can read and write studio data but cannot run DDL.

create role :"owner" login password :'owner_password';
create role :"app" login password :'app_password';
create database :"db" owner :"owner";

\connect :"db"

revoke create on schema public from public;
revoke all on database :"db" from public;
grant connect on database :"db" to :"app";

create schema if not exists studio authorization :"owner";
grant usage on schema studio to :"app";

-- Objects the owner creates in later migrations are covered automatically.
alter default privileges for role :"owner" in schema studio grant select, insert, update, delete on tables to :"app";
alter default privileges for role :"owner" in schema studio grant usage, select, update on sequences to :"app";

-- Objects that already exist (re-running this script after migrations).
grant select, insert, update, delete on all tables in schema studio to :"app";
grant usage, select, update on all sequences in schema studio to :"app";
