import test from 'node:test';
import assert from 'node:assert/strict';
import { buildStage2VideoManifest, formatManifestTimecode } from './stage2Manifest';
import { DEFAULT_BAN_LIST, INITIAL_LEARNED_HOOKS, SAMPLE_RUN_TOPIC_13 } from '../data/sampleRun';
import type { ContentPillar, TopicItem } from '../types/pipeline';

const SAMPLE_PILLAR: ContentPillar = {
  id: 2,
  code: '02',
  name: 'Fintech, Neobanks & Modern Payments',
  topicRange: '11–20',
  weight: 1.0,
};

const SAMPLE_TOPIC: TopicItem = {
  id: 13,
  topicCode: '013',
  pillarId: 2,
  title: 'How "0% Interest" Buy Now, Pay Later Apps Actually Make Billions',
  learningPearl:
    'Merchants pay BNPL apps 4–6% per sale because splitting $100 into $25 today lifts average order value 20–40%.',
  status: 'scripting',
  priority: 1,
};

test('formatManifestTimecode formats seconds as M:SS including >= 60s', () => {
  assert.equal(formatManifestTimecode(0), '0:00');
  assert.equal(formatManifestTimecode(3), '0:03');
  assert.equal(formatManifestTimecode(59), '0:59');
  assert.equal(formatManifestTimecode(60), '1:00');
  assert.equal(formatManifestTimecode(65.8), '1:05');
  assert.equal(formatManifestTimecode(-5), '0:00');
});

test('buildStage2VideoManifest includes all Stage 2 sections, hooks, timed beats, stats, citations, and references', () => {
  const baseScript = SAMPLE_RUN_TOPIC_13.stage2!;
  const scriptWithCitation = {
    ...baseScript,
    researchStats: baseScript.researchStats.map((stat, idx) =>
      idx === 1
        ? {
            ...stat,
            citations: [
              {
                url: 'https://example.org/bnpl-fees',
                title: 'Merchant BNPL Processing Report',
                date: '2026-08-14',
                dateKind: 'published' as const,
                origin: 'grounding' as const,
              },
            ],
          }
        : stat,
    ),
  };

  const sampleFile = {
    name: 'motion-style-frame.png',
    type: 'image/png',
    size: 245_760,
  } as File;

  const manifest = buildStage2VideoManifest({
    topic: SAMPLE_TOPIC,
    pillar: SAMPLE_PILLAR,
    format: 'rapid-30s',
    script: scriptWithCitation,
    draft: {
      notes: 'Use crisp high-contrast kinetic numbers with punchy micro-zooms.',
      files: [sampleFile],
      links: [
        {
          id: 'link-1',
          url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
          platform: 'youtube',
          videoId: 'dQw4w9WgXcQ',
          title: 'Fintech Visual Explainer Reference',
          author: 'StudioRef',
          note: 'Match the 2-second cold-open visual snap.',
          status: 'ready',
        },
      ],
    },
    learnedHooks: INITIAL_LEARNED_HOOKS,
    banList: DEFAULT_BAN_LIST,
  });

  // Header & Runway/Higgsfield intent
  assert.match(manifest, /TOPIC #013/);
  assert.match(manifest, /Runway \/ Higgsfield/);
  assert.match(manifest, /Pillar 02 — Fintech, Neobanks & Modern Payments/);
  assert.match(manifest, /Primary Keyword: Buy Now, Pay Later/);

  // Payoff, send trigger, active + alternate hooks
  assert.match(manifest, /Core Payoff/);
  assert.match(manifest, /Spoken Send Trigger/);
  assert.match(manifest, /Variant A · Spoken claim \+ result on screen/);
  assert.match(manifest, /Alternate Hook Variants/);
  assert.match(manifest, /Variant B · Spoken question \+ face/);
  assert.match(manifest, /Variant C · Result visual first \+ voice/);

  // Timed beats + continuous voiceover
  assert.match(manifest, /Beat 1 \(0:00–0:03, 3s\) — Hook \[Opens curiosity loop\]/);
  assert.match(manifest, /Beat 2 \(0:03–0:11, 8s\) — The mechanism \[Proof shot \(<5s\)\]/);
  assert.match(manifest, /On-Screen Headline \/ Kinetic Text: 0% INTEREST → \$BILLIONS\?/);
  assert.match(manifest, /FULL CONTINUOUS VOICEOVER SCRIPT/);
  assert.match(manifest, /Next checkout, ask: is it actually cheaper, or just easier to overspend\?/);

  // Research stats, citations, bullets, pearls
  assert.match(manifest, /4–6% — typical merchant fee per BNPL transaction/);
  assert.match(manifest, /Source: Merchant BNPL Processing Report \(published 2026-08-14\) — https:\/\/example\.org\/bnpl-fees/);
  assert.match(manifest, /\[Core Economic Pearl\]/);
  assert.match(manifest, /\[Psychological Pearl\]/);

  // Custom tuning notes, links, files
  assert.match(manifest, /CUSTOM STYLE DIRECTION & REFERENCES/);
  assert.match(manifest, /Use crisp high-contrast kinetic numbers/);
  assert.match(manifest, /\[YouTube\] Fintech Visual Explainer Reference by StudioRef/);
  assert.match(manifest, /Match the 2-second cold-open visual snap\./);
  assert.match(manifest, /motion-style-frame\.png \(PNG · image · 240 KiB\)/);

  // Learned hooks & guardrails
  assert.match(manifest, /WINNING HOOK FORMULAS/);
  assert.match(manifest, /VISUAL STYLE, AUDIO & COMPLIANCE GUARDRAILS/);
  assert.match(manifest, /x 90–990 px, y 270–1250 px/);
  assert.match(manifest, /Banned Terms List:.*hey guys/);
});

test('buildStage2VideoManifest notes format mismatch and ban-list hits when present', () => {
  const baseScript = SAMPLE_RUN_TOPIC_13.stage2!;
  const flaggedScript = {
    ...baseScript,
    beats: baseScript.beats.map((b, idx) =>
      idx === 0 ? { ...b, voiceover: 'Hey guys, here is how BNPL works.' } : b,
    ),
  };

  const manifest = buildStage2VideoManifest({
    topic: SAMPLE_TOPIC,
    pillar: SAMPLE_PILLAR,
    format: 'crosspost-65s',
    script: flaggedScript,
    banList: DEFAULT_BAN_LIST,
  });

  assert.match(manifest, /62\.0–68\.0 seconds/);
  assert.match(manifest, /Script was compiled for 30s Four-Beat Rapid/);
  assert.match(manifest, /WARNING \(Edit Before Generating\): Current script contains ban-list term\(s\): hey guys/);
  assert.doesNotMatch(manifest, /CUSTOM STYLE DIRECTION & REFERENCES/);
});
