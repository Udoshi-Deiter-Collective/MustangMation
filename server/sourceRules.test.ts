import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const ROOT = path.resolve(import.meta.dirname, '..');
const COMPOSITOR = path.join(ROOT, 'src/video/compositor');

/** Module specifiers of static, side-effect, dynamic and require imports. */
function importsOf(source: string): string[] {
  return [...source.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)['"]([^'"\n]+)['"]/g)].map((match) => match[1]!);
}

test('the compositor uses only shared code, so the browser and the server can both run it', () => {
  const files = readdirSync(COMPOSITOR).filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'));
  assert.ok(files.length > 0, 'the compositor has no source files');
  for (const file of files) {
    for (const specifier of importsOf(readFileSync(path.join(COMPOSITOR, file), 'utf8'))) {
      assert.match(specifier, /^\.\.?\//, `${file}: only our own shared code, got ${specifier}`);
      assert.doesNotMatch(specifier, /(^|\/)server(\/|$)/, `${file}: no server code, got ${specifier}`);
    }
  }
});
