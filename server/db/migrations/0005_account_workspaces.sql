-- destructive-ok: replace primary and foreign key constraints with workspace-aware constraints; all rows are retained.
-- The original library retains its zero UUID. Only newly provisioned workspaces receive new content.
create table studio.account_workspaces (
  user_id uuid primary key references studio.users(id),
  workspace_id uuid not null unique,
  initialized boolean not null default false,
  extras jsonb not null default '{}'::jsonb,
  last_backup_cursor text
);

insert into studio.account_workspaces (user_id, workspace_id, initialized)
select id, '00000000-0000-0000-0000-000000000000'::uuid, true
from studio.users where role = 'admin' order by created_at, id limit 1;

alter table studio.run_telemetry drop constraint run_telemetry_topic_id_fkey;
alter table studio.run_feedback_actions drop constraint run_feedback_actions_topic_id_fkey;

alter table studio.pillars add column workspace_id uuid not null default '00000000-0000-0000-0000-000000000000', drop constraint pillars_pkey, add primary key (workspace_id, id);
alter table studio.topics add column workspace_id uuid not null default '00000000-0000-0000-0000-000000000000', drop constraint topics_pkey, add primary key (workspace_id, id);
alter table studio.runs add column workspace_id uuid not null default '00000000-0000-0000-0000-000000000000', drop constraint runs_pkey, add primary key (workspace_id, topic_id);
alter table studio.run_telemetry add column workspace_id uuid not null default '00000000-0000-0000-0000-000000000000', drop constraint run_telemetry_pkey, add primary key (workspace_id, topic_id, position), add foreign key (workspace_id, topic_id) references studio.runs (workspace_id, topic_id);
alter table studio.run_feedback_actions add column workspace_id uuid not null default '00000000-0000-0000-0000-000000000000', drop constraint run_feedback_actions_pkey, add primary key (workspace_id, topic_id, position), add foreign key (workspace_id, topic_id) references studio.runs (workspace_id, topic_id);
alter table studio.publish_receipts add column workspace_id uuid not null default '00000000-0000-0000-0000-000000000000', drop constraint publish_receipts_pkey, add primary key (workspace_id, topic_id, receipt_id);
alter table studio.workspace_sections add column workspace_id uuid not null default '00000000-0000-0000-0000-000000000000', drop constraint workspace_sections_pkey, add primary key (workspace_id, name);
alter table studio.id_reservations add column workspace_id uuid not null default '00000000-0000-0000-0000-000000000000', drop constraint id_reservations_pkey, add primary key (workspace_id, kind);
alter table studio.render_artifacts add column workspace_id uuid not null default '00000000-0000-0000-0000-000000000000';
