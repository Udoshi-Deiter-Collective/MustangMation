import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fitRecordedSpeech } from './narrationStretch';

const signal = () => new AbortController().signal;
test('no tempo change is a sample accurate trim and silence pad', async () => {
  const input = new Float32Array([0.2, 0.3, 0.4, 0.5, 0.6, 0.7]);
  const [out] = await fitRecordedSpeech([input], 8000, 2 / 8000, 1, 8 / 8000, signal());
  assert.deepEqual(out, new Float32Array([0.4, 0.5, 0.6, 0.7, 0, 0, 0, 0]));
});

test('draft narration holds pitch, polarity and pauses while matching the measured length', async () => {
  const rate = 24000;
  const lead = 0.14;
  // Test a simple calibration signal with two windows of silence and opposite polarity.
  const a = Float32Array.from({ length: rate * 3 }, (_, i) => {
    const t = i / rate - lead;
    return t < 0 || t >= 2.1 || (t >= 1.32 && t < 1.8) ? 0 : 0.25 * Math.sin(2 * Math.PI * 250 * t);
  });
  const b = a.map((n) => -n);
  for (const speed of [0.88, 1.15]) {
    const duration = 2.6 / speed;
    const [l, r] = await fitRecordedSpeech([a, b], rate, lead, speed, duration, signal());
    assert.equal(l.length, Math.round(duration * rate));
    let periods = 0;
    for (let i = 1; i < rate; i++) if (l[i - 1] < 0 && l[i] >= 0) periods++;
    assert.ok(Math.abs(periods - 250) < 4, `${speed}× gave ${periods} Hz`);
    assert.ok(l.every((x, i) => Number.isFinite(x) && Math.abs(x + r[i]) < 1e-6));
    assert.ok(l.slice(Math.round((rate * 1.4) / speed), Math.round((rate * 1.7) / speed)).every((x) => x === 0));
    assert.ok(
      l.slice(Math.round((rate * 1.87) / speed), Math.round((rate * 2) / speed)).some((x) => Math.abs(x) > 0.15),
    );
    assert.ok(l.slice(Math.round((rate * 2.2) / speed)).every((x) => x === 0));
  }
});

test('draft conversion rejects an invalid take and observes cancellation', async () => {
  const clip = new Float32Array(80000);
  for (const [lead, speed] of [
    [0, 0],
    [0, 2],
    [0, NaN],
    [5, 1],
    [-1, 1],
  ]) {
    await assert.rejects(fitRecordedSpeech([clip], 16000, lead, speed, 2, signal()), /timing/);
  }
  const controller = new AbortController();
  const work = fitRecordedSpeech([clip], 16000, 0, 0.9, 5, controller.signal);
  controller.abort();
  await assert.rejects(work, { name: 'AbortError' });
});
