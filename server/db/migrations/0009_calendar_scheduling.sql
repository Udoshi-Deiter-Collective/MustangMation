-- 0009_calendar_scheduling: External calendar connections (Google, Outlook, iCal),
-- OAuth PKCE handshakes, outbound iCal feed tokens, publication schedules (estimated vs actual),
-- two-way calendar event links, and cached external overlay events (forward-only, additive).

create table studio.calendar_connections (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  user_id uuid not null references studio.users (id),
  provider text not null check (provider in ('google', 'outlook', 'ical_inbound')),
  label text not null check (length(btrim(label)) between 1 and 120),
  account_email text check (account_email is null or length(account_email) <= 254),
  external_calendar_id text not null default 'primary' check (length(external_calendar_id) between 1 and 2048),
  external_calendar_name text check (external_calendar_name is null or length(external_calendar_name) <= 200),
  sync_direction text not null default 'two_way' check (sync_direction in ('two_way', 'push_only', 'pull_only')),
  color text not null default '#1D4ED8' check (color ~ '^#[0-9A-Fa-f]{6}$'),
  enabled boolean not null default true,
  access_token_ciphertext text check (access_token_ciphertext is null or (access_token_ciphertext ~ '^[A-Za-z0-9+/]+={0,2}$' and length(access_token_ciphertext) >= 40)),
  refresh_token_ciphertext text check (refresh_token_ciphertext is null or (refresh_token_ciphertext ~ '^[A-Za-z0-9+/]+={0,2}$' and length(refresh_token_ciphertext) >= 40)),
  token_expires_at timestamptz,
  sync_cursor text check (sync_cursor is null or length(sync_cursor) <= 2048),
  last_synced_at timestamptz,
  last_error text check (last_error is null or length(last_error) <= 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index calendar_connections_workspace_idx on studio.calendar_connections (workspace_id, enabled);
create index calendar_connections_provider_idx on studio.calendar_connections (workspace_id, provider);

create table studio.calendar_oauth_handshakes (
  state_hash text primary key check (state_hash ~ '^[a-f0-9]{64}$'),
  provider text not null check (provider in ('google', 'outlook')),
  user_id uuid not null references studio.users (id),
  workspace_id uuid not null,
  code_verifier text not null check (length(code_verifier) between 43 and 128),
  return_to text not null default 'calendar' check (return_to in ('calendar', 'admin')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index calendar_oauth_handshakes_expires_idx on studio.calendar_oauth_handshakes (expires_at);

create table studio.calendar_feed_tokens (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  user_id uuid not null references studio.users (id),
  name text not null default 'Studio Schedule Feed' check (length(btrim(name)) between 1 and 80),
  prefix text not null check (prefix ~ '^mmcal_[A-Za-z0-9_-]{6}$'),
  token_hash text not null check (token_hash ~ '^[a-f0-9]{64}$'),
  include_completed boolean not null default true,
  platforms jsonb check (platforms is null or jsonb_typeof(platforms) = 'array'),
  created_at timestamptz not null default now(),
  last_accessed_at timestamptz,
  revoked_at timestamptz
);
create unique index calendar_feed_tokens_hash_key on studio.calendar_feed_tokens (token_hash);
create index calendar_feed_tokens_workspace_idx on studio.calendar_feed_tokens (workspace_id) where revoked_at is null;

create table studio.publication_schedules (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  topic_id integer not null check (topic_id >= 0),
  platform_id text check (platform_id is null or platform_id in ('youtube', 'tiktok', 'instagram', 'facebook')),
  estimated_publish_at timestamptz not null,
  actual_published_at timestamptz,
  actual_source text check (actual_source is null or actual_source in ('receipt', 'auto_publish', 'manual', 'mark_published')),
  actual_note text check (actual_note is null or length(actual_note) <= 500),
  status text not null default 'scheduled' check (status in ('scheduled', 'publishing', 'published', 'blocked', 'failed', 'cancelled')),
  auto_publish boolean not null default false,
  publish_mode text not null default 'default' check (publish_mode in ('default', 'draft', 'unlisted', 'publish')),
  auto_publish_error text check (auto_publish_error is null or length(auto_publish_error) <= 1000),
  auto_publish_attempted_at timestamptz,
  receipt_id text check (receipt_id is null or length(receipt_id) between 1 and 200),
  timezone text not null default 'UTC' check (length(btrim(timezone)) between 1 and 80),
  notes text not null default '' check (length(notes) <= 2000),
  reminder_minutes integer[] not null default array[1440, 30],
  created_by uuid references studio.users (id),
  updated_by uuid references studio.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create unique index publication_schedules_active_topic_key
  on studio.publication_schedules (workspace_id, topic_id)
  where platform_id is null and deleted_at is null and status <> 'cancelled';
create unique index publication_schedules_active_platform_key
  on studio.publication_schedules (workspace_id, topic_id, platform_id)
  where platform_id is not null and deleted_at is null and status <> 'cancelled';
create index publication_schedules_workspace_time_idx
  on studio.publication_schedules (workspace_id, estimated_publish_at)
  where deleted_at is null;
create index publication_schedules_auto_due_idx
  on studio.publication_schedules (estimated_publish_at)
  where deleted_at is null and auto_publish = true and status = 'scheduled';

create table studio.calendar_event_links (
  schedule_id uuid not null references studio.publication_schedules (id) on delete cascade,
  connection_id uuid not null references studio.calendar_connections (id) on delete cascade,
  external_event_id text not null check (length(external_event_id) between 1 and 512),
  external_etag text check (external_etag is null or length(external_etag) <= 512),
  last_pushed_at timestamptz,
  last_remote_updated_at timestamptz,
  remote_proposed_at timestamptz,
  sync_state text not null default 'synced' check (sync_state in ('synced', 'pending_push', 'conflict', 'error')),
  last_error text check (last_error is null or length(last_error) <= 1000),
  primary key (schedule_id, connection_id)
);
create index calendar_event_links_connection_idx on studio.calendar_event_links (connection_id, external_event_id);

create table studio.external_calendar_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  connection_id uuid not null references studio.calendar_connections (id) on delete cascade,
  external_event_id text not null check (length(external_event_id) between 1 and 512),
  title text not null check (length(title) <= 500),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  all_day boolean not null default false,
  status text not null default 'confirmed' check (length(status) between 1 and 40),
  html_link text check (html_link is null or length(html_link) <= 2048),
  managed_by_studio boolean not null default false,
  updated_at timestamptz not null default now()
);
create unique index external_calendar_events_conn_event_key on studio.external_calendar_events (connection_id, external_event_id);
create index external_calendar_events_workspace_range_idx on studio.external_calendar_events (workspace_id, starts_at, ends_at);
