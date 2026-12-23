import { useState } from 'react';
import { AlertTriangle, Loader2, RotateCcw } from 'lucide-react';
import { requalifyMaster } from '../utils/mediaQaApi';
import { pushErrorToast, pushToast } from '../utils/toast';

/** Shown when the uploaded file is still stored but the topic no longer points at it. Restoring re-measures the file. */
export function RestoreUploadAlert({ topicId, version, beforeRestore, onRestored }: {
  topicId: number;
  version: number;
  beforeRestore: () => Promise<void>;
  onRestored: () => void;
}) {
  const [restoring, setRestoring] = useState(false);

  const restore = async () => {
    setRestoring(true);
    try {
      await beforeRestore();
      const { report } = await requalifyMaster(topicId);
      onRestored();
      if (report.passedAllHardChecks) pushToast('Uploaded master restored. It passed every file check.', 'success');
      else pushToast('Uploaded master restored, but it failed file QA. See the failed checks in File QA.', 'error');
    } catch (err) {
      pushErrorToast(err, 'Could not restore the uploaded master.');
    } finally {
      setRestoring(false);
    }
  };

  return (
    <div role="alert" data-testid="restore-upload-alert" className="ember-alert ember-alert-warning">
      <AlertTriangle className="size-4 shrink-0 mt-0.5" aria-hidden="true" />
      <div className="space-y-2">
        <p className="font-semibold">This topic lost its link to the uploaded video</p>
        <p className="text-sm">
          The file (version {version}) is still saved, but QA and publishing can&apos;t see it. Restoring checks the file again and costs nothing.
        </p>
        <button type="button" className="btn btn-primary btn-sm" onClick={() => void restore()} disabled={restoring} aria-busy={restoring}>
          {restoring
            ? <Loader2 className="size-4 animate-spin" aria-hidden="true" />
            : <RotateCcw className="size-4" aria-hidden="true" />}
          Restore uploaded master
        </button>
      </div>
    </div>
  );
}
