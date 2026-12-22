-- 0010_user_zernio_connections: each user's own Zernio API key and account choices (forward-only, additive).
-- The shared ZERNIO_API_KEY / admin credential is deliberately not copied here: nobody inherits a key they did not enter.
-- "if not exists" lets the documented rollback (HANDOFF.md, Zernio cutover) keep the table and roll forward again.
create table if not exists studio.user_zernio_connections (
  user_id uuid primary key references studio.users (id),
  ciphertext text not null check (ciphertext ~ '^[A-Za-z0-9+/]+={0,2}$' and length(ciphertext) >= 40),
  -- Chosen Zernio account per platform, only needed when a platform has several.
  account_ids jsonb not null default '{}'::jsonb check (jsonb_typeof(account_ids) = 'object'),
  -- Active accounts seen at the last check; drives readiness without a Zernio call per page load.
  accounts jsonb not null default '[]'::jsonb check (jsonb_typeof(accounts) = 'array'),
  checked_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
