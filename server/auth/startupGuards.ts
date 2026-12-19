import { StartupRefusal } from '../db/errors';
import { getLogger } from '../logger';
import type { Sql } from '../db/pool';
import { countActiveDevSeeded, hasUsableAdmin } from './users';

export type OidcState = 'off' | 'on' | 'partial';

const CREATE_HINT = 'npm run user:create -- --admin <email> --name "<name>"';

/** Production-only refusals (AUTH-02, D-04, D-05). Order matters: cheapest and most specific first. */
export async function assertProductionAccountStartup(sql: Sql, opts: { oidcState: OidcState }): Promise<void> {
  if (process.env.NODE_ENV !== 'production') return;

  if (process.env.STUDIO_ADMIN_USERNAME?.trim() || process.env.STUDIO_ADMIN_PASSWORD?.trim()) {
    throw new StartupRefusal('STUDIO_ADMIN_USERNAME and STUDIO_ADMIN_PASSWORD no longer grant access in production. Remove them from the environment.');
  }

  if (opts.oidcState === 'partial') {
    throw new StartupRefusal(
      'OIDC is only partly configured. Set all of OIDC_DISCOVERY_URL, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET and OIDC_REDIRECT_URI (or STUDIO_ORIGIN), or remove them all.',
    );
  }

  if ((await countActiveDevSeeded(sql)) > 0) {
    const rows = await sql<{ email: string }[]>`
      select email from studio.users where dev_seeded and status = 'active' order by created_at limit 1`;
    const email = rows[0]?.email ?? 'admin@localhost';
    throw new StartupRefusal(
      `A local development account (${email}) is active. Before running in production, create the real admin first with ` +
        `${CREATE_HINT}, then disable the development account with npm run user:disable -- ${email}.`,
    );
  }

  if (!(await hasUsableAdmin(sql))) {
    const expired = await sql<{ email: string }[]>`
      select email from studio.users where role = 'admin' and status = 'invited' order by created_at limit 1`;
    if (expired[0]) {
      throw new StartupRefusal(
        `No admin can sign in: the invite for ${expired[0].email} has expired. Issue a new link with: npm run user:reset -- ${expired[0].email}`,
      );
    }
    throw new StartupRefusal(`No admin account exists. Create the first admin with: ${CREATE_HINT}`);
  }
}

const LOOPBACK_HOSTS = new Set(['localhost', '::1', '[::1]', '::ffff:127.0.0.1']);

export function isLoopbackBindHost(host: string): boolean {
  const h = host.trim().toLowerCase();
  return LOOPBACK_HOSTS.has(h) || /^127(?:\.\d{1,3}){3}$/.test(h);
}

/**
 * Outside production the local dev admin (admin@localhost / admin) is a convenience for a loopback-only studio. A
 * non-loopback bind would expose it to the network, and the Host allow-list does not help because any non-browser
 * client can send `Host: localhost` (AUTH-02, WR-B06).
 */
export function assertDevLoginNotExposed(opts: { bindHost: string; usesDefaultLogin: boolean }): void {
  if (process.env.NODE_ENV === 'production' || !opts.usesDefaultLogin || isLoopbackBindHost(opts.bindHost)) return;
  throw new StartupRefusal(
    `The local dev admin still signs in with the default password and STUDIO_BIND_HOST (${opts.bindHost}) is not loopback. `
    + 'Bind to 127.0.0.1, or sign in locally and change the dev admin password first.',
  );
}

export function startupWarnings(opts: { legacyMcpTokenConfigured: boolean }): string[] {
  const warnings: string[] = [];
  if (opts.legacyMcpTokenConfigured) {
    warnings.push('The shared MCP token (MCP_API_TOKEN) is deprecated. Issue personal MCP tokens, then remove it.');
  }
  if (process.env.NODE_ENV === 'production' && process.env.STUDIO_DEV_PROXY_AUTH?.trim().toLowerCase() === 'true') {
    warnings.push('STUDIO_DEV_PROXY_AUTH is set. Named accounts replace the development proxy gate; remove it with the Basic Auth gate (HANDOFF rollout step 4).');
  }
  return warnings;
}

/**
 * The Gemini SDK reads these variables when no explicit base URL is given, so setting one sends requests and the API key
 * to another host. The provider failure drill uses that to point the studio at a local fault server; production refuses it.
 */
export const PROVIDER_ENDPOINT_OVERRIDE_VARS = ['GOOGLE_GEMINI_BASE_URL', 'GOOGLE_VERTEX_BASE_URL'] as const;

export function assertNoProviderEndpointOverride(env: NodeJS.ProcessEnv = process.env): void {
  for (const name of PROVIDER_ENDPOINT_OVERRIDE_VARS) {
    if (!env[name]?.trim()) continue;
    if (env.NODE_ENV === 'production') {
      throw new StartupRefusal(
        `${name} is set. It sends Gemini requests and the API key to another host and is only allowed for the provider failure drill outside production. Remove it from the environment.`,
      );
    }
    getLogger().warn({ variable: name }, 'Gemini base URL override active (provider failure drill)');
  }
}
