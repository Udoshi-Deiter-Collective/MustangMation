import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { checkServiceConnectivity } from './connectivityChecker';
import { openArtJson, runOpenArt } from './openartCli';

let dir: string;
const saved = { cli: process.env.OPENART_CLI_PATH, secret: process.env.FAL_KEY };

/** A stand-in for the real program that answers with the arguments and environment it was given. */
function program(body: string): void {
  const file = path.join(dir, 'openart');
  fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  process.env.OPENART_CLI_PATH = file;
}

before(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openart-')); process.env.FAL_KEY = 'must-not-leak'; });
after(() => {
  for (const [name, value] of [['OPENART_CLI_PATH', saved.cli], ['FAL_KEY', saved.secret]] as const) {
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('arguments reach the program exactly as given, and the studio\'s secrets do not', async () => {
  program('for a in "$@"; do printf "<%s>" "$a"; done; env');
  const { ok, stdout } = await runOpenArt(['--', '$(id) `id` "; rm -rf x'], {});
  assert.equal(ok, true);
  assert.ok(stdout.startsWith('<--><$(id) `id` "; rm -rf x>'), stdout);
  assert.ok(!stdout.includes('must-not-leak'));
  assert.ok(stdout.includes(`HOME=${os.homedir()}`), 'the sign-in is kept in the home folder');
});

test('a missing program, a missing sign-in and a broken answer each say what to do', async () => {
  program('echo "error: not logged in" >&2; exit 1');
  await assert.rejects(openArtJson(runOpenArt, ['account']), /Run `openart login`/);
  program('echo not-json');
  await assert.rejects(openArtJson(runOpenArt, ['account']), /did not answer/);
  process.env.OPENART_CLI_PATH = path.join(dir, 'nowhere');
  await assert.rejects(openArtJson(runOpenArt, ['account']), /not installed/);
  assert.equal((await checkServiceConnectivity('openart')).status, 'missing_credentials');
});

test('the connection check shows the credits left', async () => {
  program('echo \'{"user":{},"plan":"pro","credits":1200}\'');
  const good = await checkServiceConnectivity('openart');
  assert.deepEqual([good.ok, good.accountLabel], [true, '1,200 credits']);
  program('echo \'{"credits":0}\'');
  assert.equal((await checkServiceConnectivity('openart')).status, 'no_quota');
});
