-- destructive-ok: widens one CHECK constraint and adds one nullable column, no rows are changed.
-- 0013_presenter_image: the image a presenter video is made from, and the files a job uploaded to its provider (forward-only).
alter table studio.artifact_versions
  drop constraint artifact_versions_kind_check,
  add constraint artifact_versions_kind_check check (kind in ('master', 'voiceover', 'clip', 'video', 'presenter_image'));
-- Kept on the server so uploads can still be deleted after a restart. Null for every job that uploads nothing.
alter table studio.jobs add column provider_uploads jsonb null;
