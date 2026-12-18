import { CAPTION_FONT } from '../src/utils/canvasRenderer';
import type { QaCheck } from '../src/types/media';
import type { LayoutSample, TextBox } from './frameLayout';

// Thresholds (HANDOFF section 5, Phase 5 decisions D-09..D-12). Kept as named constants so the
// editorial owner can amend them in one place.
export const LOUDNESS_TARGET_LUFS = -14;
export const LOUDNESS_TOLERANCE_LU = 1;
export const SPEECH_ONSET_MAX_SEC = 0.33;
export const PROOF_DEADLINE_SEC = 5.0;
export const SAFE_ZONE = { x0: 90, x1: 990, y0: 270, y1: 1250 } as const;
export const CAPTION_BAND = { y0: 950, y1: 1250 } as const;
/** Background luma is 31-33 on studio renders; anything brighter outside the zone is content. */
export const OUTSIDE_ZONE_MAX_LUMA = 40;
/** The encoded proof box must be at least this bright, or the declared proof is not really visible. */
export const PROOF_MIN_LUMA = 100;
export const PROOF_MIN_PX = 28;
export const CAPTION_ROW_LUMA = 180;
export const CAPTION_ROW_MIN_PIXELS = 3;
export const CAPTION_LINE_MIN_ROWS = 12;
export const MAX_CAPTION_LINES = 2;
export const MAX_CAPTION_WORDS_PER_LINE = 7;
/** Speech formant band so a music bed does not mask the first spoken word. */
export const SPEECH_BAND_FILTER = 'highpass=f=1200,lowpass=f=4500,silencedetect=n=-45dB:d=0.04';
export const LAYOUT_SAMPLE_EVERY_N_FRAMES = 3;

export type MasterSource = 'studio-render' | 'external-upload' | 'browser-transcode';
export interface FontStatus {
  loaded: string[];
  missing: string[];
}

// ---------------------------------------------------------------------------
// Parsers
// ---------------------------------------------------------------------------

export function parseEbur128Summary(stderr: string): { lufs: number; lra: number; truePeakDbfs: number } | null {
  const at = stderr.lastIndexOf('Summary:');
  if (at < 0) return null;
  const summary = stderr.slice(at);
  const num = (re: RegExp) => {
    const match = re.exec(summary);
    return match ? Number(match[1]) : Number.NaN;
  };
  const lufs = num(/I:\s+(-?\d+(?:\.\d+)?) LUFS/);
  const lra = num(/LRA:\s+(-?\d+(?:\.\d+)?) LU/);
  const truePeakDbfs = num(/Peak:\s+(-?\d+(?:\.\d+)?) dBFS/);
  return [lufs, lra, truePeakDbfs].every(Number.isFinite) ? { lufs, lra, truePeakDbfs } : null;
}

/** Onset = end of a silence that starts at 0; no leading silence means audio from the first sample. */
export function parseSpeechOnsetSec(stderr: string): number {
  const start = /silence_start:\s*(-?\d+(?:\.\d+)?)/.exec(stderr);
  const end = /silence_end:\s*(\d+(?:\.\d+)?)/.exec(stderr);
  return start && Math.abs(Number(start[1])) < 0.001 && end ? Number(end[1]) : 0;
}

export function parseSignalstatsYmax(text: string): number[] {
  return [...text.matchAll(/lavfi\.signalstats\.YMAX=(\d+(?:\.\d+)?)/g)].map((match) => Number(match[1]));
}

/** Counts bright text lines in one gray caption-band frame (row runs of at least CAPTION_LINE_MIN_ROWS). */
export function countCaptionLines(gray: Uint8Array, width: number, height: number): { lines: number; runs: Array<[number, number]> } {
  const runs: Array<[number, number]> = [];
  let runStart = -1;
  const closeRun = (endRow: number) => {
    if (runStart >= 0 && endRow - runStart >= CAPTION_LINE_MIN_ROWS) runs.push([runStart, endRow - 1]);
    runStart = -1;
  };
  for (let row = 0; row < height; row++) {
    let bright = 0;
    const offset = row * width;
    for (let col = 0; col < width; col++) {
      if (gray[offset + col] > CAPTION_ROW_LUMA && ++bright >= CAPTION_ROW_MIN_PIXELS) break;
    }
    if (bright >= CAPTION_ROW_MIN_PIXELS) {
      if (runStart < 0) runStart = row;
    } else {
      closeRun(row);
    }
  }
  closeRun(height);
  return { lines: runs.length, runs };
}

// ---------------------------------------------------------------------------
// Layout analysis (from the render-time text boxes)
// ---------------------------------------------------------------------------

export interface ProofFound {
  timeSec: number;
  box: TextBox;
}

export function findFirstProof(layout: LayoutSample[]): ProofFound | null {
  for (const sample of layout) {
    for (const box of sample.boxes) {
      const centre = (box.y0 + box.y1) / 2;
      if (/\d/.test(box.text) && box.px >= PROOF_MIN_PX && centre >= SAFE_ZONE.y0 && centre <= SAFE_ZONE.y1) {
        return { timeSec: sample.timeSec, box };
      }
    }
  }
  return null;
}

export interface CaptionStats {
  maxLines: number;
  maxWordsPerLine: number;
  minWordsPerLine: number;
  outOfBand: TextBox[];
}

const LINE_GROUP_TOLERANCE_PX = 8;

export function captionLineStats(layout: LayoutSample[], captionFont: string = CAPTION_FONT): CaptionStats {
  let maxLines = 0;
  let maxWords = 0;
  let minWords = Number.POSITIVE_INFINITY;
  const outOfBand: TextBox[] = [];
  for (const sample of layout) {
    const lines: Array<{ y: number; seen: Set<string>; words: number }> = [];
    for (const box of sample.boxes) {
      if (box.font !== captionFont) continue;
      if (box.y0 < CAPTION_BAND.y0 || box.y1 > CAPTION_BAND.y1) outOfBand.push(box);
      const y = (box.y0 + box.y1) / 2;
      let line = lines.find((candidate) => Math.abs(candidate.y - y) <= LINE_GROUP_TOLERANCE_PX);
      if (!line) {
        line = { y, seen: new Set(), words: 0 };
        lines.push(line);
      }
      // A word drawn twice at the same spot (highlight pass) is still one word.
      const key = `${box.text}|${Math.round(box.x0)}`;
      if (line.seen.has(key)) continue;
      line.seen.add(key);
      line.words += box.text.trim().split(/\s+/).filter(Boolean).length;
    }
    maxLines = Math.max(maxLines, lines.length);
    for (const line of lines) {
      maxWords = Math.max(maxWords, line.words);
      minWords = Math.min(minWords, line.words);
    }
  }
  return {
    maxLines,
    maxWordsPerLine: maxWords,
    minWordsPerLine: Number.isFinite(minWords) ? minWords : 0,
    outOfBand,
  };
}

// ---------------------------------------------------------------------------
// Check builders
// ---------------------------------------------------------------------------

const NOT_MEASURED_DETAIL = 'Could not measure this check. Render again; if it keeps happening, contact an admin.';

const IDS = {
  loudness: { id: 'bin-loudness', label: 'Loudness' },
  speech: { id: 'bin-speech-start', label: 'First spoken word' },
  proof: { id: 'bin-proof', label: 'First proof figure' },
  safeZone: { id: 'bin-safezone', label: 'Safe zones' },
  fonts: { id: 'bin-fonts', label: 'Brand fonts loaded' },
} as const;

type CheckIdentity = (typeof IDS)[keyof typeof IDS];

export function notMeasuredCheck(identity: CheckIdentity, requirement: string): QaCheck {
  return {
    ...identity,
    group: 'measured',
    status: 'not_measured',
    passed: false,
    measured: 'Not measured',
    requirement,
    detail: NOT_MEASURED_DETAIL,
  };
}

function notAssessedCheck(identity: CheckIdentity, requirement: string, source: MasterSource): QaCheck {
  return {
    ...identity,
    group: 'measured',
    status: 'not_assessed',
    passed: true,
    measured: source === 'browser-transcode' ? 'Not assessed (browser recording)' : 'Not assessed (uploaded file)',
    requirement,
  };
}

function verdict(identity: CheckIdentity, requirement: string, passed: boolean, measured: string, extra: { detail?: string; secondary?: string }): QaCheck {
  return {
    ...identity,
    group: 'measured',
    status: passed ? 'pass' : 'fail',
    passed,
    measured,
    requirement,
    ...(extra.secondary ? { secondary: extra.secondary } : {}),
    ...(!passed && extra.detail ? { detail: extra.detail } : {}),
  };
}

const LOUDNESS_REQUIREMENT = '-14 LUFS ±1';
const SPEECH_REQUIREMENT = 'at or before 0.33 s';
const PROOF_REQUIREMENT = 'before 5.0 s';
const SAFE_ZONE_REQUIREMENT = 'Inside x 90–990, y 270–1250; captions ≤ 2 lines';
const FONTS_REQUIREMENT = 'all 3 loaded';

export function loudnessCheck(measure: { lufs: number; truePeakDbfs: number } | null): QaCheck {
  if (!measure) return notMeasuredCheck(IDS.loudness, LOUDNESS_REQUIREMENT);
  const away = Math.abs(measure.lufs - LOUDNESS_TARGET_LUFS);
  const passed = away <= LOUDNESS_TOLERANCE_LU;
  return verdict(IDS.loudness, LOUDNESS_REQUIREMENT, passed, `${measure.lufs.toFixed(1)} LUFS`, {
    secondary: `Peak ${measure.truePeakDbfs.toFixed(1)} dBTP`,
    detail: `Loudness is ${measure.lufs.toFixed(1)} LUFS, ${away.toFixed(1)} LU away from the -14 target. Re-render after adjusting the voiceover level.`,
  });
}

export function speechOnsetCheck(onsetSec: number | null, source: MasterSource): QaCheck {
  if (onsetSec === null || !Number.isFinite(onsetSec)) return notMeasuredCheck(IDS.speech, SPEECH_REQUIREMENT);
  const passed = onsetSec <= SPEECH_ONSET_MAX_SEC;
  return verdict(IDS.speech, SPEECH_REQUIREMENT, passed, `${onsetSec.toFixed(2)} s`, {
    secondary: source === 'external-upload' ? 'Uploaded file: music may mask the onset' : undefined,
    detail: `Speech starts at ${onsetSec.toFixed(2)} s, ${(onsetSec - SPEECH_ONSET_MAX_SEC).toFixed(2)} s too late. Trim leading silence in the voiceover and render again.`,
  });
}

export interface ProofInput extends ProofFound {
  /** Max luma of the declared box in the decoded frame; null when it could not be read. */
  verifiedLuma: number | null;
}

/** `null` means the measurement did not run; `'none'` means the layout holds no proof figure. */
export function proofCheck(input: ProofInput | 'none' | null, source: MasterSource): QaCheck {
  if (source !== 'studio-render') return notAssessedCheck(IDS.proof, PROOF_REQUIREMENT, source);
  if (input === null) return notMeasuredCheck(IDS.proof, PROOF_REQUIREMENT);
  if (input === 'none') {
    return verdict(IDS.proof, PROOF_REQUIREMENT, false, 'None found', {
      detail: 'No proof figure was found in the video. Add a stat scene and render again.',
    });
  }
  const seen = input.verifiedLuma !== null && input.verifiedLuma >= PROOF_MIN_LUMA;
  const measured = `${input.timeSec.toFixed(1)} s`;
  if (!seen) {
    return verdict(IDS.proof, PROOF_REQUIREMENT, false, measured, {
      detail: `The first proof figure "${input.box.text}" is declared at ${measured} but is not visible in the encoded frame. Render again; if it keeps happening, contact an admin.`,
    });
  }
  const passed = input.timeSec < PROOF_DEADLINE_SEC;
  return verdict(IDS.proof, PROOF_REQUIREMENT, passed, measured, {
    secondary: `"${input.box.text}" verified in the encoded frame`,
    detail: `The first proof figure appears at ${measured}. Move a stat or source earlier in the storyboard and render again.`,
  });
}

export interface SafeZoneInput {
  regionMaxLuma: { top: number; bottom: number; left: number; right: number };
  captions: CaptionStats;
  offenders: string[];
}

export function safeZoneCheck(input: SafeZoneInput | null, source: MasterSource): QaCheck {
  if (source !== 'studio-render') return notAssessedCheck(IDS.safeZone, SAFE_ZONE_REQUIREMENT, source);
  if (!input) return notMeasuredCheck(IDS.safeZone, SAFE_ZONE_REQUIREMENT);
  const { regionMaxLuma, captions } = input;
  const failingRegions = Object.values(regionMaxLuma).filter((luma) => luma > OUTSIDE_ZONE_MAX_LUMA).length;
  const bandOffenders = captions.outOfBand.map((box) => `caption "${box.text}" at y=${Math.round(box.y0)}-${Math.round(box.y1)}`);
  const offenders = input.offenders.length > 0 ? input.offenders : bandOffenders;
  const outsideCount = Math.max(offenders.length, failingRegions > 0 || bandOffenders.length > 0 ? 1 : 0);
  const linesFail = captions.maxLines > MAX_CAPTION_LINES;
  const wordsFail = captions.maxWordsPerLine > MAX_CAPTION_WORDS_PER_LINE;
  const passed = outsideCount === 0 && !linesFail && !wordsFail;

  const details: string[] = [];
  if (outsideCount > 0) {
    const listed = offenders.length > 0 ? ` ${offenders.join('; ')}.` : '';
    details.push(`${outsideCount} element(s) fall outside the safe zone:${listed} Move them inside x 90–990, y 270–1250 and render again.`);
  }
  if (linesFail) details.push(`Captions run ${captions.maxLines} lines. Shorten them to 2 lines.`);
  if (wordsFail) details.push(`Captions run ${captions.maxWordsPerLine} words on one line. Keep them to ${MAX_CAPTION_WORDS_PER_LINE} or fewer.`);

  const measured = passed
    ? 'All text inside'
    : outsideCount > 0
      ? `${outsideCount} outside`
      : linesFail
        ? `${captions.maxLines} caption lines`
        : `${captions.maxWordsPerLine} words per line`;
  const secondary =
    captions.maxLines === 0
      ? 'Captions: none detected'
      : `Captions: up to ${captions.maxLines} line${captions.maxLines === 1 ? '' : 's'}, ${captions.minWordsPerLine}–${captions.maxWordsPerLine} words per line`;
  return verdict(IDS.safeZone, SAFE_ZONE_REQUIREMENT, passed, measured, { secondary, detail: details.join(' ') });
}

export function fontsCheck(fonts: FontStatus | 'not_recorded' | null, source: MasterSource): QaCheck {
  if (source !== 'studio-render') return notAssessedCheck(IDS.fonts, FONTS_REQUIREMENT, source);
  if (fonts === 'not_recorded') {
    return {
      ...IDS.fonts,
      group: 'measured',
      status: 'not_assessed',
      passed: true,
      measured: 'Not recorded (rendered before bundled fonts)',
      requirement: FONTS_REQUIREMENT,
    };
  }
  if (!fonts) return notMeasuredCheck(IDS.fonts, FONTS_REQUIREMENT);
  if (fonts.missing.length === 0) {
    return verdict(IDS.fonts, FONTS_REQUIREMENT, true, fonts.loaded.join(', '), {});
  }
  const names = fonts.missing.join(', ');
  return verdict(IDS.fonts, FONTS_REQUIREMENT, false, `Missing: ${names}`, {
    detail: `Brand font ${names} did not load on the render host, so text used a fallback. This is a studio setup problem.`,
  });
}
