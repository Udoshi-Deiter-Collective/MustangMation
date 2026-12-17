-- 0001_initial: Phase 2 transactional storage schema (forward-only).
create schema if not exists studio;
create sequence studio.change_seq as bigint;
create table studio.pillars (
  id integer primary key check (id >= 0),
  position double precision not null,
  value jsonb not null check (jsonb_typeof(value) = 'object'),
  version integer not null default 1 check (version >= 1),
  change_seq bigint not null,
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index pillars_change_seq_idx on studio.pillars (change_seq);
create table studio.topics (
  id integer primary key check (id >= 0),
  position double precision not null,
  value jsonb not null check (jsonb_typeof(value) = 'object'),
  topic_code text generated always as (value ->> 'topicCode') stored,
  pillar_id integer generated always as ((value ->> 'pillarId')::integer) stored,
  status text generated always as (value ->> 'status') stored,
  priority double precision generated always as ((value ->> 'priority')::double precision) stored,
  archived boolean generated always as (coalesce((value ->> 'archived')::boolean, false)) stored,
  version integer not null default 1 check (version >= 1),
  change_seq bigint not null,
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index topics_change_seq_idx on studio.topics (change_seq);
create index topics_queue_idx on studio.topics (status, priority) where deleted_at is null;
create index topics_topic_code_idx on studio.topics (topic_code);
create table studio.runs (
  topic_id integer primary key check (topic_id >= 0),
  value jsonb not null check (jsonb_typeof(value) = 'object'),
  format text generated always as (value ->> 'format') stored,
  version integer not null default 1 check (version >= 1),
  change_seq bigint not null,
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index runs_change_seq_idx on studio.runs (change_seq);
create table studio.run_telemetry (
  topic_id integer not null references studio.runs (topic_id),
  position integer not null check (position >= 0),
  platform text generated always as (value ->> 'platform') stored,
  value jsonb not null check (jsonb_typeof(value) = 'object'),
  primary key (topic_id, position)
);
create table studio.run_feedback_actions (
  topic_id integer not null references studio.runs (topic_id),
  position integer not null check (position >= 0),
  action_id text generated always as (value ->> 'id') stored,
  applied boolean generated always as (coalesce((value ->> 'applied')::boolean, false)) stored,
  value jsonb not null check (jsonb_typeof(value) = 'object'),
  primary key (topic_id, position)
);
create table studio.publish_receipts (
  topic_id integer not null check (topic_id >= 0),
  receipt_id text not null check (length(receipt_id) between 1 and 200),
  position double precision not null,
  platform_id text generated always as (value ->> 'platformId') stored,
  status text generated always as (value ->> 'status') stored,
  value jsonb not null check (jsonb_typeof(value) = 'object'),
  recorded_at timestamptz not null default now(),
  deleted_at timestamptz,
  primary key (topic_id, receipt_id)
);
create table studio.render_artifacts (
  id bigint generated always as identity primary key,
  topic_code text not null check (topic_code ~ '^[A-Za-z0-9_-]{1,48}$'),
  filename text not null check (filename ~ '^[A-Za-z0-9._-]{1,140}$'),
  source text not null check (source in ('studio-render', 'external-upload', 'browser-transcode', 'migrated', 'imported')),
  value jsonb not null check (jsonb_typeof(value) = 'object'),
  passed_all_hard_checks boolean generated always as (coalesce((value -> 'report' ->> 'passedAllHardChecks')::boolean, false)) stored,
  recorded_at timestamptz not null default now()
);
create index render_artifacts_topic_idx on studio.render_artifacts (topic_code, recorded_at desc);
create table studio.workspace_sections (
  name text primary key check (name in ('banList', 'learnedHooks', 'learnedTemplates', 'abHypotheses', 'monetization')),
  value jsonb not null,
  version integer not null default 1 check (version >= 1),
  change_seq bigint not null,
  updated_at timestamptz not null default now()
);
create index workspace_sections_change_seq_idx on studio.workspace_sections (change_seq);
create table studio.id_reservations (
  kind text primary key check (kind in ('topic', 'pillar')),
  last_id integer not null check (last_id >= 0)
);
create table studio.studio_meta (
  key text primary key check (key ~ '^[a-z_]{1,64}$'),
  value jsonb not null,
  updated_at timestamptz not null default now()
);
create table studio.idempotency_keys (
  scope text not null check (length(scope) between 1 and 200),
  key text not null check (key ~ '^[A-Za-z0-9._:-]{8,128}$'),
  request_hash text not null check (request_hash ~ '^[a-f0-9]{64}$'),
  state text not null check (state in ('in_progress', 'completed')),
  response_status integer,
  response_body jsonb,
  locked_until timestamptz not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  primary key (scope, key)
);
create index idempotency_keys_expires_idx on studio.idempotency_keys (expires_at);
create table studio.admin_settings (
  id smallint primary key default 1 check (id = 1),
  value jsonb not null check (jsonb_typeof(value) = 'object'),
  version integer not null default 1 check (version >= 1),
  updated_at timestamptz not null default now()
);
create table studio.admin_credentials (
  credential_id text primary key check (credential_id ~ '^[A-Za-z][A-Za-z0-9]{1,63}$'),
  ciphertext text not null check (ciphertext ~ '^[A-Za-z0-9+/]+={0,2}$' and length(ciphertext) >= 40),
  updated_at timestamptz not null default now()
);
