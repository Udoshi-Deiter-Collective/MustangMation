import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { afterEach, beforeEach } from 'node:test';
import { ensureRenderTempDir } from './tempDir';

const previous = process.env.TMPDIR;
let base: string;
beforeEach(() => { base = mkdtempSync(path.join(os.tmpdir(), 'mm-tempdir-')); });
afterEach(() => {
  if (previous === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = previous;
  rmSync(base, { recursive: true, force: true });
});

test('temporary files move under the data directory, for this user only', () => {
  const dataDir = path.join(base, 'data');
  const dir = ensureRenderTempDir(dataDir);
  assert.equal(dir, path.join(dataDir, 'tmp'));
  assert.equal(os.tmpdir(), dir);
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  writeFileSync(path.join(dir, 'in-use'), 'x');
  assert.equal(ensureRenderTempDir(dataDir), dir);
  assert.ok(existsSync(path.join(dir, 'in-use')));
});

test('only entries older than a day are removed', () => {
  const dir = path.join(base, 'tmp');
  const old = path.join(dir, 'react-motion-render-old');
  const recent = path.join(dir, 'react-motion-render-recent');
  for (const [entry, hours] of [[old, 25], [recent, 23]] as const) {
    mkdirSync(entry, { recursive: true });
    writeFileSync(path.join(entry, 'frame.bin'), 'x');
    const at = new Date(Date.now() - hours * 3_600_000);
    utimesSync(entry, at, at);
  }
  ensureRenderTempDir(base);
  assert.deepEqual([existsSync(old), existsSync(recent)], [false, true]);
});

test('a link in place of the directory is refused and what it points to is left alone', () => {
  const elsewhere = path.join(base, 'elsewhere');
  mkdirSync(elsewhere);
  const file = path.join(elsewhere, 'old.txt');
  writeFileSync(file, 'x');
  utimesSync(file, new Date(0), new Date(0));
  const dataDir = path.join(base, 'data');
  mkdirSync(dataDir);
  symlinkSync(elsewhere, path.join(dataDir, 'tmp'));
  assert.throws(() => ensureRenderTempDir(dataDir), /must be a directory, not a link/);
  assert.ok(existsSync(file));
  assert.equal(process.env.TMPDIR, previous);
});
