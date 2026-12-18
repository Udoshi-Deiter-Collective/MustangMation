-- destructive-ok: adds append-only guards on studio.approvals (a TRUNCATE trigger); nothing is dropped or deleted.
-- 0006_jobs_provenance (forward-only, additive): durable jobs (D-01..D-12), versioned artifacts with provenance (D-16, PROV-01), approval records (D-13, D-18).
-- Applies on top of 0005_account_workspaces: every row belongs to one account workspace (the zero UUID is the original
-- library), every uniqueness and lookup key leads with workspace_id, and references between these tables are composite
-- so a job, version or approval can never point into another account's library. Jobs and approvals name their topic by
-- (workspace_id, topic_id) without a foreign key to studio.topics: topics are only ever soft-deleted, and the key-share
-- lock such a key takes on every job insert would queue submissions behind workspace writers holding the topic row.

create table studio.jobs (
  id uuid primary key,
  workspace_id uuid not null default '00000000-0000-0000-0000-000000000000',
  kind text not null check (kind in ('render','tts','scene_clip')),
  topic_id integer not null check (topic_id >= 0),
  topic_code text not null check (topic_code ~ '^[A-Za-z0-9_-]{1,48}$'),
  scene_number integer check (scene_number is null or scene_number between 1 and 32),
  state text not null default 'queued' check (state in ('queued','running','succeeded','failed','cancelled','interrupted')),
  fingerprint text not null check (fingerprint ~ '^[a-f0-9]{64}$'),
  serial_key text not null check (length(serial_key) between 1 and 120),
  forced boolean not null default false,
  paid boolean not null default false,
  provider text check (provider is null or length(provider) <= 40),
  params jsonb not null default '{}'::jsonb check (jsonb_typeof(params) = 'object'),
  depends_on uuid,
  step text not null default 'queued' check (step ~ '^[a-z_]{1,40}$'),
  steps jsonb not null default '[]'::jsonb check (jsonb_typeof(steps) = 'array'),
  progress_pct smallint check (progress_pct is null or progress_pct between 0 and 100),
  attempt integer not null default 0 check (attempt >= 0),
  max_attempts integer not null default 3 check (max_attempts between 1 and 10),
  next_attempt_at timestamptz not null default now(),
  first_attempt_at timestamptz,
  provider_task_id text check (provider_task_id is null or provider_task_id ~ '^[A-Za-z0-9._:-]{1,128}$'),
  spent_at timestamptz,
  resumed_after_restart boolean not null default false,
  cancel_requested_at timestamptz,
  cancel_requested_by text check (cancel_requested_by is null or length(cancel_requested_by) <= 120),
  locked_by uuid,
  locked_until timestamptz,
  heartbeat_at timestamptz,
  result jsonb check (result is null or jsonb_typeof(result) = 'object'),
  artifact_version_id bigint,
  error_code text check (error_code is null or error_code ~ '^[A-Z0-9_]{1,64}$'),
  error_message text check (error_message is null or length(error_message) <= 600),
  error_status smallint check (error_status is null or error_status between 400 and 599),
  error_retryable boolean,
  correlation_id text check (correlation_id is null or length(correlation_id) <= 64),
  created_by uuid references studio.users (id),
  created_by_label text not null check (length(created_by_label) between 1 and 120),
  created_via text not null check (created_via in ('ui','mcp','api','adoption')),
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz,
  updated_at timestamptz not null default now(),
  check ((kind = 'scene_clip') = (scene_number is not null)),
  check ((state in ('succeeded','failed','cancelled','interrupted')) = (finished_at is not null)),
  constraint jobs_workspace_id_key unique (workspace_id, id),
  -- A dependency is always a job of the same account; a purged dependency only clears the reference.
  constraint jobs_depends_on_fk foreign key (workspace_id, depends_on) references studio.jobs (workspace_id, id) on delete set null (depends_on)
);

-- D-05: the database guarantee behind duplicate suppression.
-- Equal inputs in two accounts are two jobs: the fingerprint is unique per workspace, never across workspaces.
create unique index jobs_active_fingerprint_key on studio.jobs (workspace_id, fingerprint) where state in ('queued','running');
-- The worker pool is shared, so claiming and lease recovery stay global.
create index jobs_claim_idx on studio.jobs (kind, next_attempt_at, created_at) where state = 'queued';
create index jobs_running_serial_idx on studio.jobs (workspace_id, serial_key) where state = 'running';
create index jobs_lease_idx on studio.jobs (locked_until) where state = 'running';
create index jobs_topic_idx on studio.jobs (workspace_id, topic_id, created_at desc);
create index jobs_finished_idx on studio.jobs (workspace_id, finished_at desc, id) where finished_at is not null;
create index jobs_succeeded_fingerprint_idx on studio.jobs (workspace_id, fingerprint, finished_at desc) where state = 'succeeded';

create table studio.artifact_versions (
  id bigint generated always as identity primary key,
  workspace_id uuid not null default '00000000-0000-0000-0000-000000000000',
  topic_code text not null check (topic_code ~ '^[A-Za-z0-9_-]{1,48}$'),
  kind text not null check (kind in ('master','voiceover','clip')),
  scene_number integer check (scene_number is null or scene_number between 1 and 32),
  version integer not null check (version >= 1),
  filename text not null check (filename ~ '^[A-Za-z0-9._-]{1,140}$'),
  status text not null check (status in ('pending','active','superseded','failed','cancelled','purged')),
  legacy boolean not null default false,
  fingerprint text check (fingerprint is null or fingerprint ~ '^[a-f0-9]{64}$'),
  storyboard_revision text check (storyboard_revision is null or storyboard_revision ~ '^[a-f0-9]{64}$'),
  voiceover_revision text check (voiceover_revision is null or voiceover_revision ~ '^[a-f0-9]{64}$'),
  caption_revision text check (caption_revision is null or caption_revision ~ '^[a-f0-9]{64}$'),
  visual_revision text check (visual_revision is null or visual_revision ~ '^[a-f0-9]{64}$'),
  input_revision text check (input_revision is null or input_revision ~ '^[a-f0-9]{64}$'),
  job_id uuid,
  provider text check (provider is null or length(provider) <= 40),
  model text check (model is null or length(model) <= 120),
  created_by uuid references studio.users (id),
  created_by_label text not null check (length(created_by_label) between 1 and 120),
  details jsonb not null default '{}'::jsonb check (jsonb_typeof(details) = 'object'),
  created_at timestamptz not null default now(),
  superseded_at timestamptz,
  published_at timestamptz,
  purged_at timestamptz,
  check ((kind = 'clip') = (scene_number is not null)),
  check ((status = 'purged') = (purged_at is not null)),
  constraint artifact_versions_workspace_id_key unique (workspace_id, id),
  constraint artifact_versions_job_fk foreign key (workspace_id, job_id) references studio.jobs (workspace_id, id) on delete set null (job_id)
);

-- Topic codes repeat across accounts (every account starts with Topic 013), so numbering, "current" and file names
-- are per workspace; each workspace keeps its files in its own data directory.
create unique index artifact_versions_number_key on studio.artifact_versions (workspace_id, topic_code, kind, coalesce(scene_number, 0), version);
-- D-16: "current version" is unambiguous.
create unique index artifact_versions_active_key on studio.artifact_versions (workspace_id, topic_code, kind, coalesce(scene_number, 0)) where status = 'active';
create unique index artifact_versions_file_key on studio.artifact_versions (workspace_id, topic_code, filename);
create index artifact_versions_retention_idx on studio.artifact_versions (workspace_id, status, superseded_at, created_at) where purged_at is null;

alter table studio.jobs add constraint jobs_artifact_version_fk
  foreign key (workspace_id, artifact_version_id) references studio.artifact_versions (workspace_id, id) on delete set null (artifact_version_id);

create table studio.approvals (
  id bigint generated always as identity primary key,
  workspace_id uuid not null default '00000000-0000-0000-0000-000000000000',
  topic_id integer not null check (topic_id >= 0),
  -- Phase 5 widens this check for editorial sign-off (D-13 extensibility).
  stage text not null check (stage in ('storyboard','voiceover','master')),
  revision text not null check (revision ~ '^[a-f0-9]{64}$'),
  artifact_version_id bigint,
  approved_by uuid references studio.users (id),
  approved_by_label text not null check (length(approved_by_label) between 1 and 120),
  source text not null check (source in ('user','mcp','migrated')),
  details jsonb not null default '{}'::jsonb check (jsonb_typeof(details) = 'object'),
  approved_at timestamptz not null default now(),
  constraint approvals_artifact_version_fk foreign key (workspace_id, artifact_version_id) references studio.artifact_versions (workspace_id, id)
);
create index approvals_topic_stage_idx on studio.approvals (workspace_id, topic_id, stage, approved_at desc, id desc);

-- Defence in depth (like 0003/0004): the owner cannot rewrite approval history either.
create function studio.append_only_guard() returns trigger language plpgsql as $fn$
begin
  raise exception '%.% is append-only', tg_table_schema, tg_table_name using errcode = '42501';
end
$fn$;
create trigger approvals_append_only before update or delete on studio.approvals
  for each row execute function studio.append_only_guard();
create trigger approvals_no_truncate before truncate on studio.approvals
  for each statement execute function studio.append_only_guard();
