import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ONBOARDING_STORAGE_KEY,
  hasSeenOnboarding,
  markOnboardingSeen,
} from './onboarding';

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

test('hasSeenOnboarding returns false for a fresh storage', () => {
  assert.equal(hasSeenOnboarding(memoryStorage()), false);
});

test('hasSeenOnboarding returns false for unexpected stored values', () => {
  assert.equal(hasSeenOnboarding(memoryStorage({ [ONBOARDING_STORAGE_KEY]: 'true' })), false);
  assert.equal(hasSeenOnboarding(memoryStorage({ [ONBOARDING_STORAGE_KEY]: '' })), false);
});

test('markOnboardingSeen persists seen flag', () => {
  const storage = memoryStorage();
  markOnboardingSeen(storage);
  assert.equal(storage.getItem(ONBOARDING_STORAGE_KEY), 'seen');
  assert.equal(hasSeenOnboarding(storage), true);
});

test('handles undefined or throwing storage without throwing', () => {
  assert.equal(hasSeenOnboarding(undefined), false);
  assert.doesNotThrow(() => markOnboardingSeen(undefined));

  const broken = {
    getItem: () => {
      throw new Error('blocked');
    },
    setItem: () => {
      throw new Error('quota');
    },
  };
  assert.equal(hasSeenOnboarding(broken), false);
  assert.doesNotThrow(() => markOnboardingSeen(broken));
});
