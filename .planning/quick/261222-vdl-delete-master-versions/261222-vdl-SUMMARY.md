# 261222-vdl: delete master versions, remove Saved Disk Renders

**Status:** complete on `feature/delete-master-versions`. No migration.

## Behaviour
- The version row is kept as `purged` with `details.deletedBy`; only the file is removed, after the commit.
- Deleting the current version leaves the topic with no master and clears the unlisted check. Older versions are not promoted.
- Refused: published versions, the current version of a topic marked published, versions still being made.
- Audited as `retention.purged` with `reason: editor_delete`.

## Changed after independent review
- Publishing (manual and scheduled) holds the version with a claim on its row; delete and admin file deletion respect it. A deleted version cannot be published.
- Auto-publish now marks the version published. Before, retention could also have removed those files.
- Delete also checks receipts, "Mark published" and calendar publish times against the version that was current then.
- Regenerating the publishing package keeps `stage5.publishedAt`.
- A QA restore re-checks that the version is still active.

## Known limits
- A version that was already rendering when an older one was published counts as published too, so it cannot be deleted by hand.
- Older voiceover takes and other non-master files no longer have a download link in Stage 4.
- "Published" has no undo, so a hand-published topic's current version stays protected until it is replaced.
