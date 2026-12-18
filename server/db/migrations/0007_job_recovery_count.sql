-- 0007_job_recovery_count (forward-only, additive): how many times lease recovery restarted a job after the instance
-- running it died, so a job that keeps crashing the studio is failed instead of rerun on every boot (WR-09).
alter table studio.jobs add column recovery_count integer not null default 0 check (recovery_count between 0 and 1000);
