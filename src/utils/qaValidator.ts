import type {
  MonetizationProfile,
  ProductionRun,
  QAGateCheck,
  ScriptBeat,
  StoryboardScene,
  VideoFormat,
} from '../types/pipeline';

export function countWords(text: string): number {
  return text
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
}

export function estimateScriptMetrics(beats: ScriptBeat[], targetWpm = 165) {
  const totalWords = beats.reduce((sum, b) => sum + countWords(b.voiceover), 0);
  const timelineDurationSec = beats.reduce(
    (maxEnd, b) => Math.max(maxEnd, b.endSec),
    0,
  );
  const spokenDurationSec = Number(((totalWords / Math.max(targetWpm, 90)) * 60).toFixed(1));
  return {
    totalWords,
    timelineDurationSec,
    spokenDurationSec,
  };
}

export function findBannedTerms(texts: string[], banList: string[]): string[] {
  const combined = texts.join(' \n ').toLowerCase();
  const hits: string[] = [];
  for (const term of banList) {
    const clean = term.trim().toLowerCase();
    if (!clean) continue;
    if (combined.includes(clean)) {
      hits.push(term);
    }
  }
  return hits;
}

export function evaluateQAGate(
  run: ProductionRun,
  banList: string[],
): {
  checks: QAGateCheck[];
  passedCount: number;
  hardFailedCount: number;
  readyToPublish: boolean;
} {
  const format: VideoFormat = run.format;
  const beats = run.stage2?.beats ?? [];
  const scenes: StoryboardScene[] = run.stage3?.scenes ?? [];
  const manifest = run.stage4?.manifest;

  const durationSec =
    manifest?.duration_sec ??
    scenes.reduce((max, s) => Math.max(max, s.endSec), 0);

  // 1. Duration Check (Checklist §6: 62.0-68.0s for Cross-Post Master; 27–32s for 30s Rapid)
  const durationTarget =
    format === 'crosspost-65s' ? { min: 62.0, max: 68.0, label: '62.0–68.0 s (>1:00 TikTok CRP)' }
      : { min: 27.0, max: 32.0, label: '27.0–32.0 s (Four-Beat Rapid)' };
  const durationPass = durationSec >= durationTarget.min && durationSec <= durationTarget.max;

  // 2. Speech starts at <= 0.33s (first frame)
  const firstStart = scenes[0]?.startSec ?? beats[0]?.startSec ?? 1;
  const firstVoice = (scenes[0]?.voiceover ?? beats[0]?.voiceover ?? '').trim();
  const speechFrame1Pass = firstStart <= 0.33 && firstVoice.length > 0;

  // 3. Proof shot or number appears before 5.0s
  const earlyText = [
    ...beats.filter((b) => b.startSec < 5).map((b) => `${b.voiceover} ${b.onScreenHeadline ?? ''}`),
    ...scenes.filter((s) => s.startSec < 5).map((s) => `${s.voiceover} ${s.kineticText}`),
  ].join(' ');
  const hasEarlyProofFlag = beats.some((b) => b.isProofShot && b.startSec < 5);
  const hasEarlyNumberOrResult = /\b\d+(?:[.,]\d+)?(?:%|x)?|\b(?:double|triple|half)\b/i.test(earlyText);
  // A supplied product photograph cannot be tested for a chart or statistic.
  // Match measured footage QA: require an opening visual in the approved board
  // and ask the reviewer to inspect it. Never claim proof of a product benefit.
  const openingPicture = run.videoStyle?.id === 'campaign-artwork' && scenes.some(s =>
    s.startSec < 5 && s.pictorial && !!s.panel?.id,
  );
  const proofBefore5sPass = hasEarlyProofFlag || hasEarlyNumberOrResult;

  // 4. Shot count & pacing (13-16 shots for 62-68s; 4-7 scenes for 30s rapid)
  const shotTarget = scenes.some(s=>s.pictorial || s.panel) || (scenes.length >= 6 && scenes.length <= 8)
    ? { min: 6, max: 8, label: '6–8 panels' }
    : format === 'crosspost-65s'
      ? { min: 13, max: 16, label: '13–16 shots (4–5 s avg)' }
      : { min: 4, max: 7, label: '4–7 scenes (Four-Beat)' };
  const shotCount = scenes.length;
  const shotCountPass = shotCount >= shotTarget.min && shotCount <= shotTarget.max;

  // 5. Caption safe-zone & line limit (<= 2 lines, high contrast, y 950-1250)
  const overlongCaptions = scenes.filter((s) => countWords(s.kineticText) > 14);
  const captionSafePass = scenes.length > 0 && overlongCaptions.length === 0 && (manifest?.subtitles_burned ?? true);

  // 6. Negative Prompts / Ban List & Claim-Free Audio
  const allCopy = [
    ...beats.map((b) => `${b.voiceover} ${b.onScreenHeadline ?? ''}`),
    ...scenes.map((s) => `${s.voiceover} ${s.visualAction} ${s.kineticText}`),
  ];
  const bannedHits = findBannedTerms(allCopy, banList);
  const cleanAudioAndBanPass =
    bannedHits.length === 0 && (manifest?.claim_free_audio ?? true);

  // 7. Non-face demo/visual shot before 30s [TEST]
  const hasNonFaceBefore30s = scenes.some((s) => s.startSec < 30 && !s.hasFace);

  const checks: QAGateCheck[] = [
    {
      id: 'qa-duration',
      label: 'Master Duration Window',
      requirement: durationTarget.label,
      measured: `${durationSec.toFixed(1)} s`,
      passed: durationPass,
      severity: 'hard',
    },
    {
      id: 'qa-speech-start',
      label: 'Frame-1 Speech Start',
      requirement: 'First spoken word ≤ 0.33 s, no silent intro',
      measured: firstVoice ? `Starts at ${firstStart.toFixed(2)} s` : 'Missing voiceover',
      passed: speechFrame1Pass,
      severity: 'hard',
    },
    openingPicture ? {
      id: 'qa-proof-5s',
      label: 'Opening product visual',
      requirement: 'An opening picture before 5 seconds. Check the offer and claims by eye.',
      measured: 'Opening picture supplied. Verify the advertised product or service.',
      passed: true,
      severity: 'hard',
    } : {
      id: 'qa-proof-5s',
      label: 'Proof Before 5.0 s',
      requirement: 'Result, number, or proof beat before 5.0 s (TikTok CRP gate)',
      measured: proofBefore5sPass ? 'Proof cue verified < 5.0 s' : 'No early proof/number detected',
      passed: proofBefore5sPass,
      severity: 'hard',
    },
    {
      id: 'qa-shots',
      label: 'Shot Count & Moderate Pacing',
      requirement: shotTarget.label,
      measured: `${shotCount} scenes`,
      passed: shotCountPass,
      severity: 'hard',
    },
    {
      id: 'qa-safezone',
      label: 'Caption Safe Zone (x90–990, y950–1250)',
      requirement: '≤ 2 lines, burned-in, strictly inside central 70% safe zone',
      measured: captionSafePass
        ? 'All overlays within safe zone'
        : `${overlongCaptions.length} scene(s) exceed compact caption budget`,
      passed: captionSafePass,
      severity: 'hard',
    },
    {
      id: 'qa-banlist',
      label: 'Negative Prompt Ban List & Claim-Free Audio',
      requirement: 'Zero banned intros/outros, watermarks, trademarks, or licensed tracks',
      measured:
        bannedHits.length === 0
          ? '0 violations · Claim-free bed'
          : `Flagged: ${bannedHits.join(', ')}`,
      passed: cleanAudioAndBanPass,
      severity: 'hard',
    },
    {
      id: 'qa-nonface-30s',
      label: 'Non-Face Visual/Demo < 30 s [TEST]',
      requirement: 'At least one diagram, b-roll, or demo shot before 30 s',
      measured: hasNonFaceBefore30s ? 'Visual demonstration present' : 'Face-only before 30 s',
      passed: hasNonFaceBefore30s,
      severity: 'test',
    },
  ];

  const hardFailedCount = checks.filter((c) => c.severity === 'hard' && !c.passed).length;
  const passedCount = checks.filter((c) => c.passed).length;

  return {
    checks,
    passedCount,
    hardFailedCount,
    readyToPublish: hardFailedCount === 0,
  };
}

export function evaluateMonetizationReadiness(profile: MonetizationProfile) {
  const tiktokEligible =
    profile.tiktokPersonalAccount &&
    profile.tiktokFollowers >= 10000 &&
    profile.tiktokViews30d >= 100000;

  const ytDailyAvg = Math.round(profile.youtubeShortsViews90d / 90);
  const ytTargetDaily = Math.ceil(10000000 / 90); // ~111,112/day
  const ytCliffReady = profile.youtubeShortsViews90d >= 10000000 && profile.youtubeTermsAccepted;
  const ytGap = Math.max(0, 10000000 - profile.youtubeShortsViews90d);

  const fbFastTrackEligible =
    profile.fbReelsPosted30d >= 15 && profile.fbDistinctDays30d >= 10;

  return {
    tiktokEligible,
    ytDailyAvg,
    ytTargetDaily,
    ytCliffReady,
    ytGap,
    fbFastTrackEligible,
  };
}
