'use client';

// Adapted from AI Canvas @aicanvas/expanding-tabs (MIT) for MustangMation Emberline tokens.

import type { ComponentType } from 'react';
import { AnimatePresence, motion } from 'framer-motion';

const SPRING = { type: 'spring' as const, stiffness: 420, damping: 30, mass: 0.7 };

export interface ExpandingTabItem<T extends string = string> {
  id: T;
  label: string;
  icon: ComponentType<{ className?: string }>;
}

export interface ExpandingTabsProps<T extends string = string> {
  items: ExpandingTabItem<T>[];
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
  className?: string;
}

export function ExpandingTabs<T extends string = string>({
  items,
  value,
  onChange,
  ariaLabel,
  className = '',
}: ExpandingTabsProps<T>) {
  return (
    <motion.div
      layout
      transition={SPRING}
      role="group"
      aria-label={ariaLabel}
      className={`studio-well inline-flex flex-wrap items-center gap-1.5 rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container)] p-1 ${className}`}
    >
      {items.map((tab) => {
        const Icon = tab.icon;
        const isActive = value === tab.id;

        return (
          <motion.button
            key={tab.id}
            layout
            type="button"
            aria-pressed={isActive}
            aria-label={tab.label}
            title={tab.label}
            onClick={() => onChange(tab.id)}
            whileHover={isActive ? undefined : { scale: 1.03 }}
            whileTap={{ scale: 0.96 }}
            transition={SPRING}
            className={`relative flex h-8 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-[var(--radius-sm)] transition-colors ${
              isActive
                ? 'gap-1.5 bg-[var(--color-segmented-active-bg)] px-2.5 text-[var(--color-on-surface)] shadow-[var(--raised)] border border-[var(--color-outline-variant)]'
                : 'w-8 bg-transparent text-[var(--color-on-surface-variant)] hover:bg-[var(--color-surface-container-high)] hover:text-[var(--color-on-surface)]'
            }`}
          >
            <Icon className="size-3.5 shrink-0" aria-hidden="true" />
            <AnimatePresence initial={false}>
              {isActive && (
                <motion.span
                  layout
                  initial={{ opacity: 0, x: -5 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -5 }}
                  transition={SPRING}
                  className="whitespace-nowrap text-xs font-semibold leading-4"
                >
                  {tab.label}
                </motion.span>
              )}
            </AnimatePresence>
          </motion.button>
        );
      })}
    </motion.div>
  );
}

export default ExpandingTabs;
