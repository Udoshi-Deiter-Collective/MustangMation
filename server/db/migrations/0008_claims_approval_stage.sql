-- destructive-ok: replaces the stage CHECK constraint, no rows are changed.
alter table studio.approvals
  drop constraint approvals_stage_check,
  add constraint approvals_stage_check check (stage in ('storyboard', 'voiceover', 'master', 'claims'));
