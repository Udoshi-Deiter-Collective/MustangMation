import 'dotenv/config';
import readline from 'readline';
import { handleMcpJsonRpc, type JsonRpcRequest } from './server/mcpServer';
import { getLogger, setLogDestination } from './server/logger';
import { getCorrelationId, newCorrelationId, runWithContext } from './server/requestContext';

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
  const trimmed = line.trim();
  if (!trimmed) return;

  await runWithContext({ correlationId: newCorrelationId(), user: 'mcp-stdio' }, async () => {
    try {
      const req = JSON.parse(trimmed) as JsonRpcRequest;
      const response = await handleMcpJsonRpc(req);
      if (response) {
        process.stdout.write(`${JSON.stringify(response)}\n`);
      }
    } catch (err) {
      const errorResponse = {
        jsonrpc: '2.0',
        id: null,
        error: {
          code: -32700,
          message: err instanceof Error ? `Parse error: ${err.message}` : 'Parse error',
          data: { correlationId: getCorrelationId() },
        },
      };
      process.stdout.write(`${JSON.stringify(errorResponse)}\n`);
    }
  });
});
