import { AlertTriangle } from 'lucide-react';

/** Shown when the uploaded file is still stored but the topic no longer points at it. The action bar restores it. */
export function RestoreUploadAlert({ version }: { version: number }) {
  return (
    <div role="alert" data-testid="restore-upload-alert" className="ember-alert ember-alert-warning">
      <AlertTriangle className="size-4 shrink-0 mt-0.5" aria-hidden="true" />
      <div>
        <p className="font-semibold">This topic lost its link to the uploaded video</p>
        <p className="text-sm">
          The file (version {version}) is still saved, but it can&apos;t be checked or published. Restoring checks it again and costs nothing.
        </p>
      </div>
    </div>
  );
}
