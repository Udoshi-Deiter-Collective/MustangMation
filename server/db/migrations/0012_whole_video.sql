-- destructive-ok: widens two kind CHECK constraints, no rows are changed.
-- 0012_whole_video: a job kind and an artifact kind for one generated film of a whole storyboard (forward-only).
alter table studio.jobs
  drop constraint jobs_kind_check,
  add constraint jobs_kind_check check (kind in ('render', 'tts', 'scene_clip', 'video'));
alter table studio.artifact_versions
  drop constraint artifact_versions_kind_check,
  add constraint artifact_versions_kind_check check (kind in ('master', 'voiceover', 'clip', 'video'));
