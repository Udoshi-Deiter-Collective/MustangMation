-- 0011_visual_styles: each account's own visual styles and its default (forward-only, additive). Built-in styles live in
-- the code (src/data/visualStyles.ts), so default_style_id is text without a foreign key: it may name a built-in.
create table if not exists studio.visual_styles (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  name text not null check (length(btrim(name)) between 1 and 80),
  prompt text not null check (length(btrim(prompt)) between 1 and 600),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Soft delete: storyboards keep their own copy of the style they used.
  deleted_at timestamptz
);
create unique index if not exists visual_styles_name_key on studio.visual_styles (workspace_id, lower(btrim(name))) where deleted_at is null;

create table if not exists studio.visual_style_settings (
  workspace_id uuid primary key,
  default_style_id text not null check (length(default_style_id) between 1 and 80),
  updated_at timestamptz not null default now()
);
