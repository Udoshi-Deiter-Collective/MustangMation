import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { StartupRefusal } from './db/errors';
import { assertDataDirWritable } from './dataDirCheck';

const isRoot = process.getuid?.() === 0;

function tempDir(t: test.TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-datadir-'));
  t.after(() => {
    const chmodAll = (p: string) => {
      try {
        fs.chmodSync(p, 0o700);
        for (const e of fs.readdirSync(p, { withFileTypes: true })) if (e.isDirectory()) chmodAll(path.join(p, e.name));
      } catch { /* already gone */ }
    };
    chmodAll(dir);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

test('a writable directory passes and leaves no probe file', (t) => {
  const dir = tempDir(t);
  assertDataDirWritable(dir);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('a read-only directory is refused with uid, owner and fix', (t) => {
  if (isRoot) return t.skip('root bypasses mode bits');
  const dir = tempDir(t);
  fs.chmodSync(dir, 0o500);
  assert.throws(() => assertDataDirWritable(dir), (err: unknown) => {
    assert.ok(err instanceof StartupRefusal);
    assert.match(err.message, new RegExp(`^DATA_DIR ${dir} is not writable by this process \\(uid \\d+, gid \\d+\\)`));
    assert.match(err.message, /owned by uid/);
    assert.match(err.message, /MUSTANGMATION_UID/);
    return true;
  });
});

test('a read-only renders subdirectory names that path', (t) => {
  if (isRoot) return t.skip('root bypasses mode bits');
  const dir = tempDir(t);
  fs.mkdirSync(path.join(dir, 'renders'));
  fs.chmodSync(path.join(dir, 'renders'), 0o500);
  assert.throws(() => assertDataDirWritable(dir), (err: unknown) => {
    assert.ok(err instanceof StartupRefusal);
    assert.ok(err.message.includes(`DATA_DIR ${path.join(dir, 'renders')} is not writable`));
    return true;
  });
});

test('a missing directory with a writable parent is created', (t) => {
  const dir = path.join(tempDir(t), 'new', 'data');
  assertDataDirWritable(dir);
  assert.ok(fs.statSync(dir).isDirectory());
});

test('a missing directory under a read-only parent is refused', (t) => {
  if (isRoot) return t.skip('root bypasses mode bits');
  const parent = tempDir(t);
  fs.chmodSync(parent, 0o500);
  assert.throws(() => assertDataDirWritable(path.join(parent, 'data')), /does not exist and could not be created/);
});

test('a non-permission probe failure is a clean one-line refusal, not a raw error', (t) => {
  const dir = tempDir(t);
  fs.writeFileSync(path.join(dir, 'renders'), 'not a directory');
  assert.throws(() => assertDataDirWritable(dir), (err: unknown) => err instanceof StartupRefusal && /ENOTDIR/.test(err.message) && !err.message.includes('\n'));
});
