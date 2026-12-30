import { test } from 'node:test';
import assert from 'node:assert/strict';
import { narrationBars, voiceLevels, voiceEnvelope, levelAt, applyEnvelope } from '../campaign/mix';

const voice = { id: 'test', start: 0, volume: 1, loop: false };
function speech(seconds: number, ranges: number[][]) {
  const length = seconds * 1000;
  return voiceLevels({
    sampleRate: 1000,
    length,
    duration: seconds,
    numberOfChannels: 2,
    getChannelData(ch: number) {
      const samples = new Float32Array(length);
      for (const [start, end] of ranges) samples.fill(ch ? -0.12 : 0.12, start * 1000, end * 1000);
      return samples;
    },
  });
}

test('background gains follow speech and bridge syllables, preserving natural pauses', () => {
  const levels = speech(4, [
    [0.5, 1],
    [1.22, 1.5],
    [3, 3.18],
  ]);
  const points = voiceEnvelope(levels, voice, 4, 12);
  assert.equal(points.length, 8);
  for (let i = 1; i < points.length; i++) assert.ok(points[i].time > points[i - 1].time);
  assert.equal(levelAt(points, 0), 1);
  assert.ok(levelAt(points, 0.4) < 1 && levelAt(points, 0.4) > 0.26);
  for (const t of [0.5, 1.12, 1.5, 3]) assert.ok(Math.abs(levelAt(points, t) - 10 ** (-12 / 20)) < 1e-6);
  assert.equal(levelAt(points, 2.15), 1);
  assert.equal(levelAt(points, 3.95), 1);
  assert.deepEqual(voiceEnvelope(levels, { ...voice, volume: 0 }, 4, 12), []);
  assert.deepEqual(voiceEnvelope(levels, voice, 4), []);
  assert.deepEqual(voiceEnvelope(speech(2, []), voice, 2, 12), []);
});

test('voice trims, repeats and speed affect the same gain automation used by the offline export', () => {
  const source = speech(4, [[1, 1.25]]);
  const track = { ...voice, start: 1, loop: true, rate: 1.25 };
  const points = voiceEnvelope(source, track, 7, 20);
  assert.equal(points.length, 12);
  for (const t of [0, 3.2, 6.4]) assert.ok(Math.abs(levelAt(points, t) - 0.1) < 1e-5);
  assert.equal(levelAt(points, 1.5), 1);
  const calls: number[][] = [];
  applyEnvelope(
    {
      setValueAtTime(value, time) {
        calls.push([time, value]);
        return this as AudioParam;
      },
      linearRampToValueAtTime(value, time) {
        calls.push([time, value]);
        return this as AudioParam;
      },
    },
    points,
  );
  assert.deepEqual(calls, [[0, 0.1], ...points.filter((p) => p.time > 0).map((p) => [p.time, p.value])]);
  assert.equal(levelAt(voiceEnvelope(source, { ...track, loop: false }, 7, 20), 3.2), 1);
  assert.equal(levelAt(voiceEnvelope(source, { ...track, start: 3, loop: false }, 7, 20), 0.3), 1);
});

test('the caption waveform shows trimmed, repeated, rate-adjusted narration in film time', () => {
  const source = speech(2, [[1, 1.25]]);
  const track = { ...voice, start: 1, rate: 1.25, loop: true };
  const bars = narrationBars(source, track, 4, 400);
  for (const t of [0, 1.6, 3.2]) assert.ok(bars[Math.round(t * 100)] > 0.1);
  for (const t of [0.4, 1.52, 2.4, 3.5]) assert.equal(bars[Math.round(t * 100)], 0);
  assert.equal(narrationBars(source, { ...track, loop: false }, 4, 400)[160], 0);
  assert.ok(narrationBars(source, { ...track, volume: 0 }, 4, 400).every((x) => x === 0));
  assert.ok(narrationBars(source, voice, 90, 10)[0] > 0.1);
});
