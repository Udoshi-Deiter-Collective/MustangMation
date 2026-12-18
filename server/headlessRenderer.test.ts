import assert from 'node:assert/strict';
import test from 'node:test';
import { SAMPLE_RUN_TOPIC_13 } from '../src/data/sampleRun';
import { renderHeadlessMaster } from './headlessRenderer';

test('headless render rejects draft and wrong-duration storyboards before starting FFmpeg', async () => {
  const options = {
    topicCode: '013',
    title: 'Buy Now, Pay Later',
    format: 'crosspost-65s' as const,
    voiceoverPath: null,
  };
  const approved = SAMPLE_RUN_TOPIC_13.stage3!;
  await assert.rejects(
    renderHeadlessMaster({ ...options, storyboard: { ...approved, verificationStatus: 'draft' } }),
    { statusCode: 400, message: /Approve a storyboard/ },
  );
  await assert.rejects(
    renderHeadlessMaster({ ...options, storyboard: approved }),
    { statusCode: 400, message: /requires 62–68s/ },
  );
});
