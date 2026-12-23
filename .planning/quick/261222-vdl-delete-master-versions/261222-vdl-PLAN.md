# 261222-vdl: delete master versions, remove Saved Disk Renders

Planned and executed inline.

1. `DELETE /api/topics/:topicId/versions/:versionId` (editor): purge the row, clear the run's record of the file, audit, then remove the file.
2. A Delete button with a 5 s undo on each version in Stage 4C.
3. Remove the Saved Disk Renders lists; the upload-only page shows Versions instead.
