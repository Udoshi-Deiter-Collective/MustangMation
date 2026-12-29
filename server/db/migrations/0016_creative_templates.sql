-- destructive-ok: widens the document kind CHECK and prevents approvals on templates. No rows change.
-- Reusable designs are snapshots, separate from the campaign library and
-- ineligible for review or publication. Reuse always creates a new campaign.
alter table studio.creative_documents
  drop constraint creative_documents_kind_check,
  add constraint creative_documents_kind_check check (kind in ('campaign', 'brand', 'template')),
  add constraint creative_documents_template_draft check (
    kind <> 'template' or (approved_at is null and master_digest is null)
  );
