/** Canonical form used for every email lookup and uniqueness check; null means not a usable address. */
export function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const email = raw.normalize('NFKC').trim().toLowerCase();
  if (email.length < 3 || email.length > 254) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(email)) return null;
  // Deliberately loose: local addresses like admin@localhost are valid here; deliverability is proven by the link email.
  return /^[^\s@]+@[^\s@]+$/.test(email) ? email : null;
}
