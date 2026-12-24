import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import fs from 'node:fs';
import { assertGeminiBaseUrlAllowed, assertOwnedStateDir, assertSafeStopTarget, assertScratchDbName, assertScratchLabel, assertScratchPort, dbAgeHours, readKeyEnvFile } from './scratchInstance';

const dataDir = path.join(os.tmpdir(), 'mustangmation-scratch-x', 'data');

test('scratch port, database and label guards', () => {
  assert.throws(() => assertScratchPort(3100), /3100/);
  assert.throws(() => assertScratchPort(80), /unprivileged/);
  assert.doesNotThrow(() => assertScratchPort(4321));
  assert.throws(() => assertScratchDbName('mustangmation'));
  assert.doesNotThrow(() => assertScratchDbName('mustangmation_e2e_1734567890_abcdef12'));
  assert.doesNotThrow(() => assertScratchLabel('plan0604-drill'));
  for (const bad of ['', 'Upper', 'a/b', 'a'.repeat(33), 'a_b']) assert.throws(() => assertScratchLabel(bad));
});

test('a Gemini base URL override is loopback-only and never combined with a key file', () => {
  assert.doesNotThrow(() => assertGeminiBaseUrlAllowed({}));
  assert.doesNotThrow(() => assertGeminiBaseUrlAllowed({ geminiBaseUrl: 'http://127.0.0.1:4555' }));
  assert.doesNotThrow(() => assertGeminiBaseUrlAllowed({ geminiBaseUrl: 'http://localhost:4555' }));
  assert.doesNotThrow(() => assertGeminiBaseUrlAllowed({ geminiBaseUrl: 'http://[::1]:4555' }));
  assert.throws(() => assertGeminiBaseUrlAllowed({ geminiBaseUrl: 'http://127.0.0.1:4555', keyEnvFile: '/tmp/k' }), /key-env-file/);
  assert.throws(() => assertGeminiBaseUrlAllowed({ geminiBaseUrl: 'https://attacker.example' }), /loopback/);
  assert.throws(() => assertGeminiBaseUrlAllowed({ geminiBaseUrl: 'http://127.0.0.1.evil.example' }), /loopback/);
  assert.throws(() => assertGeminiBaseUrlAllowed({ geminiBaseUrl: 'not a url' }), /valid URL/);
});

test('stop refuses a PID whose environment does not match the recorded instance', () => {
  const state = { port: 4321, dataDir };
  const environ = `PORT=4321\0DATA_DIR=${dataDir}\0`;
  assert.doesNotThrow(() => assertSafeStopTarget({ pid: 4242, environ, state }));
  assert.throws(() => assertSafeStopTarget({ pid: 4242, environ: `PORT=4322\0DATA_DIR=${dataDir}\0`, state }), /PORT/);
  assert.throws(() => assertSafeStopTarget({ pid: 4242, environ: 'PORT=4321\0', state }), /DATA_DIR/);
  assert.throws(() => assertSafeStopTarget({ pid: 4242, environ: `PORT=3100\0DATA_DIR=${dataDir}\0`, state: { port: 3100, dataDir } }), /3100/);
  assert.throws(() => assertSafeStopTarget({ pid: 4242, environ: 'PORT=4321\0DATA_DIR=/srv/data\0', state: { port: 4321, dataDir: '/srv/data' } }), /scratch/);
  assert.throws(() => assertSafeStopTarget({ pid: 1, environ, state }), /PID/);
});

test('readKeyEnvFile returns only GEMINI_API_KEY', () => {
  const text = '# c\nOTHER_KEY=nope\nexport GEMINI_API_KEY="abc123"\nANOTHER=zzz\n';
  assert.equal(readKeyEnvFile(text), 'abc123');
  assert.throws(() => readKeyEnvFile('OTHER=1\n'), /not found/);
});

test('dbAgeHours reads the epoch embedded in the name', () => {
  const now = 1_734_567_890_000 + 5 * 3_600_000;
  assert.equal(Math.round(dbAgeHours('mustangmation_e2e_1734567890_abcdef12', now)), 5);
});

test('state directory must be a private directory owned by this user', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-ownchk-'));
  try {
    assert.doesNotThrow(() => assertOwnedStateDir(path.join(base, 'missing')));
    const open = path.join(base, 'open');
    fs.mkdirSync(open, { mode: 0o755 });
    fs.chmodSync(open, 0o755);
    assert.throws(() => assertOwnedStateDir(open), /allows group or other/);
    const priv = path.join(base, 'priv');
    fs.mkdirSync(priv, { mode: 0o700 });
    assert.doesNotThrow(() => assertOwnedStateDir(priv));
    const link = path.join(base, 'link');
    fs.symlinkSync(priv, link);
    assert.throws(() => assertOwnedStateDir(link), /not a plain directory/);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
