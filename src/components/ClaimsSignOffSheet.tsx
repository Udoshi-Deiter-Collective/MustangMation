import { ExternalLink, Link2, Link2Off, Loader2, SearchCheck, ShieldCheck, SkipForward, TriangleAlert, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { useClaimsReview } from '../hooks/useClaimsReview';
import type { ClaimFlagView, ClaimsStatView, LinkCheckView } from '../types/claims';
import type { TopicProvenance } from '../types/provenance';
import { acknowledgementError, flagBadge, linkStatusText, linkSummary, safeHref, signOffHelper, uniqueLinkCount } from '../utils/claimsView';
import { useFocusTrap } from '../utils/useFocusTrap';
import { ErrorReference } from './ErrorReference';
import { useOptionalSessionUser } from './SessionUserContext';

interface ClaimsSignOffSheetProps {
  topicId: number;
  open: boolean;
  onClose: () => void;
  onSignedOff: (provenance: TopicProvenance) => void;
  /** Called after automated citation search attaches new sources so workspace & provenance refresh. */
  onCitationsUpdated?: () => void;
  returnFocusTo?: HTMLElement | null;
  /** Set while this browser has edits the server has not confirmed; sign-off waits so it never records an older revision. */
  savingEdits?: string | null;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}

function CitationRow({ citation, link, checking }: {
  citation: ClaimsStatView['citations'][number];
  link: LinkCheckView | undefined;
  checking: boolean;
}) {
  const href = safeHref(citation.url);
  const dead = link !== undefined && link.verdict !== 'ok' && link.verdict !== 'not_checked';
  const status = checking ? 'Checking' : link ? linkStatusText(link) : 'Not checked';
  const host = hostOf(citation.url);
  return (
    <li className="flex items-start justify-between gap-3 text-sm">
      <div className="min-w-0">
        <p className="flex items-center gap-1.5 font-medium text-[var(--color-on-surface)]">
          {dead ? <Link2Off className="size-4 shrink-0" aria-hidden="true" /> : <Link2 className="size-4 shrink-0" aria-hidden="true" />}
          <span className="break-words">{citation.title}</span>
        </p>
        <p className="text-xs text-[var(--color-on-surface-variant)]">
          {host ? `${host} · ` : ''}
          {citation.date} ({citation.dateKind})
        </p>
        <p data-testid="claims-link-status" className={`text-xs ${dead ? 'text-[var(--color-error)]' : 'text-[var(--color-on-surface-variant)]'}`}>
          {status}
        </p>
      </div>
      {href ? (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className="btn-icon btn-icon-sm shrink-0"
          aria-label={`Open ${citation.title} in a new tab`}
        >
          <ExternalLink className="size-4" aria-hidden="true" />
        </a>
      ) : null}
    </li>
  );
}

function FlagRow({ flag, onAcknowledge }: { flag: ClaimFlagView; onAcknowledge: (key: string, reason: string) => Promise<boolean> }) {
  const [editing, setEditing] = useState(false);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [touched, setTouched] = useState(false);
  const fieldId = useId();
  const helperId = useId();
  const badge = flagBadge(flag);
  const problem = acknowledgementError(reason);

  const save = async () => {
    setTouched(true);
    if (problem) return;
    setSaving(true);
    const ok = await onAcknowledge(flag.key, reason.trim());
    setSaving(false);
    if (ok) {
      setEditing(false);
      setReason('');
      setTouched(false);
    }
  };

  const accentBorder =
    flag.state === 'open'
      ? 'border-l-2 border-l-[var(--color-error)] bg-[var(--color-surface)]'
      : flag.state === 'fixed'
        ? 'border-l-2 border-l-[var(--color-success)] bg-[var(--color-surface-container-low)]/50'
        : 'border-l-2 border-l-[var(--color-outline)] bg-[var(--color-surface-container-low)]/50';

  return (
    <li
      data-testid="claims-flag"
      className={`space-y-2.5 rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] p-3.5 ${accentBorder}`}
    >
      <div className="flex items-start justify-between gap-3">
        <span className="ember-badge ember-badge-neutral ember-data min-h-[20px] px-2 text-[11px]">
          {flag.locationLabel}
        </span>
        <span className={`ember-badge ember-badge-${badge.tone} shrink-0`}>{badge.label}</span>
      </div>
      <blockquote
        className={`rounded-[var(--radius-sm)] border px-3 py-2 text-sm font-semibold break-words ${
          flag.state === 'open'
            ? 'border-[var(--color-on-warning-container)]/30 bg-[var(--color-warning-container)]/40 text-[var(--color-on-surface)]'
            : 'border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] text-[var(--color-on-surface)]'
        }`}
      >
        “{flag.quote}”
      </blockquote>
      <div className="space-y-1 text-sm">
        <p className="text-[var(--color-on-surface)]">{flag.issue}</p>
        {flag.suggestion ? (
          <p className="text-xs text-[var(--color-on-surface-variant)]">
            <span className="font-semibold text-[var(--color-on-surface)]">Suggestion:</span> {flag.suggestion}
          </p>
        ) : null}
      </div>
      {flag.state === 'acknowledged' && flag.acknowledgement ? (
        <p className="text-sm text-[var(--color-on-surface-variant)]">
          {flag.acknowledgement.reason}
          <span className="block text-xs">Acknowledged by {flag.acknowledgement.byLabel}</span>
        </p>
      ) : null}
      {flag.state === 'open' && !editing ? (
        <div className="space-y-1">
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-outline btn-sm" disabled aria-describedby={helperId}>
              Mark fixed
            </button>
            <button type="button" className="btn-outline btn-sm" onClick={() => setEditing(true)}>
              Acknowledge flag…
            </button>
          </div>
          <p id={helperId} className="text-xs text-[var(--color-on-surface-variant)]">Edit the text first, then it will resolve.</p>
        </div>
      ) : null}
      {flag.state === 'open' && editing ? (
        <div className="space-y-2">
          <label htmlFor={fieldId} className="field-label text-xs">Why is this wording acceptable?</label>
          <textarea
            id={fieldId}
            className="field-input w-full"
            rows={3}
            maxLength={300}
            value={reason}
            aria-invalid={touched && problem ? true : undefined}
            onChange={(e) => setReason(e.target.value)}
          />
          <div className="flex items-center justify-between text-xs text-[var(--color-on-surface-variant)]">
            <span role={touched && problem ? 'alert' : undefined} className={touched && problem ? 'text-[var(--color-error)]' : ''}>
              {touched && problem ? problem : ''}
            </span>
            <span>{reason.length}/300</span>
          </div>
          <div className="flex gap-2">
            <button type="button" className="btn-secondary btn-sm" disabled={saving} onClick={() => void save()}>
              {saving ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
              Save acknowledgement
            </button>
            <button type="button" className="btn-ghost btn-sm" disabled={saving} onClick={() => { setEditing(false); setReason(''); setTouched(false); }}>
              Discard
            </button>
          </div>
        </div>
      ) : null}
    </li>
  );
}

export function ClaimsSignOffSheet({
  topicId, open, onClose, onSignedOff, onCitationsUpdated, returnFocusTo, savingEdits = null,
}: ClaimsSignOffSheetProps) {
  const user = useOptionalSessionUser();
  const {
    review, loading, error, links, linksState, linksCooldown, checkLinks,
    findingCitations, findCitationsError, findCitations, acknowledge, signOff, skip, signedProvenance, reload,
  } = useClaimsReview(topicId, open);
  const [stale, setStale] = useState(false);
  const [noIdentity, setNoIdentity] = useState(false);
  const [signing, setSigning] = useState(false);
  const [skipping, setSkipping] = useState(false);
  const sheetRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  const helperId = useId();
  const onSignedOffRef = useRef(onSignedOff);
  onSignedOffRef.current = onSignedOff;

  useFocusTrap({
    active: open,
    containerRef: sheetRef,
    onEscape: onClose,
    initialFocusRef: titleRef,
    shouldRestoreFocus: () => {
      returnFocusTo?.focus();
      return !returnFocusTo;
    },
  });

  useEffect(() => {
    if (!open) {
      setStale(false);
      setNoIdentity(false);
    }
  }, [open]);

  useEffect(() => {
    if (signedProvenance) {
      onSignedOffRef.current(signedProvenance);
      onClose();
    }
    // onClose is intentionally omitted: only a new sign-off should close the sheet.
  }, [signedProvenance]);

  if (!open) return null;

  const checking = linksState === 'checking';
  const results = links ? Array.from(links.values()) : [];
  const totalLinks = review ? uniqueLinkCount(review.stats) : 0;
  const helper = review ? (savingEdits && review.hasContent ? savingEdits : signOffHelper(review)) : null;
  const unsourced = review?.stats.filter((s) => s.unsourced) ?? [];
  const busy = signing || skipping || findingCitations;
  const canSign = Boolean(review?.hasContent && review.openFlagCount === 0 && review.revision && !busy && !loading && !savingEdits);
  const canSkip = Boolean(user && !busy && !loading && !savingEdits);

  const handleSignOff = async () => {
    setSigning(true);
    setStale(false);
    setNoIdentity(false);
    const outcome = await signOff();
    setSigning(false);
    if (outcome === 'stale') setStale(true);
    if (outcome === 'no_identity') setNoIdentity(true);
  };

  const handleSkip = async () => {
    setSkipping(true);
    setStale(false);
    setNoIdentity(false);
    const outcome = await skip();
    setSkipping(false);
    if (outcome === 'stale') setStale(true);
    if (outcome === 'no_identity') setNoIdentity(true);
  };

  const handleFindCitations = async () => {
    const mode = unsourced.length > 0 ? 'unsourced' : 'all';
    const res = await findCitations(mode);
    if (res && res.addedCount > 0) {
      onCitationsUpdated?.();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end ember-modal-scrim"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={sheetRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid="claims-sheet"
        className="ember-modal flex h-screen max-h-screen w-full flex-col overflow-hidden p-0 lg:w-[560px]"
      >
        <div className="flex-1 space-y-6 overflow-y-auto p-6">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-2">
              <h2
                id={titleId}
                ref={titleRef}
                tabIndex={-1}
                className="flex items-center gap-2 text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)] outline-none"
              >
                <ShieldCheck className="size-5" aria-hidden="true" />
                Claims sign-off
              </h2>
              <p className="text-sm text-[var(--color-on-surface-variant)]">
                Confirm that every figure and claim in this video is accurate before it can be published. Edits to the research,
                script, on-screen labels or caption text will reset this sign-off.
              </p>
              {review?.revision ? <p className="font-mono text-xs text-[var(--color-on-surface-variant)]">Revision {review.revision.slice(0, 8)}</p> : null}
            </div>
            <button type="button" onClick={onClose} aria-label="Close claims sign-off" className="btn-icon btn-icon-sm shrink-0">
              <X className="size-4" aria-hidden="true" />
            </button>
          </div>

          {stale ? (
            <div role="alert" className="ember-alert-warning space-y-2">
              <p>The content changed while you were reviewing. Reload to review the latest version.</p>
              <button type="button" className="btn-secondary btn-sm" onClick={() => { setStale(false); reload(); }}>Reload review</button>
            </div>
          ) : null}
          {noIdentity ? (
            <div role="alert" className="ember-alert-error">
              Sign-off needs a named editor account. Sign in with your own account and try again.
            </div>
          ) : null}

          {loading && !review ? (
            <p role="status" className="flex items-center gap-2 text-sm text-[var(--color-on-surface-variant)]">
              <Loader2 className="size-4 animate-spin" aria-hidden="true" /> Loading claims…
            </p>
          ) : null}
          {error && !review ? (
            <div role="alert" className="ember-alert-error space-y-2">
              <p>Could not load the claims review.</p>
              <button type="button" className="btn-secondary btn-sm" onClick={reload}>Try again</button>
            </div>
          ) : null}

          {review && !review.hasContent ? (
            <div className="space-y-1">
              <p className="text-sm font-semibold text-[var(--color-on-surface)]">Nothing to sign off yet</p>
              <p className="text-sm text-[var(--color-on-surface-variant)]">Write the script and run research first.</p>
            </div>
          ) : null}

          {review?.hasContent ? (
            <>
              {/* Confidence & Grounding Summary Strip */}
              <div
                data-testid="claims-confidence-summary"
                className="grid grid-cols-3 gap-2 rounded-[var(--radius-lg)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-3"
              >
                <div className="min-w-0">
                  <p className="ember-overline text-[10px]">Sources</p>
                  <p className="mt-1 ember-data text-sm font-semibold text-[var(--color-on-surface)]">
                    {review.stats.length - unsourced.length}/{review.stats.length}
                  </p>
                  <p className="text-[11px] text-[var(--color-on-surface-variant)]">
                    {unsourced.length === 0 ? 'All sourced' : `${unsourced.length} unsourced`}
                  </p>
                </div>
                <div className="min-w-0 border-l border-[var(--color-outline-variant)] pl-2.5">
                  <p className="ember-overline text-[10px]">Claim flags</p>
                  <p
                    className={`mt-1 ember-data text-sm font-semibold ${
                      review.openFlagCount > 0 ? 'text-[var(--color-error)]' : 'text-[var(--color-success)]'
                    }`}
                  >
                    {review.openFlagCount} open
                  </p>
                  <p className="text-[11px] text-[var(--color-on-surface-variant)]">
                    {review.flags.length} total
                  </p>
                </div>
                <div className="min-w-0 border-l border-[var(--color-outline-variant)] pl-2.5">
                  <p className="ember-overline text-[10px]">Links</p>
                  <p className="mt-1 ember-data text-sm font-semibold text-[var(--color-on-surface)]">
                    {totalLinks === 0
                      ? 'None'
                      : checking
                        ? 'Checking…'
                        : linksState === 'done'
                          ? `${results.filter((r) => r.verdict === 'ok').length}/${totalLinks} live`
                          : `${totalLinks} total`}
                  </p>
                  <p className="text-[11px] text-[var(--color-on-surface-variant)]">
                    {totalLinks === 0
                      ? 'No sources linked'
                      : checking
                        ? 'Verifying URLs'
                        : linksState === 'done'
                          ? results.some((r) => r.verdict !== 'ok' && r.verdict !== 'not_checked')
                            ? `${results.filter((r) => r.verdict !== 'ok' && r.verdict !== 'not_checked').length} dead`
                            : 'Healthy'
                          : 'Informational'}
                  </p>
                </div>
              </div>

              <section className="space-y-3" aria-labelledby={`${titleId}-stats`}>
                <h3 id={`${titleId}-stats`} className="ember-overline">Stats and sources</h3>
                <div role="status" aria-live="polite" className="space-y-1">
                  <p className="text-sm text-[var(--color-on-surface)]">
                    {checking ? linkSummary([], true, totalLinks) : linksState === 'done' ? linkSummary(results, false) : ''}
                  </p>
                  {linksState === 'failed' ? (
                    <p className="text-sm text-[var(--color-error)]">
                      {linksCooldown ? 'Link checks were run a moment ago. Try again shortly.' : 'Could not check links. You can still sign off.'}
                    </p>
                  ) : null}
                </div>
                <p className="text-xs text-[var(--color-on-surface-variant)]">Link checks are for your information. They never block sign-off.</p>
                <div className="flex flex-wrap items-center gap-2">
                  {review.stats.length > 0 ? (
                    <button
                      type="button"
                      data-testid="claims-find-citations"
                      className={unsourced.length > 0 ? 'btn-secondary btn-sm' : 'btn-outline btn-sm'}
                      disabled={busy || Boolean(savingEdits)}
                      aria-busy={findingCitations}
                      onClick={() => void handleFindCitations()}
                    >
                      {findingCitations ? (
                        <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                      ) : (
                        <SearchCheck className="size-4" aria-hidden="true" />
                      )}
                      {findingCitations
                        ? 'Finding citations…'
                        : unsourced.length > 0
                          ? 'Find citations'
                          : 'Find more citations'}
                    </button>
                  ) : null}
                  <button type="button" className="btn-ghost btn-sm" disabled={checking || findingCitations} onClick={() => void checkLinks()}>
                    {checking ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
                    {linksState === 'failed' ? 'Try again' : 'Check links again'}
                  </button>
                </div>
                {findCitationsError ? (
                  <div role="alert" data-testid="claims-find-citations-error" className="ember-alert-error space-y-1 text-xs">
                    <p>{findCitationsError.message}</p>
                    <ErrorReference correlationId={findCitationsError.correlationId} />
                  </div>
                ) : null}
                <ul className="space-y-3">
                  {review.stats.map((stat) => (
                    <li key={stat.index} data-testid="claims-stat" className="space-y-2 rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] p-3">
                      <div className="flex items-start justify-between gap-3">
                        <p className="text-sm font-semibold text-[var(--color-on-surface)] break-words">{stat.value} {stat.label}</p>
                        {stat.unsourced ? (
                          <span className="ember-badge ember-badge-warning inline-flex shrink-0 items-center gap-1">
                            <TriangleAlert className="size-3" aria-hidden="true" /> Unsourced
                          </span>
                        ) : (
                          <span className="ember-badge ember-badge-success shrink-0">Sourced ({stat.citations.length})</span>
                        )}
                      </div>
                      {stat.unsourced ? (
                        <p className="text-xs text-[var(--color-on-surface-variant)]">No source is attached to this stat. You can still sign off; it is recorded.</p>
                      ) : null}
                      {stat.citations.length > 0 ? (
                        <ul className="space-y-2">
                          {stat.citations.map((citation, i) => (
                            <CitationRow key={`${stat.index}:${i}`} citation={citation} link={links?.get(citation.url)} checking={checking} />
                          ))}
                        </ul>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </section>

              <section className="space-y-3" aria-labelledby={`${titleId}-flags`}>
                <h3 id={`${titleId}-flags`} className="ember-overline">Claim flags</h3>
                <div role="status" aria-live="polite" className="sr-only">
                  {review.openFlagCount > 0 ? `${review.openFlagCount} flags need a decision.` : 'All claim flags resolved.'}
                </div>
                {review.flags.length === 0 ? (
                  <p className="text-sm text-[var(--color-on-surface-variant)]">No wording flags. The critic found no absolute or over-precise claims.</p>
                ) : (
                  <ul className="space-y-3">
                    {review.flags.map((flag) => <FlagRow key={flag.key} flag={flag} onAcknowledge={acknowledge} />)}
                  </ul>
                )}
              </section>

              {unsourced.length > 0 ? (
                <section className="space-y-2" aria-labelledby={`${titleId}-unsourced`}>
                  <h3 id={`${titleId}-unsourced`} className="ember-overline">Accepted without a source</h3>
                  <p className="text-sm text-[var(--color-on-surface)]">
                    You are accepting {unsourced.length} {unsourced.length === 1 ? 'stat' : 'stats'} without a source:
                  </p>
                  <ul className="list-disc pl-5 text-sm text-[var(--color-on-surface)]">
                    {unsourced.map((s) => <li key={s.index}>{s.value} {s.label}</li>)}
                  </ul>
                </section>
              ) : null}
            </>
          ) : null}
        </div>

        <div className="sticky bottom-0 space-y-2 border-t border-[var(--color-outline-variant)] bg-[var(--color-surface)] p-4">
          {helper && review?.hasContent ? (
            <p id={helperId} className="text-sm text-[var(--color-on-surface-variant)]">{helper}</p>
          ) : null}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button type="button" className="btn-outline" onClick={onClose}>Cancel</button>
            {user ? (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  data-testid="claims-skip"
                  className="btn-outline"
                  disabled={!canSkip}
                  aria-busy={skipping}
                  onClick={() => void handleSkip()}
                >
                  {skipping ? (
                    <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                  ) : (
                    <SkipForward className="size-4" aria-hidden="true" />
                  )}
                  Skip claims
                </button>
                <button
                  type="button"
                  data-testid="claims-signoff"
                  className="btn-primary"
                  disabled={!canSign}
                  aria-describedby={helper && review?.hasContent ? helperId : undefined}
                  onClick={() => void handleSignOff()}
                >
                  {signing ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
                  Sign off claims
                </button>
              </div>
            ) : null}
          </div>
          {user ? <p className="text-xs text-[var(--color-on-surface-variant)]">Recorded as {user.displayName}.</p> : null}
        </div>
      </div>
    </div>
  );
}
