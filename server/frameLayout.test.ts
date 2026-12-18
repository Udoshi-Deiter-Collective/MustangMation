import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createCanvas } from '@napi-rs/canvas';
import { SAMPLE_RUN_TOPIC_13 } from '../src/data/sampleRun';
import { CAPTION_FONT, renderVideoFrame } from '../src/utils/canvasRenderer';
import { recordTextBoxes } from './frameLayout';

function newContext() {
  const canvas = createCanvas(1080, 1920);
  return { canvas, real: canvas.getContext('2d') as unknown as CanvasRenderingContext2D };
}

test('fillText is recorded with its measured box, size and font', () => {
  const { real } = newContext();
  const { ctx, boxes } = recordTextBoxes(real);
  ctx.font = '700 84px "DejaVu Sans"';
  ctx.textAlign = 'center';
  ctx.fillText('0% APR', 540, 460);
  assert.equal(boxes.length, 1);
  const [box] = boxes;
  assert.equal(box.text, '0% APR');
  assert.equal(box.px, 84);
  assert.ok(box.x0 < 540 && box.x1 > 540);
  assert.ok(box.y0 < 460);
  assert.match(box.font, /84px/);
});

test('the active transform is applied to the recorded box', () => {
  const { real } = newContext();
  const plain = recordTextBoxes(real);
  plain.ctx.font = '700 48px "DejaVu Sans"';
  plain.ctx.textAlign = 'center';
  plain.ctx.fillText('WORD', 0, 0);
  const unscaledWidth = plain.boxes[0].x1 - plain.boxes[0].x0;

  const scaled = recordTextBoxes(real);
  scaled.ctx.save();
  scaled.ctx.translate(540, 1032);
  scaled.ctx.scale(0.5, 1);
  scaled.ctx.fillText('WORD', 0, 0);
  scaled.ctx.restore();
  const box = scaled.boxes[0];
  assert.ok(Math.abs(box.x1 - box.x0 - unscaledWidth / 2) <= 1);
  assert.ok(Math.abs((box.x0 + box.x1) / 2 - 540) < 20);
});

function draw(target: CanvasRenderingContext2D) {
  target.fillStyle = '#123456';
  target.fillRect(10, 10, 300, 200);
  target.font = '700 60px "DejaVu Sans"';
  target.fillStyle = '#ffffff';
  target.save();
  target.translate(200, 400);
  target.fillText('Same pixels', 0, 0);
  target.restore();
}

test('drawing through the proxy produces the same pixels as the raw context', () => {
  const a = newContext();
  const b = newContext();
  draw(a.real);
  draw(recordTextBoxes(b.real).ctx);
  const hash = (data: Buffer) => createHash('sha256').update(data).digest('hex');
  assert.equal(hash(a.canvas.data()), hash(b.canvas.data()));
});

test('a rendered frame records the caption font and a digit box', () => {
  const { real } = newContext();
  const { ctx, boxes } = recordTextBoxes(real);
  renderVideoFrame(ctx, {
    scenes: SAMPLE_RUN_TOPIC_13.stage3!.scenes,
    timeSec: 0.5,
    topicTitle: 'Buy Now, Pay Later',
    overlay: 'none',
    includeBrandMark: false,
  });
  assert.ok(boxes.some((box) => box.font === CAPTION_FONT));
  assert.ok(boxes.some((box) => /\d/.test(box.text)));
});
