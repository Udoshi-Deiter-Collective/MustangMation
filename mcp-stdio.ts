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
import { assertSettingsKeyForStartup } from './server/adminSettings';

// stdout is the JSON-RPC transport and must stay clean.
setLogDestination('stderr');

// Boot order (02-07 contract): schema must be current (never applied here), then first-start storage
// bootstrap (which migrates admin-settings.json itself), then admin settings. No backup scheduler in stdio.
try {
  const sql = getSql();
  await assertSchemaCurrent(sql);
  await bootstrapStorage(sql);
  await initAdminSettings(sql);
  assertSettingsKeyForStartup();
  if (process.env.STUDIO_MCP_TOKEN) await resolveStdioIdentity();
} catch (err) {
  const message = process.env.STUDIO_MCP_TOKEN && err instanceof Error && err.message.startsWith('STUDIO_MCP_TOKEN')
    ? 'STUDIO_MCP_TOKEN is not an active personal MCP token.'
    : err instanceof Error ? err.message : String(err);
  process.stderr.write(`Mustangmation MCP stdio server cannot start: ${message}\n`);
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

getLogger().info(
  { transport: 'stdio', identity: process.env.STUDIO_MCP_TOKEN ? 'personal token' : 'Service' },
  'MustangMation MCP stdio server ready',
);

const inFlight = new Set<Promise<void>>();

rl.on('line', (line) => {
  // handleMcpStdioLine never rejects: parse failures are -32700, everything else -32600/-32603.
  const task = handleMcpStdioLine(line, { resolveIdentity: resolveStdioIdentity }).then((response) => {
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
