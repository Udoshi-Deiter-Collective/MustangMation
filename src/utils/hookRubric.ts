import type { HookVariant } from '../types/pipeline';
import { findBannedTerms } from './qaValidator';

export interface HookMetrics {
  id: 'a' | 'b' | 'c';
  shortLabel: string;
  label: string;
  words: number;
  spokenSec: number;
  hasConcreteNumber: boolean;
  hasQuestion: boolean;
  bannedHits: string[];
  score: number;
  cueLabel: string;
}

export function countHookWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

export function scoreHook(variant: HookVariant, targetWpm: number, banList: string[]): HookMetrics {
  const words = countHookWords(variant.line);
  const wpm = Math.max(targetWpm || 160, 100);
  const spokenSec = Number(((words / wpm) * 60).toFixed(1));
  const hasConcreteNumber = /[$%]|\b\d+/.test(variant.line);
  const hasQuestion = variant.line.includes('?');
  const bannedHits = findBannedTerms([variant.line], banList);

  let score = 0;
  if (spokenSec <= 3.0) score += 3;
  else if (spokenSec <= 3.8) score += 1;
  if (hasConcreteNumber) score += 2;
  if (hasQuestion) score += 1;
  if (bannedHits.length === 0) score += 3;
  else score -= 5;
  if (words >= 6 && words <= 14) score += 1;

  const cueParts: string[] = [];
  if (hasConcreteNumber) cueParts.push('Specific figure');
  if (hasQuestion) cueParts.push('Open question');
  const cueLabel = cueParts.length > 0 ? cueParts.join(' + ') : 'Statement';

  return {
    id: variant.id,
    shortLabel: `Hook ${variant.id.toUpperCase()}`,
    label: variant.label,
    words,
    spokenSec,
    hasConcreteNumber,
    hasQuestion,
    bannedHits,
    score,
    cueLabel,
  };
}
