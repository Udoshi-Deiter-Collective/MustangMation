import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode, type RefObject } from 'react';
import { AlertTriangle, Copy, Loader2, MoreHorizontal } from 'lucide-react';
import type { OneTimeLinkIssued, Role, UserSummary } from '../types/auth';
import {
  accessStateLabel,
  canDemote,
  canDisable,
  changeRole,
  createInvite,
  createResetLink,
  disableUser,
  enableUser,
  isLastActiveAdmin,
  listUsers,
  reissueInvite,
  revokeInvite,
  revokeUserSessions,
  type UserListFilter,
} from '../utils/adminUsersApi';
import { StudioApiError, toErrorNotice, type ErrorNotice } from '../utils/apiError';
import { emitSessionStale } from '../utils/sessionEvents';
import { pushToast } from '../utils/toast';
import { useFocusTrap } from '../utils/useFocusTrap';
import { ErrorReference } from './ErrorReference';
import { useSessionUser } from './SessionUserContext';

const LAST_ADMIN_COPY = "You can't disable or demote the last active admin. Make someone else an admin first.";
const SELF_DISABLE_TITLE = 'Ask another admin to disable your account.';
const ROLE_HELPERS: Record<Role, string> = {
  editor: 'Editor: all production work and publishing.',
  admin:
    'Admin: everything an editor can do, plus credentials, providers, users, Import, Export, deleting render artifacts and the audit trail.',
};
const FILTERS: Array<{ id: UserListFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'active', label: 'Active' },
  { id: 'invited', label: 'Invited' },
  { id: 'disabled', label: 'Disabled' },
];

type Dialog =
  | { kind: 'invite' }
  | { kind: 'reissue' | 'revoke-invite' | 'role' | 'disable' | 'sessions' | 'reset'; user: UserSummary };

interface LinkReady {
  kind: 'invite' | 'reset';
  email: string;
  link: OneTimeLinkIssued;
}

// Guard copy mirrors the server 409s so the message is identical whichever side catches it first.
function failureNotice(err: unknown, verb: string): ErrorNotice {
  if (err instanceof StudioApiError) {
    if (err.code === 'LAST_ADMIN') return { message: LAST_ADMIN_COPY, correlationId: err.correlationId };
    if (err.code === 'SELF_ACTION') return { message: SELF_DISABLE_TITLE, correlationId: err.correlationId };
    if (err.code === 'DUPLICATE_EMAIL') {
      return {
        message: 'An account with that email already exists. Open it from the list to change its role or re-enable it.',
        correlationId: err.correlationId,
      };
    }
  }
  const notice = toErrorNotice(err, '');
  return { message: `Could not ${verb}. ${notice.message}`.trim(), correlationId: notice.correlationId };
}

function RoleBadge({ role }: { role: Role }) {
  return <span className={`ember-badge ${role === 'admin' ? 'ember-badge-brand' : 'ember-badge-neutral'}`}>{role}</span>;
}

function StatusBadge({ user }: { user: UserSummary }) {
  const tone: Record<UserSummary['accessState'], string> = {
    active: 'ember-badge-success',
    invited: 'ember-badge-warning',
    invite_expired: 'ember-badge-neutral',
    disabled: 'ember-badge-error',
  };
  const head: Record<UserSummary['accessState'], string> = {
    active: 'Active',
    invited: 'Invited',
    invite_expired: 'Expired invite',
    disabled: 'Disabled',
  };
  return <span className={`ember-badge ${tone[user.accessState]}`}>{head[user.accessState]}</span>;
}

function relativeActive(iso: string | null): string {
  if (!iso) return 'Never';
  const ms = Date.now() - new Date(iso).getTime();
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} days ago`;
}

function BusyLabel({ busy, children }: { busy: boolean; children: ReactNode }) {
  return (
    <>
      {busy && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
      {children}
    </>
  );
}

function ModalShell({
  titleId,
  title,
  onClose,
  alert,
  children,
  role = 'dialog',
  dismissible = true,
  initialFocusRef,
}: {
  titleId: string;
  title: string;
  onClose: () => void;
  alert?: boolean;
  children: ReactNode;
  role?: 'dialog' | 'alertdialog';
  /** False when closing would lose something unrecoverable: Esc and scrim clicks are inert, only explicit buttons close. */
  dismissible?: boolean;
  initialFocusRef?: RefObject<HTMLElement | null>;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useFocusTrap({ active: true, containerRef: ref, onEscape: dismissible ? onClose : () => undefined, initialFocusRef });
  return (
    <div
      role={alert ? 'alertdialog' : role}
      aria-modal="true"
      aria-labelledby={titleId}
      className="fixed inset-0 z-50 flex items-center justify-center ember-modal-scrim p-4"
      onClick={(event) => {
        if (dismissible && event.target === event.currentTarget) onClose();
      }}
    >
      <div ref={ref} className="ember-modal w-full max-w-[480px] max-h-[calc(100vh-32px)] overflow-y-auto space-y-4">
        <h2 id={titleId} className="text-[20px] leading-[28px] font-semibold text-[var(--color-on-surface)]">
          {title}
        </h2>
        {children}
      </div>
    </div>
  );
}

function ErrorLine({ notice }: { notice: ErrorNotice | null }) {
  if (!notice) return null;
  return (
    <p role="alert" className="text-xs font-semibold text-[var(--color-error)]">
      {notice.message} <ErrorReference correlationId={notice.correlationId} />
    </p>
  );
}

function SegmentedRole({ value, onChange, disabled, labelledBy }: { value: Role; onChange: (r: Role) => void; disabled?: boolean; labelledBy: string }) {
  return (
    <div role="radiogroup" aria-labelledby={labelledBy} className="ember-segmented">
      {(['editor', 'admin'] as const).map((r) => (
        <button
          key={r}
          type="button"
          role="radio"
          aria-checked={value === r}
          disabled={disabled}
          onClick={() => onChange(r)}
          className={`ember-segmented-btn ${value === r ? 'ember-segmented-btn-active' : ''}`}
        >
          {r === 'editor' ? 'Editor' : 'Admin'}
        </button>
      ))}
    </div>
  );
}

function LinkReadyPanel({ ready, onDone, copyRef }: { ready: LinkReady; onDone: () => void; copyRef: RefObject<HTMLButtonElement | null> }) {
  const fieldRef = useRef<HTMLInputElement>(null);
  const [hours, setHours] = useState(() => Math.max(1, Math.round((new Date(ready.link.expiresAt).getTime() - Date.now()) / 3_600_000)));
  useEffect(() => {
    // Initial focus on the Copy button is set by the modal's focus trap (initialFocusRef), which runs after this.
    setHours(Math.max(1, Math.round((new Date(ready.link.expiresAt).getTime() - Date.now()) / 3_600_000)));
  }, [ready.link.expiresAt]);
  const expires = new Date(ready.link.expiresAt).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
  const copyLabel = ready.kind === 'invite' ? 'Copy invite link' : 'Copy reset link';

  async function copy() {
    try {
      await navigator.clipboard.writeText(ready.link.url);
      pushToast(ready.kind === 'invite' ? 'Invite link copied.' : 'Reset link copied.', 'success');
    } catch {
      fieldRef.current?.focus();
      fieldRef.current?.select();
      pushToast('Press Ctrl+C to copy.');
    }
  }

  return (
    <>
      <p className="text-sm text-[var(--color-on-surface-variant)]">
        Send this link to {ready.email}. It works once and expires {expires} ({hours} {hours === 1 ? 'hour' : 'hours'} from now). We don&apos;t send email.
      </p>
      <label htmlFor="one-time-link" className="sr-only">
        One-time link
      </label>
      <input
        id="one-time-link"
        ref={fieldRef}
        readOnly
        autoComplete="off"
        spellCheck={false}
        value={ready.link.url}
        onFocus={(e) => e.currentTarget.select()}
        className="field-input font-mono text-xs"
      />
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className="btn btn-outline" onClick={onDone}>
          Done
        </button>
        <button ref={copyRef} type="button" className="btn btn-secondary" onClick={() => void copy()}>
          <Copy className="size-4" aria-hidden="true" />
          {copyLabel}
        </button>
      </div>
    </>
  );
}

function InviteDialog({ onClose, onIssued }: { onClose: () => void; onIssued: (r: LinkReady) => void }) {
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('editor');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorNotice | null>(null);
  const idBase = useId();

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await createInvite({ displayName: displayName.trim(), email: email.trim(), role });
      onIssued({ kind: 'invite', email: res.user.email, link: res.link });
    } catch (err) {
      setError(failureNotice(err, 'create the invite'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalShell titleId={`${idBase}-t`} title="Invite someone" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <div>
          <label htmlFor={`${idBase}-n`} className="field-label text-xs">
            Name
          </label>
          <input id={`${idBase}-n`} required autoComplete="off" value={displayName} onChange={(e) => setDisplayName(e.target.value)} className="field-input mt-1" />
        </div>
        <div>
          <label htmlFor={`${idBase}-e`} className="field-label text-xs">
            Email
          </label>
          <input
            id={`${idBase}-e`}
            type="email"
            required
            autoComplete="off"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            aria-invalid={error?.message.startsWith('An account') ? true : undefined}
            className="field-input mt-1"
          />
        </div>
        <div>
          <p id={`${idBase}-r`} className="field-label text-xs">
            Role
          </p>
          <div className="mt-1">
            <SegmentedRole value={role} onChange={setRole} labelledBy={`${idBase}-r`} />
          </div>
          <p className="mt-2 text-xs text-[var(--color-on-surface-variant)]">{ROLE_HELPERS[role]}</p>
        </div>
        <ErrorLine notice={error} />
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className="btn btn-outline" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy || !displayName.trim() || !email.trim()} aria-busy={busy}>
            <BusyLabel busy={busy}>Create invite link</BusyLabel>
          </button>
        </div>
      </form>
    </ModalShell>
  );
}

function ActionDialog({
  dialog,
  onClose,
  onLink,
  onDone,
}: {
  dialog: Exclude<Dialog, { kind: 'invite' }>;
  onClose: () => void;
  onLink: (r: LinkReady) => void;
  onDone: () => void;
}) {
  const { user } = dialog;
  const idBase = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorNotice | null>(null);
  const [role, setRole] = useState<Role>(user.role);
  const cancelRef = useRef<HTMLButtonElement>(null);

  const meta = {
    reissue: { title: `Re-issue link for ${user.email}?`, body: 'The previous link stops working.', confirm: 'Re-issue link', destructive: false, verb: 're-issue the link' },
    'revoke-invite': {
      title: `Revoke invite for ${user.email}?`,
      body: 'The link stops working and the invite is marked revoked. It stays in the audit trail.',
      confirm: 'Revoke invite',
      destructive: true,
      verb: 'revoke the invite',
    },
    role: { title: `Change role for ${user.displayName}`, body: '', confirm: 'Save role', destructive: false, verb: 'change the role' },
    disable: {
      title: `Disable ${user.displayName}?`,
      body: "They'll be signed out everywhere and their MCP tokens stop working on the next request. Their work and history stay. You can re-enable them later.",
      confirm: 'Disable account',
      destructive: true,
      verb: 'disable the account',
    },
    sessions: {
      title: `Sign ${user.displayName} out everywhere?`,
      body: `Ends all ${user.activeSessions} ${user.activeSessions === 1 ? 'session' : 'sessions'} on the next request.`,
      confirm: 'Revoke sessions',
      destructive: true,
      verb: 'revoke sessions',
    },
    reset: {
      title: `Create a reset link for ${user.displayName}?`,
      body: 'This signs them out everywhere and gives you a one-time link to send them.',
      confirm: 'Create reset link',
      destructive: false,
      verb: 'create the reset link',
    },
  }[dialog.kind];

  const self = useSessionUser();

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      switch (dialog.kind) {
        case 'reissue': {
          const res = await reissueInvite(user.id);
          onLink({ kind: 'invite', email: res.user.email, link: res.link });
          return;
        }
        case 'reset': {
          const res = await createResetLink(user.id);
          pushToast('Reset link created.', 'success');
          onLink({ kind: 'reset', email: res.user.email, link: res.link });
          return;
        }
        case 'revoke-invite':
          await revokeInvite(user.id);
          pushToast(`Invite for ${user.email} revoked.`, 'success');
          break;
        case 'role':
          await changeRole(user.id, role);
          pushToast('Role updated.', 'success');
          // Own role changed: the session's role is fixed at sign-in, so re-read it to drop admin controls now (IN-C07).
          if (user.id === self.id) emitSessionStale();
          break;
        case 'disable':
          await disableUser(user.id);
          pushToast(`${user.displayName} disabled.`, 'success');
          break;
        case 'sessions':
          await revokeUserSessions(user.id);
          pushToast('Sessions revoked.', 'success');
          break;
      }
      onDone();
    } catch (err) {
      setError(failureNotice(err, meta.verb));
    } finally {
      setBusy(false);
    }
  }

  const demoting = dialog.kind === 'role' && user.role === 'admin' && role === 'editor';
  const confirmDisabled = busy || (dialog.kind === 'role' && role === user.role);

  return (
    <ModalShell titleId={`${idBase}-t`} title={meta.title} onClose={onClose} alert={meta.destructive}>
      {dialog.kind === 'role' ? (
        <div className="space-y-2">
          <p id={`${idBase}-r`} className="field-label text-xs">
            Role
          </p>
          <SegmentedRole value={role} onChange={setRole} labelledBy={`${idBase}-r`} />
          <p className="text-xs text-[var(--color-on-surface-variant)]">{ROLE_HELPERS[role]}</p>
          {demoting && <p className="text-xs font-semibold text-[var(--color-on-surface)]">They will lose access to Admin, Export and Import immediately.</p>}
        </div>
      ) : (
        <p className="text-sm text-[var(--color-on-surface-variant)]">{meta.body}</p>
      )}
      <ErrorLine notice={error} />
      <div className="flex flex-wrap justify-end gap-2">
        <button ref={cancelRef} type="button" className="btn btn-outline" onClick={onClose} autoFocus>
          Cancel
        </button>
        <button
          type="button"
          className={`btn ${meta.destructive ? 'btn-destructive' : dialog.kind === 'role' ? 'btn-secondary' : 'btn-outline'}`}
          disabled={confirmDisabled}
          aria-busy={busy}
          onClick={() => void confirm()}
        >
          <BusyLabel busy={busy}>{meta.confirm}</BusyLabel>
        </button>
      </div>
    </ModalShell>
  );
}

interface MenuItem {
  label: string;
  onSelect: () => void;
  disabled?: boolean;
  title?: string;
}

function MoreMenu({ user, items }: { user: UserSummary; items: MenuItem[] }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState({ top: 0, right: 0 });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const close = useCallback((restore: boolean) => {
    setOpen(false);
    if (restore) triggerRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return;
    const place = () => {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (rect) setPos({ top: rect.bottom + 4, right: window.innerWidth - rect.right });
    };
    place();
    menuRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
    const onDown = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node) && !triggerRef.current?.contains(e.target as Node)) close(false);
    };
    // Follow the trigger instead of closing: the browser's own scroll clamp (when a filtered list shrinks) fires a
    // scroll event the user never made, which used to snap the menu shut under them.
    const onScroll = () => {
      if (!triggerRef.current?.isConnected) close(false);
      else place();
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [open, close]);

  function onKeyDown(event: React.KeyboardEvent) {
    if (event.key === 'Escape') {
      event.stopPropagation();
      close(true);
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const buttons = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []);
    if (buttons.length === 0) return;
    const idx = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === 'ArrowDown' ? (idx + 1) % buttons.length : (idx - 1 + buttons.length) % buttons.length;
    buttons[next].focus();
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="btn-icon border border-[var(--color-outline-variant)]"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`More actions for ${user.displayName}`}
        title={`More actions for ${user.displayName}`}
        onClick={() => setOpen((v) => !v)}
      >
        <MoreHorizontal className="size-4" aria-hidden="true" />
      </button>
      {open && (
        <div
          ref={menuRef}
          role="menu"
          aria-label={`Actions for ${user.displayName}`}
          onKeyDown={onKeyDown}
          style={{ position: 'fixed', top: pos.top, right: pos.right }}
          className="z-50 min-w-[200px] rounded-[var(--radius-lg)] border border-[var(--color-outline-variant)] bg-[var(--color-surface)] p-1 shadow-[var(--shadow-2)]"
        >
          {items.map((item) => (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              disabled={item.disabled}
              title={item.title}
              onClick={() => {
                close(false);
                item.onSelect();
              }}
              className="w-full text-left text-sm px-3 py-2 rounded-[var(--radius-md)] text-[var(--color-on-surface)] hover:bg-[var(--color-surface-container-low)] focus-visible:bg-[var(--color-surface-container-low)] disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
    </>
  );
}

function RowActions({
  user,
  selfId,
  activeAdminCount,
  busyId,
  onDialog,
  onEnable,
}: {
  user: UserSummary;
  selfId: string;
  activeAdminCount: number;
  busyId: string | null;
  onDialog: (d: Dialog) => void;
  onEnable: (u: UserSummary) => void;
}) {
  const lastAdmin = isLastActiveAdmin(user, activeAdminCount);
  const isSelf = user.id === selfId;
  const disableAllowed = canDisable(user, selfId, activeAdminCount);
  const disableTitle = isSelf ? SELF_DISABLE_TITLE : lastAdmin ? LAST_ADMIN_COPY : undefined;
  const rowBusy = busyId === user.id;

  let primary: { label: string; onClick: () => void; disabled?: boolean; title?: string } | null = null;
  let items: MenuItem[] = [];
  if (user.status === 'active') {
    const demoteOk = canDemote(user, activeAdminCount);
    primary = {
      label: 'Change role',
      onClick: () => onDialog({ kind: 'role', user }),
      disabled: !demoteOk && user.role === 'admin',
      title: !demoteOk ? LAST_ADMIN_COPY : undefined,
    };
    items = [
      { label: 'Disable account', onSelect: () => onDialog({ kind: 'disable', user }), disabled: !disableAllowed, title: disableTitle },
      { label: 'Revoke sessions', onSelect: () => onDialog({ kind: 'sessions', user }) },
      { label: 'Reset password', onSelect: () => onDialog({ kind: 'reset', user }) },
    ];
  } else if (user.status === 'invited') {
    primary = { label: 'Re-issue link', onClick: () => onDialog({ kind: 'reissue', user }) };
    items = [{ label: 'Revoke invite', onSelect: () => onDialog({ kind: 'revoke-invite', user }) }];
  } else {
    primary = { label: 'Re-enable account', onClick: () => onEnable(user) };
    items = [{ label: 'Reset password', onSelect: () => onDialog({ kind: 'reset', user }) }];
  }

  return (
    <div className="flex items-center justify-end gap-2">
      <button type="button" className="btn btn-outline btn-sm" disabled={primary.disabled || rowBusy} title={primary.title} aria-busy={rowBusy} onClick={primary.onClick}>
        <BusyLabel busy={rowBusy}>{primary.label}</BusyLabel>
      </button>
      <MoreMenu user={user} items={items} />
    </div>
  );
}

export function AdminUsersSection() {
  const self = useSessionUser();
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [filter, setFilter] = useState<UserListFilter>('all');
  const [users, setUsers] = useState<UserSummary[] | null>(null);
  const linkCopyRef = useRef<HTMLButtonElement>(null);
  const [activeAdminCount, setActiveAdminCount] = useState(0);
  const [loadError, setLoadError] = useState<ErrorNotice | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [linkReady, setLinkReady] = useState<LinkReady | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const seq = useRef(0);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(query), 300);
    return () => window.clearTimeout(timer);
  }, [query]);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    setLoadError(null);
    try {
      const res = await listUsers({ query: debounced, filter });
      if (mine !== seq.current) return;
      setUsers(res.users);
      setActiveAdminCount(res.activeAdminCount);
    } catch (err) {
      if (mine !== seq.current) return;
      setLoadError(toErrorNotice(err, 'Could not load users.'));
    }
  }, [debounced, filter]);

  useEffect(() => {
    void load();
  }, [load]);

  async function enable(user: UserSummary) {
    setBusyId(user.id);
    try {
      await enableUser(user.id);
      pushToast(`${user.displayName} can sign in again. They'll need a new password link if you reset it.`, 'success');
      await load();
    } catch (err) {
      const notice = failureNotice(err, 're-enable the account');
      pushToast(notice.message, 'error', { correlationId: notice.correlationId });
    } finally {
      setBusyId(null);
    }
  }

  function closeLinkReady() {
    // The link lives only in this state; clearing it is the only cleanup needed.
    if (linkReady?.kind === 'invite') pushToast(`Invite created for ${linkReady.email}.`, 'success');
    setLinkReady(null);
    setDialog(null);
    void load();
  }

  const headingId = 'users-access-title';
  const unfiltered = !debounced && filter === 'all';
  const onlySelf = users !== null && users.length > 0 && users.every((u) => u.id === self.id);
  const showEmpty = users !== null && unfiltered && (users.length === 0 || onlySelf);

  const rows = (users ?? []).map((u) => ({ u }));
  const actionProps = { selfId: self.id, activeAdminCount, busyId, onDialog: setDialog, onEnable: (u: UserSummary) => void enable(u) };
  const nameCell = (u: UserSummary) => (
    <span className="flex items-center gap-2 min-w-0">
      <span className="truncate font-semibold">{u.displayName}</span>
      {u.id === self.id && <span className="ember-badge ember-badge-info">You</span>}
    </span>
  );

  return (
    <div className="space-y-6" aria-labelledby={headingId}>
      <div className="pb-5 border-b border-[var(--color-outline-variant)]">
        <p className="ember-overline text-[var(--color-primary-strong)]">Users &amp; access</p>
        <h1 id={headingId} className="mt-1 text-[20px] leading-[28px] font-semibold text-[var(--color-on-surface)]">
          People who can use this studio
        </h1>
        <p className="mt-2 max-w-[68ch] text-sm text-[var(--color-on-surface-variant)]">
          Invite people with a one-time link. Accounts are disabled, never deleted, so history and authorship stay intact.
        </p>
      </div>

      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label htmlFor="users-search" className="field-label text-xs">
              Search users
            </label>
            <input
              id="users-search"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search name or email"
              autoComplete="off"
              className="field-input mt-1 w-[260px] max-w-full"
            />
          </div>
          <div role="radiogroup" aria-label="Filter users" className="ember-segmented">
            {FILTERS.map((f) => (
              <button
                key={f.id}
                type="button"
                role="radio"
                aria-checked={filter === f.id}
                onClick={() => setFilter(f.id)}
                className={`ember-segmented-btn ${filter === f.id ? 'ember-segmented-btn-active' : ''}`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>
        <button type="button" className="btn btn-primary" onClick={() => setDialog({ kind: 'invite' })}>
          Create invite
        </button>
      </div>

      {loadError && (
        <div role="alert" className="ember-alert ember-alert-error">
          <AlertTriangle className="size-4 shrink-0 mt-0.5" aria-hidden="true" />
          <div className="flex-1">
            <p className="text-sm font-semibold">{loadError.message}</p>
            <ErrorReference correlationId={loadError.correlationId} className="mt-1" />
            <button type="button" className="btn btn-outline btn-sm mt-2" onClick={() => void load()}>
              Retry loading
            </button>
          </div>
        </div>
      )}

      {users === null && !loadError && (
        <div className="ember-card p-8 flex items-center gap-3 text-sm text-[var(--color-on-surface-variant)]" role="status">
          <Loader2 className="size-4 animate-spin text-[var(--color-primary-strong)]" aria-hidden="true" />
          Loading users…
        </div>
      )}

      {users !== null && users.length === 0 && !unfiltered && (
        <div className="ember-card p-8 text-sm text-[var(--color-on-surface-variant)]" role="status">
          No users match &quot;{debounced}&quot;. Clear the search or change the filter.
        </div>
      )}

      {users !== null && users.length > 0 && (
        <>
          <div className="ember-card overflow-x-auto hidden md:block">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs font-semibold text-[var(--color-on-surface-variant)] bg-[var(--color-table-header-bg)]">
                  <th scope="col" className="px-4 py-3">Name</th>
                  <th scope="col" className="px-4 py-3">Email</th>
                  <th scope="col" className="px-4 py-3">Role</th>
                  <th scope="col" className="px-4 py-3">Status</th>
                  <th scope="col" className="px-4 py-3">Last active</th>
                  <th scope="col" className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ u }) => (
                  <tr key={u.id} className="h-12 border-t border-[var(--color-outline-variant)] hover:bg-[var(--color-table-row-hover)]">
                    <td className="px-4 py-2 max-w-[220px]">{nameCell(u)}</td>
                    <td className="px-4 py-2 text-[var(--color-on-surface-variant)]">{u.email}</td>
                    <td className="px-4 py-2"><RoleBadge role={u.role} /></td>
                    <td className="px-4 py-2">
                      <StatusBadge user={u} />
                      {(u.accessState === 'invited' || u.accessState === 'invite_expired') && (
                        <p className="mt-1 text-xs text-[var(--color-on-surface-variant)]">{accessStateLabel(u)}</p>
                      )}
                    </td>
                    <td className="px-4 py-2 text-[var(--color-on-surface-variant)]">{relativeActive(u.lastActiveAt)}</td>
                    <td className="px-4 py-2">
                      <RowActions user={u} {...actionProps} />
                      {isLastActiveAdmin(u, activeAdminCount) && (
                        <p className="mt-1 text-xs text-right text-[var(--color-on-surface-variant)]">{LAST_ADMIN_COPY}</p>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <ul className="space-y-3 md:hidden" aria-label="Users">
            {rows.map(({ u }) => (
              <li key={u.id} className="ember-card p-4 space-y-2">
                <div className="flex items-center justify-between gap-2">{nameCell(u)}<RoleBadge role={u.role} /></div>
                <p className="text-xs text-[var(--color-on-surface-variant)] break-all">{u.email}</p>
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge user={u} />
                  <span className="text-xs text-[var(--color-on-surface-variant)]">
                    {u.accessState === 'invited' || u.accessState === 'invite_expired' ? accessStateLabel(u) : `Last active ${relativeActive(u.lastActiveAt)}`}
                  </span>
                </div>
                <RowActions user={u} {...actionProps} />
                {isLastActiveAdmin(u, activeAdminCount) && (
                  <p className="text-xs text-[var(--color-on-surface-variant)]">{LAST_ADMIN_COPY}</p>
                )}
              </li>
            ))}
          </ul>
        </>
      )}

      {showEmpty && (
        <div className="ember-card p-12 text-center">
          <p className="text-[20px] leading-[28px] font-semibold text-[var(--color-on-surface)]">No one else is here yet</p>
          <p className="mt-2 text-sm text-[var(--color-on-surface-variant)]">
            Create an invite to add your first editor. You&apos;ll get a link to send them.
          </p>
        </div>
      )}

      {dialog?.kind === 'invite' && !linkReady && (
        <InviteDialog onClose={() => setDialog(null)} onIssued={setLinkReady} />
      )}
      {dialog && dialog.kind !== 'invite' && !linkReady && (
        <ActionDialog
          dialog={dialog}
          onClose={() => setDialog(null)}
          onLink={setLinkReady}
          onDone={() => {
            setDialog(null);
            void load();
          }}
        />
      )}
      {linkReady && (
        <ModalShell
          titleId="link-ready-title"
          title={linkReady.kind === 'invite' ? 'Invite link ready' : 'Reset link ready'}
          onClose={closeLinkReady}
          // The link exists only in this state and cannot be fetched again: only Done closes it (IN-C04).
          dismissible={false}
          initialFocusRef={linkCopyRef}
        >
          <LinkReadyPanel ready={linkReady} onDone={closeLinkReady} copyRef={linkCopyRef} />
        </ModalShell>
      )}
    </div>
  );
}
