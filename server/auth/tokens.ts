import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const SESSION_TOKEN_RE = /^[a-f0-9]{64}$/;
export const LINK_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
export const MCP_TOKEN_RE = /^mm_[A-Za-z0-9_-]{43}$/;

export const newSessionToken = () => randomBytes(32).toString('hex');
export const newLinkToken = () => randomBytes(32).toString('base64url');

export function newMcpToken(): { secret: string; prefix: string } {
  const secret = `mm_${randomBytes(32).toString('base64url')}`;
  // The prefix is the only part shown or stored in clear, to identify a token without revealing it.
  return { secret, prefix: secret.slice(0, 9) };
}

/** Only this digest is persisted; the raw token exists solely in the client's hands. */
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  const left = Buffer.from(a, 'hex');
  const right = Buffer.from(b, 'hex');
  return left.length === right.length && timingSafeEqual(left, right);
}
