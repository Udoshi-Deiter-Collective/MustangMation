import 'dotenv/config';
import readline from 'readline';
import { handleMcpStdioLine } from './server/mcpServer';
import { getLogger, setLogDestination } from './server/logger';

// stdout is the JSON-RPC transport and must stay clean.
setLogDestination('stderr');

/**
 * Stdio MCP entrypoint for Claude Desktop, Codex CLI, Cursor, and local agent runners.
 * Reads newline-delimited JSON-RPC 2.0 requests from stdin and writes responses to stdout.
 * Logs strictly to stderr so stdout remains a clean JSON-RPC transport.
 */
const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

getLogger().info({ transport: 'stdio' }, 'Mustangmation MCP stdio server ready');

rl.on('line', async (line) => {
  // handleMcpStdioLine never rejects: parse failures are -32700, everything else -32600/-32603.
  const response = await handleMcpStdioLine(line);
  if (response) {
    process.stdout.write(`${JSON.stringify(response)}\n`);
  }
});
