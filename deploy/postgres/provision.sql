-- Least-privilege provisioning for the studio database on host PostgreSQL (16/17; needs psql 15+ for \getenv).
-- Run as a PostgreSQL superuser. Passwords are read from the environment, never from the psql command line
-- (a -v argument is visible to every local user in `ps` and lands in shell history). Use URL-safe hex passwords
-- without "!", kept in root-only files:
--
--   umask 077
--   openssl rand -hex 24 > /root/mm_owner.pw
--   openssl rand -hex 24 > /root/mm_app.pw
--   MM_OWNER_PASSWORD="$(cat /root/mm_owner.pw)" MM_APP_PASSWORD="$(cat /root/mm_app.pw)" \
--     psql -v ON_ERROR_STOP=1 -v db=mustangmation -v owner=mustangmation_owner -v app=mustangmation_app \
--          -f deploy/postgres/provision.sql
--
-- Migrations run as the owner role (DATABASE_MIGRATION_URL); the studio runs as the app role (DATABASE_URL), which can
-- read and write studio data but cannot run DDL, rewind sequences (no setval) or write the migration bookkeeping, and
-- can append to but never change or remove the audit trail (studio.audit_events) or approval records (studio.approvals).
-- Safe to re-run after migrations: existing roles and the database are left as they are (passwords are not reset)
-- and the grants below are re-applied, including the schema_migrations and sequence restrictions.

select not exists (select 1 from pg_roles where rolname = :'owner') as need_owner,
       not exists (select 1 from pg_roles where rolname = :'app') as need_app,
       not exists (select 1 from pg_database where datname = :'db') as need_db \gset

\if :need_owner
  \getenv owner_password MM_OWNER_PASSWORD
  \if :{?owner_password}
    select length(:'owner_password') >= 16 as owner_password_ok \gset
  \else
    \set owner_password_ok false
  \endif
  \if :owner_password_ok
    create role :"owner" login password :'owner_password';
  \else
    do $$ begin raise exception 'Set MM_OWNER_PASSWORD (16+ characters) in the environment to create the owner role.'; end $$;
  \endif
\endif
\if :need_app
  \getenv app_password MM_APP_PASSWORD
  \if :{?app_password}
    select length(:'app_password') >= 16 as app_password_ok \gset
  \else
    \set app_password_ok false
  \endif
  \if :app_password_ok
    create role :"app" login password :'app_password';
  \else
    do $$ begin raise exception 'Set MM_APP_PASSWORD (16+ characters) in the environment to create the app role.'; end $$;
  \endif
\endif
\unset owner_password
\unset app_password
\if :need_db
  create database :"db" owner :"owner";
\endif

\connect :"db"

revoke create on schema public from public;
revoke all on database :"db" from public;
grant connect on database :"db" to :"app";

create schema if not exists studio authorization :"owner";
grant usage on schema studio to :"app";

-- Objects the owner creates in later migrations are covered automatically. Sequences get USAGE only: that allows
-- nextval() (all the runtime needs) but not setval() or ALTER, so a runtime bug cannot rewind change_seq.
alter default privileges for role :"owner" in schema studio grant select, insert, update, delete on tables to :"app";
alter default privileges for role :"owner" in schema studio grant usage on sequences to :"app";
-- Databases provisioned by an earlier version of this script granted SELECT, UPDATE on sequences: take them back.
alter default privileges for role :"owner" in schema studio revoke select, update on sequences from :"app";

-- Objects that already exist (re-running this script after migrations).
grant select, insert, update, delete on all tables in schema studio to :"app";
grant usage on all sequences in schema studio to :"app";
revoke select, update on all sequences in schema studio from :"app";

-- The runtime only reads the migration bookkeeping (assertSchemaCurrent at boot). runMigrations also revokes this
-- every time it runs, because the default privileges above would otherwise grant DML on the table when it is created.
select to_regclass('studio.schema_migrations') is not null as has_schema_migrations \gset
\if :has_schema_migrations
  revoke insert, update, delete, truncate on studio.schema_migrations from :"app";
  grant select on studio.schema_migrations to :"app";
\endif

-- D-20: the audit trail is append-only for the runtime. runMigrations also revokes this on every run.
select to_regclass('studio.audit_events') is not null as has_audit_events \gset
\if :has_audit_events
  revoke update, delete, truncate on studio.audit_events from :"app";
  grant select, insert on studio.audit_events to :"app";
\endif

-- D-13/D-18: approvals are append-only for the runtime, like the audit trail. runMigrations also revokes this on every run.
select to_regclass('studio.approvals') is not null as has_approvals \gset
\if :has_approvals
  revoke update, delete, truncate on studio.approvals from :"app";
  grant select, insert on studio.approvals to :"app";
\endif
