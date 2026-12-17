export const PASSWORD_MIN = 12;
export const PASSWORD_HELPER = 'At least 12 characters. A few random words works well.';

/** Length in Unicode code points so emoji and non-Latin passphrases count as users expect. */
export function passwordLength(password: string): number {
  return Array.from(password).length;
}

export function lengthStatus(password: string): string {
  return `${PASSWORD_MIN} characters minimum: ${passwordLength(password)} of ${PASSWORD_MIN}`;
}

// Common-password and contains-email checks stay server-side (no password list in the bundle).
export function localPasswordError(password: string, confirm: string): string | null {
  if (passwordLength(password) < PASSWORD_MIN) return 'Use at least 12 characters.';
  if (password !== confirm) return "The two passwords don't match.";
  return null;
}
