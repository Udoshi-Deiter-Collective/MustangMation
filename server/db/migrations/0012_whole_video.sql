-- destructive-ok: widens three CHECK constraints, no rows are changed.
-- 0012_whole_video: a job kind and an artifact kind for one generated film of a whole storyboard (forward-only).
alter table studio.jobs
  drop constraint jobs_kind_check,
  add constraint jobs_kind_check check (kind in ('render', 'tts', 'scene_clip', 'video')),
  -- Google interaction ids can pass the old limit of 128 characters.
  drop constraint jobs_provider_task_id_check,
  add constraint jobs_provider_task_id_check check (provider_task_id is null or provider_task_id ~ '^[A-Za-z0-9._:=/+-]{1,255}$');
alter table studio.artifact_versions
  drop constraint artifact_versions_kind_check,
  add constraint artifact_versions_kind_check check (kind in ('master', 'voiceover', 'clip', 'video'));
