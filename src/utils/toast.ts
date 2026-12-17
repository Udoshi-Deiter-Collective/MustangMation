import { useEffect, useState } from 'react';
import { toErrorNotice } from './apiError';

export type ToastTone = 'default' | 'success' | 'error';

export interface ToastItem {
  id: number;
  message: string;
  tone: ToastTone;
  correlationId?: string;
}

type Listener = (items: ToastItem[]) => void;

let nextToastId = 1;
let toasts: ToastItem[] = [];
const listeners = new Set<Listener>();

function emit(): void {
  for (const listener of listeners) {
    listener(toasts);
  }
}

export function pushToast(message: string, tone: ToastTone = 'default', options?: { correlationId?: string }): number {
  const id = nextToastId++;
  // Keep at most 4 stacked toasts so the corner stays uncluttered.
  toasts = [...toasts.slice(-3), { id, message, tone, correlationId: options?.correlationId }];
  emit();
  return id;
}

export function pushErrorToast(err: unknown, fallbackMessage: string): number {
  const notice = toErrorNotice(err, fallbackMessage);
  return pushToast(notice.message, 'error', { correlationId: notice.correlationId });
}

export function dismissToast(id: number): void {
  const next = toasts.filter((item) => item.id !== id);
  if (next.length === toasts.length) return;
  toasts = next;
  emit();
}

export function useToasts(): ToastItem[] {
  const [items, setItems] = useState<ToastItem[]>(() => toasts);

  useEffect(() => {
    listeners.add(setItems);
    setItems(toasts);
    return () => {
      listeners.delete(setItems);
    };
  }, []);

  return items;
}
