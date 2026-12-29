// Must stay the first import: stdout is the JSON-RPC transport and dotenv's banner would corrupt it.
import './server/loadEnvQuiet';
import readline from 'readline';
import { handleMcpStdioLine } from './server/mcpServer';
import { getLogger, setLogDestination } from './server/logger';
import { closeSql, getSql } from './server/db/pool';
import { assertSchemaCurrent } from './server/db/migrate';
import { bootstrapStorage } from './server/db/firstStart';
import { resolveStdioIdentity } from './server/auth/mcpAuth';
import { initAdminSettings, stopAdminSettingsRefresh } from './server/adminSettingsStore';
import { assertSettingsKeyForStartup, getCredential } from './server/adminSettings';
import { assertUserZernioKeysReadable } from './server/userZernio';
import type { Principal } from './server/auth/context';

// stdout is the JSON-RPC transport and must stay clean.
setLogDestination('stderr');

const SHARED_TOKEN_NOT_CONFIGURED = 'set STUDIO_MCP_TOKEN to a personal MCP token (Account settings → MCP tokens). '
  + 'Without it the stdio server acts as the built-in Service identity only while the deprecated shared MCP_API_TOKEN '
  + 'is configured, and it is not.';

/**
 * D-16: the Service identity exists only for the transition and ends when the operator retires MCP_API_TOKEN.
 * Checked on every line so retiring the shared token (or saving/removing the `mcp` credential) takes effect
 * without restarting the stdio process, exactly as revoking a personal token does.
 */
async function resolveIdentity(): Promise<Principal> {
  if (!process.env.STUDIO_MCP_TOKEN?.trim() && !getCredential('mcp')) throw new Error(SHARED_TOKEN_NOT_CONFIGURED);
  return resolveStdioIdentity();
}

let usesServiceIdentity = false;

// Boot order (02-07 contract): schema must be current (never applied here), then first-start storage
// bootstrap (which migrates admin-settings.json itself), then admin settings. No backup scheduler in stdio.
try {
  const sql = getSql();
  await assertSchemaCurrent(sql);
  await bootstrapStorage(sql);
  await initAdminSettings(sql);
  assertSettingsKeyForStartup();
  await assertUserZernioKeysReadable();
  const identity = await resolveIdentity();
  usesServiceIdentity = identity.kind !== 'user';
} catch (err) {
  const message = process.env.STUDIO_MCP_TOKEN && err instanceof Error && err.message.startsWith('STUDIO_MCP_TOKEN')
    ? 'STUDIO_MCP_TOKEN is not an active personal MCP token.'
    : err instanceof Error ? err.message : String(err);
  process.stderr.write(`Verio MCP stdio server cannot start: ${message}\n`);
  process.exit(1);
}

/**
 * Stdio MCP entrypoint for Claude Desktop, Codex CLI, Cursor, and local agent runners.
 * Reads newline-delimited JSON-RPC 2.0 requests from stdin and writes responses to stdout.
 * Logs strictly to stderr so stdout remains a clean JSON-RPC transport.
 */
const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

if (usesServiceIdentity) {
  getLogger().warn(
    { transport: 'stdio' },
    'stdio MCP is acting as the built-in Service identity through the deprecated shared MCP_API_TOKEN; set STUDIO_MCP_TOKEN to a personal token and retire MCP_API_TOKEN',
  );
}
getLogger().info(
  { transport: 'stdio', identity: usesServiceIdentity ? 'Service' : 'personal token' },
  'Verio MCP stdio server ready',
);

// Two functions instead of the full catalogue, for clients with a small tool limit or context window.
const compact = process.argv.includes('--compact');

const inFlight = new Set<Promise<void>>();

rl.on('line', (line) => {
  // handleMcpStdioLine never rejects: parse failures are -32700, everything else -32600/-32603.
  const task = handleMcpStdioLine(line, { resolveIdentity, compact }).then((response) => {
    if (response) process.stdout.write(`${JSON.stringify(response)}\n`);
  });
  inFlight.add(task);
  void task.finally(() => inFlight.delete(task));
});

rl.on('close', () => {
  // Let calls already received finish before the pool goes away.
  void Promise.allSettled([...inFlight]).then(async () => {
    stopAdminSettingsRefresh();
    await closeSql();
  });
});
