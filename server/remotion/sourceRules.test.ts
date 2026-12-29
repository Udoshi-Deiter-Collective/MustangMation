import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { BUNDLE_MISSING_MESSAGE, bundlePath } from './bundlePath';

const ROOT = path.resolve(import.meta.dirname, '../..');
const SRC = path.join(ROOT, 'src');
const ENTRY = path.join(SRC, 'video/entry');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.(ts|tsx)$/.test(entry.name) ? [full] : [];
  });
}

/** Module specifiers of static, side-effect, dynamic and require imports. */
function importsOf(source: string): string[] {
  return [...source.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)['"]([^'"\n]+)['"]/g)].map((match) => match[1]!);
}

const NODE_ONLY_REMOTION = /^@remotion\/(renderer|bundler)(\/|$)/;

test('src/video uses only what both bundlers accept', () => {
  const files = sourceFiles(path.join(SRC, 'video')).filter((file) => !file.endsWith('.test.ts'));
  assert.ok(files.length > 0, 'src/video has no source files');
  for (const file of files) {
    const source = readFileSync(file, 'utf8');
    const name = path.relative(ROOT, file);
    // The app's own player is not part of the bundle, so it may use the app's styles.
    if (name !== path.join('src', 'video', 'PreviewPlayer.tsx')) {
      assert.doesNotMatch(source, /\bclassName=/, `${name}: inline styles only, Tailwind is not in the Remotion bundle`);
    }
    for (const specifier of importsOf(source)) {
      assert.ok(!specifier.startsWith('@/'), `${name}: relative imports only, got ${specifier}`);
      assert.ok(!specifier.startsWith('node:'), `${name}: no Node modules, got ${specifier}`);
      assert.ok(!/^\.\.?\/(.*\/)?server(\/|$)/.test(specifier), `${name}: no server code, got ${specifier}`);
      assert.doesNotMatch(specifier, NODE_ONLY_REMOTION, `${name}: ${specifier} is server-only`);
    }
  }
});

test('the compositor needs neither Remotion nor React', () => {
  for (const file of sourceFiles(path.join(SRC, 'video/compositor'))) {
    if (file.endsWith('.test.ts')) continue;
    for (const specifier of importsOf(readFileSync(file, 'utf8'))) {
      assert.match(specifier, /^\.\.?\//, `${path.relative(ROOT, file)}: only our own shared code, got ${specifier}`);
    }
  }
});

test('nothing in the app imports the bundle entry point or the server-only Remotion packages', () => {
  for (const file of sourceFiles(SRC)) {
    const name = path.relative(ROOT, file);
    for (const specifier of importsOf(readFileSync(file, 'utf8'))) {
      assert.doesNotMatch(specifier, NODE_ONLY_REMOTION, `${name}: ${specifier} must not reach vite build`);
      const resolved = specifier.startsWith('.')
        ? path.resolve(path.dirname(file), specifier)
        : specifier.startsWith('@/') ? path.join(ROOT, specifier.slice(2)) : null;
      assert.notEqual(resolved?.replace(/\.tsx?$/, ''), ENTRY, `${name}: src/video/entry belongs to bundle() alone`);
    }
  }
});

test('remotion and every @remotion package are pinned to one exact version', () => {
  const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {
    dependencies: Record<string, string>; devDependencies: Record<string, string>;
  };
  const pins = Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })
    .filter(([name]) => name === 'remotion' || name.startsWith('@remotion/'));
  assert.ok(pins.some(([name]) => name === 'remotion'), 'remotion is not installed');
  const version = pins[0]![1];
  for (const [name, range] of pins) {
    assert.match(range, /^\d+\.\d+\.\d+$/, `${name}: exact version required, got ${range}`);
    assert.equal(range, version, `${name}: all Remotion packages must share one version`);
  }
});

// Remotion passes REMOTION_* variables into the page it renders, so none may be defined (D-13). These match
// definitions only: prose that warns about the prefix is allowed.
const ENV_FILE_DEFINITION = /^\s*#?\s*(export\s+)?REMOTION_[A-Z0-9_]*\s*=/m;
const UNIT_FILE_DEFINITION = /Environment=.*\bREMOTION_[A-Z0-9_]*=/;

test('the REMOTION_ guard matches definitions, also commented out, and not prose', () => {
  assert.match('REMOTION_FOO=1', ENV_FILE_DEFINITION);
  assert.match('# REMOTION_FOO=1', ENV_FILE_DEFINITION);
  assert.match('PORT=3000\nexport REMOTION_FOO=1', ENV_FILE_DEFINITION);
  assert.doesNotMatch('# Never define a variable whose name starts with REMOTION_: it reaches the page.', ENV_FILE_DEFINITION);
  assert.match('Environment=REMOTION_FOO=1', UNIT_FILE_DEFINITION);
  assert.match('#Environment=PORT=1 REMOTION_FOO=1', UNIT_FILE_DEFINITION);
  assert.doesNotMatch('# Never set a REMOTION_ variable here.', UNIT_FILE_DEFINITION);
});

test('no REMOTION_* variable is set or defined', () => {
  assert.deepEqual(Object.keys(process.env).filter((key) => key.startsWith('REMOTION_')), []);
  assert.doesNotMatch(readFileSync(path.join(ROOT, '.env.example'), 'utf8'), ENV_FILE_DEFINITION);
  const units = path.join(ROOT, 'deploy/systemd');
  const services = readdirSync(units, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.service') || file.endsWith('.conf'));
  assert.ok(services.length > 0, 'no unit files found');
  for (const file of services) {
    assert.doesNotMatch(readFileSync(path.join(units, file), 'utf8'), UNIT_FILE_DEFINITION, file);
  }
});

function withBundleDir(value: string | undefined, run: () => void): void {
  const previous = process.env.VIDEO_BUNDLE_DIR;
  if (value === undefined) delete process.env.VIDEO_BUNDLE_DIR;
  else process.env.VIDEO_BUNDLE_DIR = value;
  try {
    run();
  } finally {
    if (previous === undefined) delete process.env.VIDEO_BUNDLE_DIR;
    else process.env.VIDEO_BUNDLE_DIR = previous;
  }
}

test('bundlePath resolves a built bundle and otherwise names the build command', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mustangmation-bundle-'));
  try {
    withBundleDir(dir, () => {
      assert.throws(bundlePath, (error: Error & { statusCode?: number }) =>
        error.statusCode === 503 && error.message === BUNDLE_MISSING_MESSAGE);
    });
    await writeFile(path.join(dir, 'index.html'), '<!doctype html>');
    withBundleDir(dir, () => assert.equal(bundlePath(), dir));
    assert.match(BUNDLE_MISSING_MESSAGE, /npm run build.*npx tsx scripts\/build-video\.ts/);
    // Without the override the location is fixed relative to the source, not the working directory.
    const expected = path.join(ROOT, 'build/video-bundle');
    withBundleDir(undefined, () => {
      if (existsSync(path.join(expected, 'index.html'))) assert.equal(bundlePath(), expected);
      else assert.throws(bundlePath, { message: BUNDLE_MISSING_MESSAGE });
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
