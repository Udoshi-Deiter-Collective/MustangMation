import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { ArrowLeft, CheckCircle2, CircleDot, Loader2 } from 'lucide-react';
import type { StageAction } from '../utils/stageActions';

/** Fills the window, so the bar sits at the bottom of short pages too. */
export const STAGE_PAGE = 'flex flex-col gap-8 min-h-[calc(100vh-8rem)]';

interface StageActionBarProps {
  testId: string;
  back?: { label: string; onClick: () => void };
  tone: StageAction<string>['tone'];
  status: ReactNode;
  /** Set when the status explains why the main button is disabled. */
  statusId?: string;
  detail?: ReactNode;
  /** At most one secondary button, then the main one. */
  children: ReactNode;
}

const TONE = {
  ready: { Icon: CheckCircle2, cls: 'text-[var(--color-success)]' },
  todo: { Icon: CircleDot, cls: 'text-[var(--color-primary-strong)]' },
  busy: { Icon: Loader2, cls: 'animate-spin text-[var(--color-on-surface-variant)]' },
} as const;

/** The same place on every stage: back on the left, where things stand, the next step on the right. */
export function StageActionBar({ testId, back, tone, status, statusId, detail, children }: StageActionBarProps) {
  const { Icon, cls } = TONE[tone];
  return (
    <footer
      data-testid={testId}
      className="sticky bottom-0 z-20 mt-auto -mb-8 -mx-4 sm:-mx-6 lg:-mx-8 xl:-mx-10 px-4 sm:px-6 lg:px-8 xl:px-10 py-3 bg-[var(--color-surface)] border-t border-[var(--color-outline-variant)] shadow-[var(--shadow-2)] flex flex-wrap items-center gap-x-4 gap-y-2"
    >
      {back && (
        <button type="button" onClick={back.onClick} className="btn btn-ghost shrink-0">
          <ArrowLeft className="size-4" aria-hidden="true" />
          {back.label}
        </button>
      )}
      <div className="flex-1 min-w-[200px] flex items-start gap-2">
        <Icon className={`size-4 shrink-0 mt-0.5 ${cls}`} aria-hidden="true" />
        <div className="min-w-0">
          <p id={statusId} role="status" data-testid="stage-status" className="text-sm text-[var(--color-on-surface)]">{status}</p>
          {detail && <div className="text-xs text-[var(--color-on-surface-variant)]">{detail}</div>}
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2 ml-auto">{children}</div>
    </footer>
  );
}

/**
 * The bar's main button. It keeps keyboard focus while it is unavailable: a natively disabled button drops focus to the
 * page body, and this one often becomes unavailable because it was just pressed.
 */
export function StageActionButton({ disabled = false, onClick, ...rest }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-disabled' | 'type'>) {
  return <button {...rest} type="button" aria-disabled={disabled} onClick={disabled ? undefined : onClick} />;
}
