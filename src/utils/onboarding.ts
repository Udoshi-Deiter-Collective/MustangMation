export const ONBOARDING_STORAGE_KEY = 'mustangmation_studio_onboarding_v1';
const SEEN_VALUE = 'seen';

function defaultStorage(): Storage | undefined {
  try {
    return typeof window === 'undefined' ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

export function hasSeenOnboarding(
  storage: Pick<Storage, 'getItem'> | undefined = defaultStorage(),
): boolean {
  try {
    return storage?.getItem(ONBOARDING_STORAGE_KEY) === SEEN_VALUE;
  } catch {
    return false;
  }
}

export function markOnboardingSeen(
  storage: Pick<Storage, 'setItem'> | undefined = defaultStorage(),
): void {
  try {
    storage?.setItem(ONBOARDING_STORAGE_KEY, SEEN_VALUE);
  } catch {
    // Quota or private-mode failures only mean the guide may appear again next visit.
  }
}
