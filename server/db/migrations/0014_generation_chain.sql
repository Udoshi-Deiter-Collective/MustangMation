-- Group the steps and retries started by one Generate Video confirmation.
alter table studio.jobs add column chain_id uuid;
create index jobs_generation_chain on studio.jobs (workspace_id, chain_id, created_at) where chain_id is not null;
