import type { AuthErrorCode } from '../../src/types/auth';

/**
 * Server error codes. Server-introduced: INVALID_TOKEN_NAME (WR-C06) so the client can tell a bad name from a duplicate
 * one, and SESSION_USER_CHANGED (WR-C01) when a tab's expected user no longer owns the browser's session cookie.
 */
export type AccountErrorCode = AuthErrorCode | 'INVALID_TOKEN_NAME' | 'SESSION_USER_CHANGED';

export class AccountError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: AccountErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'AccountError';
  }
}

export const ACCOUNT_MESSAGES = {
  DUPLICATE_EMAIL: 'An account with that email already exists. Open it from the list to change its role or re-enable it.',
  LAST_ADMIN: "You can't disable or demote the last active admin. Make someone else an admin first.",
  SELF_ACTION: 'Ask another admin to disable your account.',
  LINK_EXPIRED: 'This link has expired. Ask a studio admin to send you a new one.',
  LINK_USED: "This link was already used. If that wasn't you, ask a studio admin to reset your access. Otherwise, sign in.",
  LINK_INVALID: "This link isn't valid. Ask a studio admin for a new one.",
  INVALID_CREDENTIALS: "That email and password don't match. Check them and try again.",
  ACCOUNT_DISABLED: 'This account is disabled. Ask a studio admin to re-enable it.',
  SESSION_ENDED: 'Your session ended. Sign in again to continue.',
  SESSION_USER_CHANGED: 'You signed in as someone else in another tab. Reload to continue as that account.',
  FORBIDDEN: "You don't have permission to do that. Ask a studio admin.",
  WRONG_CURRENT_PASSWORD: "Your current password isn't right.",
  REVEAL_WRONG_PASSWORD: "Your password isn't right. Try again.",
  REAUTH_FAILED: "We couldn't confirm it's you. Try again.",
  DUPLICATE_TOKEN_NAME: 'You already have a token with that name.',
  INVALID_TOKEN_NAME: 'Give the token a name of 1 to 60 characters.',
} as const;
