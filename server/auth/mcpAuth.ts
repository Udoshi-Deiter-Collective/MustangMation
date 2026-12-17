import { createHash, timingSafeEqual } from 'crypto';
import { getCredential } from '../adminSettings';
import { getSql } from '../db/pool';
import { getLogger } from '../logger';
import { SERVICE_PRINCIPAL, type Principal } from './context';
import { resolveMcpToken } from './mcpTokens';
import { MCP_TOKEN_RE } from './tokens';

export type McpBearerResult = { ok: true; principal: Principal; legacy: boolean } | { ok: false; status: 401 | 503 };

let legacyWarned = false;

/** Digest comparison keeps the check constant-time regardless of the two lengths (HANDOFF section 6). */
function constantTimeMatch(provided: string, expected: string): boolean {
  const a = createHash('sha256').update(provided).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

function userPrincipal(user: { id: string; email: string; displayName: string; role: 'editor' | 'admin' }): Principal {
  return {
    kind: 'user',
    userId: user.id,
    email: user.email,
    displayName: user.displayName,
    role: user.role,
    sessionId: null,
    method: 'mcp_token',
  };
}

export async function resolveMcpBearer(header: string | undefined): Promise<McpBearerResult> {
  const prefix = 'Bearer ';
  if (!header || !header.startsWith(prefix)) return { ok: false, status: 401 };
  const secret = header.slice(prefix.length).trim();
  if (!secret) return { ok: false, status: 401 };
  try {
    if (MCP_TOKEN_RE.test(secret)) {
      const found = await resolveMcpToken(getSql(), secret);
      if (found) return { ok: true, principal: userPrincipal(found.user), legacy: false };
    }
    const shared = getCredential('mcp');
    if (shared && constantTimeMatch(secret, shared)) {
      if (!legacyWarned) {
        legacyWarned = true;
        getLogger().warn('shared MCP_API_TOKEN used; issue personal MCP tokens and retire it');
      }
      return { ok: true, principal: SERVICE_PRINCIPAL, legacy: true };
    }
    return { ok: false, status: 401 };
  } catch (err) {
    getLogger().error({ err: err instanceof Error ? err.message : String(err) }, 'mcp bearer resolution failed');
    return { ok: false, status: 503 };
  }
}

/** Re-read on every call so a revoked STUDIO_MCP_TOKEN stops working on the next stdio line. */
export async function resolveStdioIdentity(): Promise<Principal> {
  const secret = process.env.STUDIO_MCP_TOKEN?.trim();
  if (!secret) return SERVICE_PRINCIPAL;
  const found = MCP_TOKEN_RE.test(secret) ? await resolveMcpToken(getSql(), secret) : null;
  if (!found) throw new Error('STUDIO_MCP_TOKEN is not an active personal MCP token.');
  return userPrincipal(found.user);
}
