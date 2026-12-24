import { useEffect, useRef, useState, type ComponentType } from 'react';
import { MoreHorizontal } from 'lucide-react';

export interface StageMenuItem {
  label: string;
  icon: ComponentType<{ className?: string }>;
  onSelect: () => void;
  disabled?: boolean;
  destructive?: boolean;
  testId?: string;
}

/** Actions that are not part of the way forward: exports and delete. */
export function StageMenu({ items }: { items: StageMenuItem[] }) {
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const entries = () => Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)') ?? []);
    entries()[0]?.focus();
    const onPointer = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!menuRef.current?.contains(target) && !triggerRef.current?.contains(target)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Tab') {
        setOpen(false);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
        return;
      }
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      event.preventDefault();
      const list = entries();
      if (list.length === 0) return;
      const step = event.key === 'ArrowDown' ? 1 : -1;
      list[(list.indexOf(document.activeElement as HTMLElement) + step + list.length) % list.length].focus();
    };
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (items.length === 0) return null;
  return (
    <div className="relative">
      <button
        ref={triggerRef}
        type="button"
        data-testid="stage-menu"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((shown) => !shown)}
        className="btn btn-outline"
      >
        <MoreHorizontal className="size-4" aria-hidden="true" />
        More
      </button>
      {open && (
        <div
          ref={menuRef}
          role="menu"
          aria-label="More actions"
          className="absolute left-0 lg:left-auto lg:right-0 top-full mt-2 w-56 z-30 rounded-[var(--radius-xl)] border border-[var(--color-outline-variant)] bg-[var(--color-surface)] shadow-[var(--shadow-3)] p-1.5"
        >
          {items.map(({ label, icon: Icon, onSelect, disabled, destructive, testId }) => (
            <button
              key={label}
              type="button"
              role="menuitem"
              data-testid={testId}
              disabled={disabled}
              onClick={() => {
                setOpen(false);
                // Focus goes back first, so a dialog this opens returns it here when it closes.
                triggerRef.current?.focus();
                onSelect();
              }}
              className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-[var(--radius-md)] text-left text-sm font-medium cursor-pointer hover:bg-[var(--color-surface-container)] disabled:opacity-50 disabled:cursor-not-allowed ${
                destructive ? 'text-[var(--color-error)]' : 'text-[var(--color-on-surface)]'
              }`}
            >
              <Icon className="size-4 shrink-0" />
              {label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
