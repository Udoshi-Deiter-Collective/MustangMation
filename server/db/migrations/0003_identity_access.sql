-- 0003_identity_access: Phase 3 named accounts, sessions, one-time links, MCP tokens, OIDC handshakes and the append-only audit trail (forward-only, additive).

create table studio.users (
  id uuid primary key default gen_random_uuid(),
  email text not null check (length(email) between 3 and 254 and email = lower(email) and position('@' in email) > 1),
  display_name text not null check (length(btrim(display_name)) between 1 and 80),
  role text not null check (role in ('admin', 'editor')),
  status text not null check (status in ('invited', 'active', 'disabled')),
  password_hash text check (password_hash is null or password_hash like 'scrypt$%'),
  oidc_issuer text check (oidc_issuer is null or length(oidc_issuer) <= 500),
  oidc_subject text check (oidc_subject is null or length(oidc_subject) between 1 and 255),
  dev_seeded boolean not null default false,
  preferences jsonb not null default '{}'::jsonb check (jsonb_typeof(preferences) = 'object'),
  created_by uuid references studio.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  activated_at timestamptz,
  disabled_at timestamptz,
  last_active_at timestamptz,
  check ((oidc_issuer is null) = (oidc_subject is null))
);
create unique index users_email_key on studio.users (email);
create unique index users_oidc_key on studio.users (oidc_issuer, oidc_subject) where oidc_subject is not null;
create index users_role_status_idx on studio.users (role, status);

create table studio.sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references studio.users (id),
  token_hash text not null check (token_hash ~ '^[a-f0-9]{64}$'),
  method text not null check (method in ('password', 'oidc', 'link')),
  device text not null default '' check (length(device) <= 120),
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  reauth_at timestamptz,
  revoked_at timestamptz,
  revoked_reason text check (revoked_reason is null or revoked_reason in ('sign_out', 'user', 'admin', 'password_change', 'reset', 'disabled', 'expired', 'operator', 'sign_in'))
);
create unique index sessions_token_hash_key on studio.sessions (token_hash);
create index sessions_user_active_idx on studio.sessions (user_id) where revoked_at is null;

create table studio.one_time_links (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references studio.users (id),
  purpose text not null check (purpose in ('invite', 'reset')),
  token_hash text not null check (token_hash ~ '^[a-f0-9]{64}$'),
  created_by uuid references studio.users (id),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz,
  revoked_at timestamptz
);
create unique index one_time_links_token_hash_key on studio.one_time_links (token_hash);
create index one_time_links_user_idx on studio.one_time_links (user_id, created_at desc);

create table studio.mcp_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references studio.users (id),
  name text not null check (length(btrim(name)) between 1 and 60),
  prefix text not null check (prefix ~ '^mm_[A-Za-z0-9_-]{6}$'),
  token_hash text not null check (token_hash ~ '^[a-f0-9]{64}$'),
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz,
  revoked_reason text check (revoked_reason is null or revoked_reason in ('user', 'admin', 'disabled', 'operator'))
);
create unique index mcp_tokens_token_hash_key on studio.mcp_tokens (token_hash);
create unique index mcp_tokens_active_name_key on studio.mcp_tokens (user_id, lower(name)) where revoked_at is null;

create table studio.oidc_handshakes (
  state_hash text primary key check (state_hash ~ '^[a-f0-9]{64}$'),
  purpose text not null check (purpose in ('signin', 'reauth')),
  nonce text not null check (length(nonce) between 32 and 128),
  code_verifier text not null check (length(code_verifier) between 43 and 128),
  session_id uuid references studio.sessions (id),
  return_to jsonb not null default '{}'::jsonb check (jsonb_typeof(return_to) = 'object'),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);

create table studio.audit_events (
  id bigint generated always as identity primary key,
  occurred_at timestamptz not null default now(),
  actor_user_id uuid references studio.users (id),
  actor_label text not null check (length(actor_label) between 1 and 120),
  actor_role text check (actor_role is null or actor_role in ('admin', 'editor', 'service', 'operator')),
  action text not null check (action ~ '^[a-z_]+\.[a-z_]+$'),
  target_type text check (target_type is null or length(target_type) <= 40),
  target_id text check (target_id is null or length(target_id) <= 120),
  target_label text check (target_label is null or length(target_label) <= 254),
  outcome text not null check (outcome in ('success', 'failure', 'denied', 'info')),
  method text check (method is null or method in ('password', 'oidc', 'mcp_token', 'service', 'cli', 'session')),
  client_address text check (client_address is null or length(client_address) <= 64),
  correlation_id text check (correlation_id is null or length(correlation_id) <= 64),
  details jsonb not null default '{}'::jsonb check (jsonb_typeof(details) = 'object')
);
create index audit_events_time_idx on studio.audit_events (occurred_at desc, id desc);
create index audit_events_actor_idx on studio.audit_events (actor_user_id, id desc);
create index audit_events_action_idx on studio.audit_events (action, id desc);

-- Defence in depth: even the owner cannot rewrite or remove audit rows by accident.
create function studio.audit_events_append_only() returns trigger language plpgsql as $fn$
begin
  raise exception 'studio.audit_events is append-only' using errcode = '42501';
end
$fn$;
create trigger audit_events_append_only before update or delete on studio.audit_events
  for each row execute function studio.audit_events_append_only();
