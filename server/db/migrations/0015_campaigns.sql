-- Campaigns are separate from production runs. A signed-in account owns all of its
-- documents and media. No existing workspace or published receipt is changed.
create table studio.creative_assets (
  owner_id uuid not null references studio.users(id),
  id uuid not null default gen_random_uuid(),
  name text not null check (length(name) between 1 and 180),
  mime text not null,
  payload bytea not null check (octet_length(payload) between 1 and 67108864),
  origin text not null check (length(origin) between 1 and 240),
  created_at timestamptz not null default now(),
  primary key (owner_id, id)
);

create table studio.creative_documents (
  owner_id uuid not null references studio.users(id),
  id uuid not null,
  kind text not null check (kind in ('campaign', 'brand')),
  content jsonb not null check (jsonb_typeof(content) = 'object'),
  revision integer not null default 1 check (revision > 0),
  updated_at timestamptz not null default now(),
  approved_at timestamptz,
  master_digest text,
  primary key (owner_id, id)
);

create table studio.creative_versions (
  owner_id uuid not null,
  document_id uuid not null,
  revision integer not null,
  content jsonb not null check (jsonb_typeof(content) = 'object'),
  updated_at timestamptz not null,
  approved_at timestamptz,
  primary key (owner_id, document_id, revision),
  foreign key (owner_id, document_id) references studio.creative_documents(owner_id, id) on delete cascade
);

create index creative_documents_latest on studio.creative_documents (owner_id, updated_at desc);
create index creative_assets_latest on studio.creative_assets (owner_id, created_at desc);

-- A reviewer is explicitly invited to one revision. They cannot browse the
-- owner's library, edit a design, access future revisions, or publish.
create table studio.creative_reviews (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  document_id uuid not null,
  revision integer not null,
  reviewer_id uuid not null references studio.users(id),
  requested_at timestamptz not null default now(),
  answered_at timestamptz,
  decision text check (decision in ('approve', 'changes')),
  feedback text not null default '' check (length(feedback) <= 1600),
  unique (owner_id, document_id, revision, reviewer_id),
  check (owner_id <> reviewer_id),
  foreign key (owner_id, document_id) references studio.creative_documents(owner_id, id) on delete cascade
);
create index creative_reviews_inbox on studio.creative_reviews (reviewer_id, requested_at desc);
