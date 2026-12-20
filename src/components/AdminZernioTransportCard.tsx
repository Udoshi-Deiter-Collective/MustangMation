import type { ComponentProps, FormEvent } from 'react';
import { AlertTriangle, CheckCircle2, Loader2, RefreshCw } from 'lucide-react';
import type { PublishPlatformId, PublishTransport, PublishingAccountConfig, ServiceConnectivityResult } from '../types/admin';
import { AdminCredentialRow } from './AdminCredentialRow';
import { ErrorReference } from './ErrorReference';

const ZERNIO_PLATFORMS: ReadonlyArray<{ id: PublishPlatformId; label: string }> = [
  { id: 'youtube', label: 'YouTube' },
  { id: 'tiktok', label: 'TikTok' },
  { id: 'instagram', label: 'Instagram' },
  { id: 'facebook', label: 'Facebook' },
];

interface AdminZernioTransportCardProps {
  draft: PublishingAccountConfig;
  onDraftChange: (next: PublishingAccountConfig) => void;
  onSave: (event: FormEvent) => void;
  busy: boolean;
  credentialRow: Omit<ComponentProps<typeof AdminCredentialRow>, 'credentialId'>;
  probe?: ServiceConnectivityResult;
  testing: boolean;
  testDisabled: boolean;
  onTest: () => void;
  status?: { message: string; error: boolean; correlationId?: string };
}

function probeClass(probe: ServiceConnectivityResult): string {
  if (probe.ok) return 'bg-[var(--color-success-container)] text-[var(--color-on-success-container)]';
  if (probe.status === 'missing_credentials' || probe.status === 'rate_limited') {
    return 'bg-[var(--color-warning-container)] text-[var(--color-on-warning-container)]';
  }
  return 'bg-[var(--color-error-container)] text-[var(--color-on-error-container)]';
}

export function AdminZernioTransportCard({
  draft, onDraftChange, onSave, busy, credentialRow, probe, testing, testDisabled, onTest, status,
}: AdminZernioTransportCardProps) {
  const viaZernio = draft.transport === 'zernio';

  return (
    <section aria-labelledby="admin-zernio-heading" className="ember-card p-5 space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id="admin-zernio-heading" className="text-base font-semibold text-[var(--color-on-surface)]">Zernio</h2>
            <span className={`ember-badge ${viaZernio ? 'ember-badge-success' : 'ember-badge-neutral'}`}>
              {viaZernio ? 'Active transport' : 'Not in use'}
            </span>
          </div>
          <p className="mt-1 text-xs text-[var(--color-on-surface-variant)] leading-relaxed">
            Zernio holds the YouTube, TikTok, Instagram and Facebook connections, so the studio only needs one API key.
            Connect the accounts in the Zernio dashboard, then choose Zernio as the publishing transport here.
          </p>
        </div>
        <button
          type="button"
          disabled={testing || testDisabled}
          aria-busy={testing}
          onClick={onTest}
          className="btn btn-outline btn-sm shrink-0"
        >
          {testing ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
          Test Zernio connection
        </button>
      </div>

      {probe && (
        <div role={probe.ok ? 'status' : 'alert'} className={`rounded-[10px] px-3 py-2 text-xs font-medium ${probeClass(probe)}`}>
          {probe.message}
        </div>
      )}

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
            <option value="zernio">Zernio (accounts connected in the Zernio dashboard)</option>
          </select>
        </div>

        {viaZernio && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {ZERNIO_PLATFORMS.map((platform) => (
              <div key={platform.id}>
                <label htmlFor={`zernio-account-${platform.id}`} className="field-label">
                  {platform.label} Zernio account ID (optional)
                </label>
                <input
                  id={`zernio-account-${platform.id}`}
                  className="field-input font-mono text-xs"
                  placeholder="Auto-detect the single connected account"
                  pattern="[0-9a-f]{24}"
                  value={draft.zernioAccountIds?.[platform.id] ?? ''}
                  onChange={(e) =>
                    onDraftChange({
                      ...draft,
                      zernioAccountIds: { ...draft.zernioAccountIds, [platform.id]: e.target.value.trim() },
                    })
                  }
                />
              </div>
            ))}
          </div>
        )}

        <button type="submit" disabled={busy} className="btn btn-secondary btn-sm">
          Save transport settings
        </button>
      </form>

      <AdminCredentialRow credentialId="zernio" {...credentialRow} />
    </section>
  );
}
