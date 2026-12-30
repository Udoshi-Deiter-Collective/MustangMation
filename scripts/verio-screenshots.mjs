import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'build', 'guide-capture');
assert(!process.env.E2E_BASE_URL, 'Capture only on the isolated test server.');
// Use the same temporary directory as the rest of Playwright. A nested checkout
// can exceed the Unix socket path limit before tsx appends its process ID.
execFileSync(
  process.execPath,
  [
    path.join(root, 'node_modules', '@playwright', 'test', 'cli.js'),
    'test',
    'e2e/campaign-board.spec.ts',
    'e2e/campaign-comparison.spec.ts',
    'e2e/campaign-guides.spec.ts',
    'e2e/campaign-localization.spec.ts',
    'e2e/campaign-product.spec.ts',
    'e2e/campaign-feed.spec.ts',
    'e2e/campaign-motion.spec.ts',
    'e2e/campaign-captions.spec.ts',
    'e2e/openreel-roundtrip.spec.ts',
    '--grep-invert',
    'PDF guides and earlier bookmarks|translator requires|a cutout becomes|two placements share one playhead',
    '--output',
    out,
    '--reporter=list',
  ],
  {
    cwd: root,
    env: { ...process.env, VERIO_CAPTURE_GUIDES: '1', VERIO_RENDER_BOARD: '1' },
    stdio: 'inherit',
  },
);

// Publish only the known PNGs, after every capture succeeds. Never copy traces, storage or failure screenshots.
const names = [
  '01-login',
  '02-studio-home',
  '03-stage1-the-list',
  '04-stage2-script-writer',
  '05-stage3-animator',
  '06-stage4-video-producer',
  '07-stage5-publisher-monitor',
  '08-video-catalogue',
  '09-schedule-calendar',
  '10-analytics',
  '11-admin',
  '12-create',
  '13-templates',
  '14-editor',
  '15-board-plan',
  '16-welcome',
  '17-market',
  '18-product',
  '19-catalog',
  '20-motion',
  '21-caption-timing',
  '22-editing-kit',
  '23-return-edit',
  '24-review-frames',
  '25-expanded-preview',
  '26-compare-placements',
];
const ready = names.map((name) => {
  const file = name + '.png';
  const candidates = fs
    .readdirSync(out)
    .map((d) => path.join(out, d, file))
    .filter((p) => fs.existsSync(p));
  assert.equal(candidates.length, 1, 'Expected one capture of ' + file);
  const data = fs.readFileSync(candidates[0]);
  assert.equal(data.readUInt32BE(16), 1440);
  assert.equal(data.readUInt32BE(20), 900);
  return [file, data];
});
const target = path.join(root, 'docs', 'screenshots');
fs.mkdirSync(target, { recursive: true });
for (const [file, data] of ready) fs.writeFileSync(path.join(target, file), data);
console.log('Captured ' + ready.length + ' Verio Forge guide images.');
