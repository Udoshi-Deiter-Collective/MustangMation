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
