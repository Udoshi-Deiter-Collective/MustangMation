import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { GenerateContentResponse } from '@google/genai';
import { createPanel } from './storyboard';
import { runWithSpendTracking } from './idempotencySpend';
import { resolveArtifactFilePath } from './storage';

test('panel generation sends the prior JPEG as a reference and records spend before calling the model', async (t) => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'panel-model-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  let calls = 0;
  const state = { spent: false };
  const source = { kind: 'generate', direction: 'A mountain lake' };
  const options: NonNullable<Parameters<typeof createPanel>[1]> = {
    dataDir,
    client: () => ({
      models: {
        generateContent: async (request) => {
          calls++;
          assert.ok(state.spent);
          assert.equal(request.config?.httpOptions?.retryOptions?.attempts, 1);
          assert.equal(request.config?.imageConfig?.aspectRatio, '9:16');
          assert.equal(Array.isArray(request.contents) && request.contents.length, calls);
          if (calls === 2) assert.match(JSON.stringify(request.contents), /image\/jpeg/);
          const response = new GenerateContentResponse();
          const data = createCanvas(90, 160).toBuffer('image/png').toString('base64');
          response.candidates = [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data } }] } }];
          return response;
        },
      },
    }),
  };
  const first = await runWithSpendTracking(state, () => createPanel({ topicCode: '013', source }, options));
  const image = await loadImage(await readFile(resolveArtifactFilePath('013', 'panel-' + first.id + '.jpg', dataDir)));
  assert.deepEqual([image.width, image.height], [1080, 1920]);
  const second = { topicCode: '013', source: { ...source, reference: first.id } };
  state.spent = false;
  await assert.rejects(createPanel({ ...second, topicCode: '014' }, options));
  assert.equal(calls, 1);
  await runWithSpendTracking(state, () => createPanel(second, options));
  assert.equal(calls, 2);
});
