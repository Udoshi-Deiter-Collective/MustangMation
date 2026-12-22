import type { FormEvent } from 'react';
import { AlertTriangle, CheckCircle2 } from 'lucide-react';
import type { PublishTransport, PublishingAccountConfig } from '../types/admin';
import { ErrorReference } from './ErrorReference';

interface AdminZernioTransportCardProps {
  draft: PublishingAccountConfig;
  onDraftChange: (next: PublishingAccountConfig) => void;
  onSave: (event: FormEvent) => void;
  busy: boolean;
  status?: { message: string; error: boolean; correlationId?: string };
}

/** Transport choice only: each user's key lives in their own Account settings and is never visible to admins. */
export function AdminZernioTransportCard({ draft, onDraftChange, onSave, busy, status }: AdminZernioTransportCardProps) {
  const viaZernio = draft.transport === 'zernio';

  return (
    <section aria-labelledby="admin-zernio-heading" className="ember-card p-5 space-y-4">
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="admin-zernio-heading" className="text-base font-semibold text-[var(--color-on-surface)]">Zernio</h2>
          <span className={`ember-badge ${viaZernio ? 'ember-badge-success' : 'ember-badge-neutral'}`}>
            {viaZernio ? 'Active transport' : 'Not in use'}
          </span>
        </div>
        <p className="mt-1 text-xs text-[var(--color-on-surface-variant)] leading-relaxed">
          With Zernio, each user connects their own Zernio account in Account → Zernio and publishes only to their own social
          accounts. There is no shared key: a user who has not connected cannot publish.
        </p>
      </div>

      {status?.message && (
        <div role={status.error ? 'alert' : 'status'} className={`ember-alert ${status.error ? 'ember-alert-error' : 'ember-alert-success'}`}>
          {status.error ? <AlertTriangle className="size-4 shrink-0 mt-0.5" /> : <CheckCircle2 className="size-4 shrink-0 mt-0.5" />}
          <div>
            <p className="text-sm">{status.message}</p>
            {status.error && <ErrorReference correlationId={status.correlationId} className="mt-1" />}
          </div>
        </div>
      )}

      <form
        onSubmit={onSave}
        className="rounded-[12px] border border-[var(--color-outline-variant)] bg-[var(--color-surface)] p-3.5 space-y-3"
      >
        <div>
          <label htmlFor="publish-transport" className="field-label">Transport</label>
          <select
            id="publish-transport"
            className="field-input"
            value={draft.transport}
            onChange={(e) => onDraftChange({ ...draft, transport: e.target.value as PublishTransport })}
          >
            <option value="direct">Direct platform APIs (OAuth per platform)</option>
            <option value="zernio">Zernio (each user&apos;s own account)</option>
          </select>
        </div>
        <button type="submit" disabled={busy} className="btn btn-secondary btn-sm">
          Save transport settings
        </button>
      </form>
    </section>
  );
}
