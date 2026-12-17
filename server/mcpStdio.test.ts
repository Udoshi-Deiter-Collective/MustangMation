/**
 * B-WR-07: with a .env present, everything mcp-stdio writes to stdout must be JSON-RPC.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createTestDatabase, databaseExists } from './db/testDb';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('mcp-stdio stdout carries JSON-RPC only when a .env is loaded', async () => {
  const db = await createTestDatabase();
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-mcp-stdio-'));
  const dataDir = path.join(workDir, 'data');
  fs.mkdirSync(dataDir);
  // DOTENV_CONFIG_QUIET=false inside the file must not bring the banner back either.
  fs.writeFileSync(path.join(workDir, '.env'), `DATABASE_URL=${db.url}\nDATA_DIR=${dataDir}\nDOTENV_CONFIG_QUIET=false\n`);
  try {
    const env = { ...process.env };
    delete env.DATABASE_URL;
    delete env.DATA_DIR;
    delete env.DOTENV_CONFIG_QUIET;
    delete env.STUDIO_MCP_TOKEN;
    // D-16 transition: without a personal token, stdio runs as Service only while the shared token is configured.
    env.MCP_API_TOKEN = 'stdio-test-shared-token';
    const child = spawn(path.join(ROOT, 'node_modules/.bin/tsx'), [path.join(ROOT, 'mcp-stdio.ts')], {
      cwd: workDir, env, stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8'); });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' })}\n`);
    const deadline = Date.now() + 60000;
    while (stdout.split('\n').filter(Boolean).length < 2 && Date.now() < deadline && child.exitCode === null) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    child.stdin.end();
    const exited = await Promise.race([
      new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code))),
      new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), 15000)),
    ]);
    if (exited === 'timeout') child.kill('SIGKILL');
    const lines = stdout.split('\n').filter((line) => line.length > 0);
    assert.equal(lines.length, 2, `expected two responses; stderr: ${stderr.slice(0, 2000)}`);
    for (const line of lines) {
      const message = JSON.parse(line) as { jsonrpc?: string };
      assert.equal(message.jsonrpc, '2.0');
    }
    assert.doesNotMatch(stdout, /injected env/);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
    await db.drop();
    assert.equal(await databaseExists(db.name), false);
  }
});

test('mcp-stdio refuses to start as Service once MCP_API_TOKEN is retired and STUDIO_MCP_TOKEN is unset (WR-B04)', async () => {
  const db = await createTestDatabase();
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-mcp-stdio-'));
  const dataDir = path.join(workDir, 'data');
  fs.mkdirSync(dataDir);
  fs.writeFileSync(path.join(workDir, '.env'), `DATABASE_URL=${db.url}\nDATA_DIR=${dataDir}\n`);
  try {
    const env = { ...process.env };
    for (const key of ['DATABASE_URL', 'DATA_DIR', 'DOTENV_CONFIG_QUIET', 'STUDIO_MCP_TOKEN', 'MCP_API_TOKEN']) delete env[key];
    const child = spawn(path.join(ROOT, 'node_modules/.bin/tsx'), [path.join(ROOT, 'mcp-stdio.ts')], {
      cwd: workDir, env, stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8'); });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_topics' } })}\n`);
    let timer: NodeJS.Timeout | undefined;
    const code = await Promise.race([
      new Promise<number | null>((resolve) => child.once('exit', (c) => resolve(c))),
      new Promise<'timeout'>((resolve) => { timer = setTimeout(() => resolve('timeout'), 60000); }),
    ]);
    clearTimeout(timer);
    if (code === 'timeout') child.kill('SIGKILL');
    assert.equal(code, 1, `expected a refusal; stderr: ${stderr.slice(0, 2000)}`);
    assert.match(stderr, /cannot start: set STUDIO_MCP_TOKEN to a personal MCP token/);
    assert.match(stderr, /MCP_API_TOKEN is configured, and it is not/);
    assert.equal(stdout, '', 'nothing is answered as Service');
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
    await db.drop();
    assert.equal(await databaseExists(db.name), false);
  }
});
