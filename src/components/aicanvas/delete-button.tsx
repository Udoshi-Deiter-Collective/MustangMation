'use client';

// Adapted from AI Canvas @aicanvas/delete-button (MIT) for MustangMation Emberline tokens.

import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, type Transition } from 'framer-motion';
import { Check, Undo2 } from 'lucide-react';

type DeletionState = 'default' | 'counting' | 'running' | 'done';

const pillTransition: Transition = {
  type: 'spring',
  stiffness: 420,
  damping: 30,
  mass: 0.7,
};

export interface UndoDeleteButtonProps {
  label: string;
  countingLabel?: string;
  doneLabel?: string;
  countdownSec?: number;
  disabled?: boolean;
  size?: 'sm' | 'md';
  onConfirm: () => void | Promise<void>;
  ariaLabel?: string;
  className?: string;
}

export function UndoDeleteButton({
  label,
  countingLabel = 'Undo',
  doneLabel = 'Done',
  countdownSec = 5,
  disabled = false,
  size = 'md',
  onConfirm,
  ariaLabel,
  className = '',
}: UndoDeleteButtonProps) {
  const [state, setState] = useState<DeletionState>('default');
  const [countdown, setCountdown] = useState(countdownSec);
  const confirmRef = useRef(onConfirm);
  confirmRef.current = onConfirm;

  useEffect(() => {
    if (state !== 'counting') return;

    const intervalId = window.setInterval(() => {
      setCountdown((current) => {
        if (current <= 1) {
          window.clearInterval(intervalId);
          setState('running');
          void Promise.resolve(confirmRef.current())
            .then(() => setState('done'))
            .catch(() => {
              setCountdown(countdownSec);
              setState('default');
            });
          return 0;
        }
        return current - 1;
      });
    }, 1000);

    return () => window.clearInterval(intervalId);
  }, [state, countdownSec]);

  useEffect(() => {
    if (state !== 'done') return;
    const resetId = window.setTimeout(() => {
      setCountdown(countdownSec);
      setState('default');
    }, 2200);
    return () => window.clearTimeout(resetId);
  }, [state, countdownSec]);

  const begin = () => {
    if (disabled) return;
    setCountdown(countdownSec);
    setState('counting');
  };

  const undo = () => {
    setState('default');
    setCountdown(countdownSec);
  };

  const isSm = size === 'sm';

  return (
    <motion.div
      layout
      transition={pillTransition}
      className={`inline-flex items-center overflow-hidden ${className}`}
    >
      <AnimatePresence initial={false} mode="popLayout">
        {state === 'default' && (
          <motion.button
            key="default"
            layout
            type="button"
            disabled={disabled}
            onClick={begin}
            whileHover={disabled ? undefined : { scale: 1.015 }}
            whileTap={disabled ? undefined : { scale: 0.97 }}
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.95 }}
            transition={pillTransition}
            aria-label={ariaLabel ?? label}
            className={`btn btn-destructive ${isSm ? 'btn-sm' : ''}`}
          >
            {label}
          </motion.button>
        )}

        {state === 'counting' && (
          <motion.div
            key="counting"
            layout
            initial={{ opacity: 0, scale: 0.94 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.94 }}
            transition={pillTransition}
            role="status"
            aria-live="polite"
            aria-label={`${label} will run in ${countdown} seconds. Press undo to cancel.`}
            className={`inline-flex items-center gap-2 rounded-full border border-[var(--color-error)] bg-[var(--color-error-container)] text-[var(--color-on-error-container)] ${
              isSm ? 'h-8 pl-1 pr-1.5 text-xs' : 'h-10 pl-1.5 pr-2 text-sm'
            }`}
          >
            <motion.button
              type="button"
              onClick={undo}
              whileHover={{ scale: 1.06 }}
              whileTap={{ scale: 0.92 }}
              transition={pillTransition}
              aria-label={`Undo ${label.toLowerCase()}`}
              title={`Undo ${label.toLowerCase()}`}
              className={`inline-flex shrink-0 items-center justify-center rounded-full bg-[var(--color-error)] text-[var(--color-on-error)] cursor-pointer ${
                isSm ? 'size-6' : 'size-7'
              }`}
            >
              <Undo2 className={isSm ? 'size-3.5' : 'size-4'} aria-hidden="true" />
            </motion.button>

            <button
              type="button"
              onClick={undo}
              className="whitespace-nowrap font-semibold cursor-pointer hover:underline underline-offset-2"
            >
              {countingLabel}
            </button>

            <motion.span
              layout
              aria-hidden="true"
              className={`grid shrink-0 place-items-center overflow-hidden rounded-full bg-[var(--color-error)] font-bold ember-data text-[var(--color-on-error)] ${
                isSm ? 'size-6 text-xs' : 'size-7 text-xs'
              }`}
            >
              <AnimatePresence initial={false} mode="popLayout">
                <motion.span
                  key={countdown}
                  initial={{ y: '100%', opacity: 0 }}
                  animate={{ y: '0%', opacity: 1 }}
                  exit={{ y: '-100%', opacity: 0 }}
                  transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
                >
                  {countdown}
                </motion.span>
              </AnimatePresence>
            </motion.span>
          </motion.div>
        )}

        {state === 'running' && (
          <motion.span
            key="running"
            layout
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.95 }}
            transition={pillTransition}
            role="status"
            aria-live="polite"
            className={`inline-flex items-center gap-1.5 rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-high)] px-3 font-semibold text-[var(--color-on-surface-variant)] ${
              isSm ? 'h-8 text-xs' : 'h-10 text-sm'
            }`}
          >
            Working…
          </motion.span>
        )}

        {state === 'done' && (
          <motion.span
            key="done"
            layout
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.95 }}
            transition={pillTransition}
            role="status"
            aria-live="polite"
            className={`inline-flex items-center gap-1.5 rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container)] px-3 font-semibold text-[var(--color-on-surface)] ${
              isSm ? 'h-8 text-xs' : 'h-10 text-sm'
            }`}
          >
            <Check className="size-3.5 text-[var(--color-success)]" aria-hidden="true" />
            {doneLabel}
          </motion.span>
        )}
      </AnimatePresence>
    </motion.div>
  );
}

export default UndoDeleteButton;
