import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { AlertTriangle, Copy, Loader2 } from 'lucide-react';
import type { McpTokenSummary } from '../types/auth';
import { createToken, listTokens, relativeTime, revokeToken, tokenPrefixLabel } from '../utils/accountApi';
import { toErrorNotice } from '../utils/apiError';
import { pushErrorToast, pushToast } from '../utils/toast';
import { useFocusTrap } from '../utils/useFocusTrap';
import { useSessionUser } from './SessionUserContext';

type Dialog = 'none' | 'create' | 'secret';

/** Matches the server limit on trimmed token names (server/auth/mcpTokens.ts). */
const TOKEN_NAME_MAX_LENGTH = 60;

export function AccountTokensSection() {
  const user = useSessionUser();
  const [tokens, setTokens] = useState<McpTokenSummary[] | null>(null);
  const [dialog, setDialog] = useState<Dialog>('none');
  const [name, setName] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  // The secret lives only here and is blanked on close; never stored, logged or toasted.
  const [secret, setSecret] = useState('');
  const [copied, setCopied] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<McpTokenSummary | null>(null);
  const [revoking, setRevoking] = useState(false);

  const createRef = useRef<HTMLFormElement>(null);
  const createNameRef = useRef<HTMLInputElement>(null);
  const secretDialogRef = useRef<HTMLDivElement>(null);
  const secretFieldRef = useRef<HTMLInputElement>(null);
  const revokeDialogRef = useRef<HTMLDivElement>(null);
  const revokeCancelRef = useRef<HTMLButtonElement>(null);
  const createButtonRef = useRef<HTMLButtonElement>(null);
  // The focus trap focuses the secret field on open; only a focus the user makes counts towards "I've saved it" (IN-C03).
  const secretAutoFocusPending = useRef(false);
  const [returnFocusToCreate, setReturnFocusToCreate] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setTokens(await listTokens());
    } catch (err) {
      pushErrorToast(err, 'Could not load your tokens.');
      setTokens((prev) => prev ?? []);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const closeCreate = () => {
    setDialog('none');
    setName('');
    setNameError(null);
  };
  const closeSecret = () => {
    setSecret('');
    setCopied(false);
    setDialog('none');
    // The trap would return focus to the Generate button, which no longer exists; land on the page's Create token.
    setReturnFocusToCreate(true);
  };

  useEffect(() => {
    if (!returnFocusToCreate || dialog !== 'none') return;
    setReturnFocusToCreate(false);
    const frame = requestAnimationFrame(() => createButtonRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [returnFocusToCreate, dialog]);

  useFocusTrap({ active: dialog === 'create', containerRef: createRef, onEscape: closeCreate, initialFocusRef: createNameRef });
  // Esc is intentionally inert while the one-time secret is visible.
  useFocusTrap({ active: dialog === 'secret', containerRef: secretDialogRef, onEscape: () => undefined, initialFocusRef: secretFieldRef });
  useFocusTrap({ active: revokeTarget !== null, containerRef: revokeDialogRef, onEscape: () => setRevokeTarget(null), initialFocusRef: revokeCancelRef });

  const submitCreate = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setNameError('Give the token a name.');
      return;
    }
    setCreating(true);
    setNameError(null);
    try {
      const created = await createToken(trimmed);
      setSecret(created.secret);
      setCopied(false);
      setName('');
      secretAutoFocusPending.current = true;
      setDialog('secret');
      await refresh();
    } catch (err) {
      // Only a 409 is a real duplicate; an invalid name is a 400 (INVALID_TOKEN_NAME, or VALIDATION from the schema).
      const { code, status } = err as { code?: string; status?: number };
      if (status === 409 && code === 'DUPLICATE_TOKEN_NAME') setNameError('You already have a token with that name.');
      else if (status === 400 || code === 'INVALID_TOKEN_NAME' || code === 'VALIDATION') setNameError('Give the token a name.');
      else setNameError(toErrorNotice(err, 'Could not create the token.').message);
    } finally {
      setCreating(false);
    }
  };

  const copySecret = async () => {
    try {
      await navigator.clipboard.writeText(secret);
      pushToast('Token copied.', 'success');
    } catch {
      secretFieldRef.current?.select();
      pushToast('Press Ctrl+C to copy.');
    }
    setCopied(true);
  };

  const confirmRevoke = async () => {
    if (!revokeTarget) return;
    setRevoking(true);
    try {
      await revokeToken(revokeTarget.id);
      pushToast('Token revoked.', 'success');
      setRevokeTarget(null);
      await refresh();
    } catch (err) {
      pushErrorToast(err, 'Could not revoke the token.');
    } finally {
      setRevoking(false);
    }
  };

  const roleLabel = user.role === 'admin' ? 'admin' : 'editor';

  return (
    <section aria-labelledby="account-tokens-title" className="ember-card p-5 sm:p-6 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-2xl">
          <h2 id="account-tokens-title" className="text-[20px] leading-[28px] font-semibold text-[var(--color-on-surface)]">
            Personal MCP tokens
          </h2>
          <p className="mt-1 text-sm text-[var(--color-on-surface-variant)]">
            Tokens let an AI agent act as you with your {roleLabel} permissions. Anyone with a token can do what you can, so
            keep it secret. Disabling your account revokes your tokens.
          </p>
        </div>
        {tokens !== null && tokens.length > 0 && (
          <button ref={createButtonRef} type="button" className="btn btn-primary" onClick={() => setDialog('create')}>
            Create token
          </button>
        )}
      </div>

      {tokens === null ? (
        <p role="status" className="text-sm text-[var(--color-on-surface-variant)] flex items-center gap-2">
          <Loader2 className="size-4 animate-spin" /> Loading tokens
        </p>
      ) : tokens.length === 0 ? (
        <div className="rounded-[var(--radius-xl)] border border-dashed border-[var(--color-outline-variant)] p-6 text-center space-y-2">
          <h3 className="text-sm font-semibold text-[var(--color-on-surface)]">No tokens yet</h3>
          <p className="text-sm text-[var(--color-on-surface-variant)]">
            Create a token to connect Claude or another MCP client to this studio as you.
          </p>
          <button type="button" className="btn btn-primary mt-2" onClick={() => setDialog('create')}>
            Create token
          </button>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead>
              <tr className="text-[var(--color-on-surface-variant)] border-b border-[var(--color-outline-variant)]">
                <th scope="col" className="py-2 pr-4 font-semibold">Name</th>
                <th scope="col" className="py-2 pr-4 font-semibold">Prefix</th>
                <th scope="col" className="py-2 pr-4 font-semibold">Created</th>
                <th scope="col" className="py-2 pr-4 font-semibold">Last used</th>
                <th scope="col" className="py-2 font-semibold text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {tokens.map((t) => (
                <tr key={t.id} className="border-b border-[var(--color-outline-variant)] last:border-0">
                  <td className="py-3 pr-4 font-semibold text-[var(--color-on-surface)]">{t.name}</td>
                  <td className="py-3 pr-4"><code className="ember-data">{tokenPrefixLabel(t.prefix)}</code></td>
                  <td className="py-3 pr-4 tabular-nums text-[var(--color-on-surface-variant)]">{new Date(t.createdAt).toLocaleDateString()}</td>
                  <td className="py-3 pr-4 tabular-nums text-[var(--color-on-surface-variant)]">
                    {t.lastUsedAt ? relativeTime(t.lastUsedAt) : 'Never used'}
                  </td>
                  <td className="py-3 text-right">
                    <button
                      type="button"
                      className="btn btn-outline btn-sm"
                      aria-label={`Revoke token ${t.name}`}
                      onClick={() => setRevokeTarget(t)}
                    >
                      Revoke token
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {dialog === 'create' && (
        <div role="dialog" aria-modal="true" aria-labelledby="create-token-title" className="fixed inset-0 z-50 flex items-center justify-center ember-modal-scrim p-4">
          <form ref={createRef} onSubmit={(e) => void submitCreate(e)} className="ember-modal w-full max-w-[440px] space-y-4" noValidate>
            <h2 id="create-token-title" className="text-[20px] leading-[28px] font-semibold text-[var(--color-on-surface)]">
              Create MCP token
            </h2>
            <div>
              <label htmlFor="token-name" className="field-label">Token name</label>
              <input
                id="token-name"
                ref={createNameRef}
                className="field-input mt-1"
                value={name}
                maxLength={TOKEN_NAME_MAX_LENGTH}
                autoComplete="off"
                aria-invalid={nameError ? true : undefined}
                aria-describedby={nameError ? 'token-name-error' : 'token-name-help'}
                onChange={(e) => setName(e.target.value)}
              />
              {nameError ? (
                <p id="token-name-error" role="alert" className="mt-1 text-xs text-[var(--color-error)]">{nameError}</p>
              ) : (
                <p id="token-name-help" className="mt-1 text-xs text-[var(--color-on-surface-variant)]">
                  Pick something that says where it will be used, such as &quot;Claude Desktop laptop&quot;.
                </p>
              )}
            </div>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button type="button" className="btn btn-outline" onClick={closeCreate}>Cancel</button>
              <button type="submit" className="btn btn-primary" disabled={creating} aria-busy={creating}>
                {creating && <Loader2 className="size-4 animate-spin" />}
                Generate token
              </button>
            </div>
          </form>
        </div>
      )}

      {dialog === 'secret' && (
        // The scrim has no click handler on purpose: the secret cannot be dismissed accidentally.
        <div role="dialog" aria-modal="true" aria-labelledby="secret-title" aria-describedby="secret-desc" className="fixed inset-0 z-50 flex items-center justify-center ember-modal-scrim p-4">
          <div ref={secretDialogRef} className="ember-modal w-full max-w-[520px] space-y-4">
            <h2 id="secret-title" className="text-[20px] leading-[28px] font-semibold text-[var(--color-on-surface)]">
              Copy your token now
            </h2>
            <p id="secret-desc" className="text-sm text-[var(--color-on-surface-variant)] leading-5">
              This is the only time it will be shown. Store it somewhere safe. If you lose it, revoke it and create another.
            </p>
            <label htmlFor="token-secret" className="sr-only">MCP token</label>
            <input
              id="token-secret"
              ref={secretFieldRef}
              readOnly
              autoComplete="off"
              spellCheck={false}
              value={secret}
              className="field-input ember-data w-full"
              onFocus={(e) => {
                e.currentTarget.select();
                if (secretAutoFocusPending.current) {
                  secretAutoFocusPending.current = false;
                  return;
                }
                setCopied(true);
              }}
              onPointerDown={() => setCopied(true)}
              onCopy={() => setCopied(true)}
            />
            <div className="flex items-center justify-between gap-2 pt-2">
              <button type="button" className="btn btn-ghost" onClick={() => void copySecret()}>
                <Copy className="size-4" />
                Copy token
              </button>
              <button type="button" className="btn btn-secondary" disabled={!copied} onClick={closeSecret}>
                I&apos;ve saved it
              </button>
            </div>
          </div>
        </div>
      )}

      {revokeTarget && (
        <div role="alertdialog" aria-modal="true" aria-labelledby="revoke-token-title" aria-describedby="revoke-token-desc" className="fixed inset-0 z-50 flex items-center justify-center ember-modal-scrim p-4">
          <div ref={revokeDialogRef} className="ember-modal w-full max-w-[440px] space-y-4">
            <div className="flex items-center gap-2.5">
              <AlertTriangle className="size-5 text-[var(--color-error)] shrink-0" />
              <h2 id="revoke-token-title" className="text-[20px] leading-[28px] font-semibold text-[var(--color-on-surface)]">
                Revoke &quot;{revokeTarget.name}&quot;?
              </h2>
            </div>
            <p id="revoke-token-desc" className="text-sm text-[var(--color-on-surface-variant)] leading-5">
              Anything using this token will stop working immediately.
            </p>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button ref={revokeCancelRef} type="button" className="btn btn-outline" onClick={() => setRevokeTarget(null)}>
                Cancel
              </button>
              <button type="button" className="btn btn-destructive" disabled={revoking} aria-busy={revoking} onClick={() => void confirmRevoke()}>
                {revoking && <Loader2 className="size-4 animate-spin" />}
                Revoke token
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
