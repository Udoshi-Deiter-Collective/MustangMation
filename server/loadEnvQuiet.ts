import dotenv from 'dotenv';

/**
 * Loads .env for the stdio MCP server without ever writing to stdout, which is the JSON-RPC transport. dotenv 17
 * prints an "injected env" banner through console.log unless told to be quiet, and a DOTENV_CONFIG_QUIET=false inside
 * the .env itself would turn it back on, so console.log is pointed at stderr for the duration of the load as well.
 * Import this module first, before anything that reads process.env at import time.
 */
const log = console.log;
console.log = console.error;
try {
  dotenv.config({ quiet: true });
} finally {
  console.log = log;
}
