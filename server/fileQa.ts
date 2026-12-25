import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { CAPTION_FONT } from '../src/utils/canvasRenderer';
import type { QaCheck } from '../src/types/media';
import type { LayoutSample, TextBox } from './frameLayout';
import { getLogger } from './logger';

const execFileAsync = promisify(execFile);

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
/** A proof figure still fading in below this opacity is drawn but not yet readable. */
export const PROOF_MIN_ALPHA = 0.5;
export const CAPTION_ROW_LUMA = 180;
export const CAPTION_ROW_MIN_PIXELS = 3;
export const CAPTION_LINE_MIN_ROWS = 12;
/** Bright rows shorter than this share of the tallest line are letter tails, not a line. */
const CAPTION_TAIL_SHARE = 0.4;
export const MAX_CAPTION_LINES = 2;
export const MAX_CAPTION_WORDS_PER_LINE = 7;
/**
 * Upper speech band (fricatives, third formant). The studio pluck bed is a triangle wave whose harmonics fall
 * 12 dB per octave, so above 3 kHz its plucks sit 15-20 dB under narration, where at 1.2 kHz they were within 7 dB.
 */
export const SPEECH_BAND_FILTER = 'highpass=f=3000,lowpass=f=6000';
/** Speech-band analysis: 10 ms RMS windows over 16 kHz mono PCM, at most the first two minutes. */
export const SPEECH_SAMPLE_RATE = 16000;
export const SPEECH_WINDOW_SEC = 0.01;
const SPEECH_ANALYSIS_MAX_SEC = 120;
/** A window is voiced when it is within this many dB of the file's loud (95th percentile) speech-band level. */
export const SPEECH_ACTIVE_BELOW_REF_DB = 12;
/** Onset is the first window that starts a run with at least SPEECH_RUN_MIN_ACTIVE voiced of SPEECH_RUN_WINDOWS. */
export const SPEECH_RUN_WINDOWS = 8;
export const SPEECH_RUN_MIN_ACTIVE = 5;
/**
 * A struck note is not speech: after its peak it decays steadily (each step between -1 and +5 dB, averaging
 * 0.7-2.5 dB per window) for PLUCK_DECAY_WINDOWS. The decoded studio pluck loses about 1.5 dB per window for
 * 200 ms; spoken words end in a few windows or keep moving.
 */
const PLUCK_DECAY_WINDOWS = 12;
const PLUCK_STEP_DB = { min: -1, max: 5 } as const;
const PLUCK_MEAN_DECAY_DB = { min: 0.7, max: 2.5 } as const;
/** Below this the file has no audible speech-band content at all, so there is nothing to measure. */
const SPEECH_MIN_REF_DB = -60;
/** The onset is walked back over the first syllable's rising edge, by at most 20 ms. */
const SPEECH_EDGE_BELOW_REF_DB = 24;
const SPEECH_EDGE_MAX_WINDOWS = 2;
export const LAYOUT_SAMPLE_EVERY_N_FRAMES = 3;
const MAX_NAMED_OFFENDERS = 3;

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

/** RMS level in dBFS of each SPEECH_WINDOW_SEC window of s16le mono PCM (a trailing partial window is dropped). */
export function speechBandLevelsDb(pcm: Buffer, sampleRate: number = SPEECH_SAMPLE_RATE): number[] {
  const windowSamples = Math.round(sampleRate * SPEECH_WINDOW_SEC);
  const windows = Math.floor(pcm.length / 2 / windowSamples);
  const levels: number[] = [];
  for (let w = 0; w < windows; w++) {
    let sum = 0;
    for (let i = 0; i < windowSamples; i++) {
      const value = pcm.readInt16LE((w * windowSamples + i) * 2) / 32768;
      sum += value * value;
    }
    levels.push(10 * Math.log10(sum / windowSamples + 1e-12));
  }
  return levels;
}

/** True when the run peaking at `peak` decays like a struck note, or ends too close to EOF to tell (fail closed). */
function decaysLikeStruckNote(levelsDb: readonly number[], peak: number): boolean {
  if (peak + PLUCK_DECAY_WINDOWS >= levelsDb.length) return true;
  for (let i = peak + 1; i <= peak + PLUCK_DECAY_WINDOWS; i++) {
    const step = levelsDb[i - 1] - levelsDb[i];
    if (step < PLUCK_STEP_DB.min || step > PLUCK_STEP_DB.max) return false;
  }
  const mean = (levelsDb[peak] - levelsDb[peak + PLUCK_DECAY_WINDOWS]) / PLUCK_DECAY_WINDOWS;
  return mean >= PLUCK_MEAN_DECAY_DB.min && mean <= PLUCK_MEAN_DECAY_DB.max;
}

/**
 * First speech in the upper speech band, in seconds. A window is voiced when it is within
 * SPEECH_ACTIVE_BELOW_REF_DB of the file's 95th-percentile window level; onset is the first voiced window that
 * starts a run of SPEECH_RUN_MIN_ACTIVE voiced of SPEECH_RUN_WINDOWS whose peak does not decay like a struck note,
 * walked back over the syllable's rising edge. Returns null when it cannot be measured (too little audio, no
 * speech-band content, nothing but struck notes): an unmeasurable onset is a fail, never a pass at 0.
 */
export function speechOnsetFromLevels(levelsDb: readonly number[]): number | null {
  if (levelsDb.length < SPEECH_RUN_WINDOWS || !levelsDb.every(Number.isFinite)) return null;
  const sorted = [...levelsDb].sort((a, b) => a - b);
  const ref = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
  if (ref < SPEECH_MIN_REF_DB) return null;
  const active = levelsDb.map((level) => level >= ref - SPEECH_ACTIVE_BELOW_REF_DB);
  for (let start = 0; start + SPEECH_RUN_WINDOWS <= levelsDb.length; start++) {
    if (!active[start]) continue;
    let voiced = 0;
    let peak = start;
    for (let i = start; i < start + SPEECH_RUN_WINDOWS; i++) {
      if (active[i]) voiced++;
      if (levelsDb[i] > levelsDb[peak]) peak = i;
    }
    if (voiced < SPEECH_RUN_MIN_ACTIVE || decaysLikeStruckNote(levelsDb, peak)) continue;
    let onset = start;
    const edgeFloor = ref - SPEECH_EDGE_BELOW_REF_DB;
    while (onset > 0 && start - onset < SPEECH_EDGE_MAX_WINDOWS && levelsDb[onset - 1] < levelsDb[onset] && levelsDb[onset - 1] >= edgeFloor) onset--;
    return Math.round(onset * SPEECH_WINDOW_SEC * 1000) / 1000;
  }
  return null;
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
  // The tails of letters like "y" can stand apart from their line; a real line is far taller than they are.
  const tallest = runs.reduce((max, [from, to]) => Math.max(max, to - from + 1), 0);
  const lines = runs.filter(([from, to]) => to - from + 1 >= tallest * CAPTION_TAIL_SHARE);
  return { lines: lines.length, runs: lines };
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
      // Only figure values the renderer tagged count; scene labels, headlines and captions with digits never do.
      if (box.role !== 'proof' || (box.alpha ?? 1) < PROOF_MIN_ALPHA) continue;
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

// Caption lines are 64px apart; word centres drift by ~12px with ascenders and descenders, so group within 24px.
const LINE_GROUP_TOLERANCE_PX = 24;

/** Captions are found by role; a layout stored before captions carried one is read by the font they were drawn in. */
export function captionLineStats(layout: LayoutSample[]): CaptionStats {
  const hasRole = layout.some((sample) => sample.boxes.some((box) => box.role === 'caption'));
  const isCaption = (box: TextBox) => (hasRole ? box.role === 'caption' : box.font === CAPTION_FONT);
  let maxLines = 0;
  let maxWords = 0;
  let minWords = Number.POSITIVE_INFINITY;
  const outOfBand: TextBox[] = [];
  for (const sample of layout) {
    const lines: Array<{ y: number; seen: Set<string>; words: number }> = [];
    for (const box of sample.boxes) {
      if (!isCaption(box)) continue;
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

const FOOTAGE = 'Not assessed (generated video)';
/** Generated video has no drawn figures to find, so whether proof lands before 5 s is for the editor to judge. */
const footageProofCheck = (): QaCheck => ({
  ...IDS.proof, group: 'measured', status: 'not_assessed', passed: true, measured: FOOTAGE, requirement: PROOF_REQUIREMENT,
  secondary: 'Check by eye that the first proof lands before 5 s',
});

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
  // The verdict is pixel-based: named offenders only explain a failure, they never cause one.
  const pixelFail = failingRegions > 0 || bandOffenders.length > 0;
  const offenders = input.offenders.length > 0 ? input.offenders : bandOffenders;
  const outsideCount = pixelFail ? Math.max(offenders.length, 1) : 0;
  const linesFail = captions.maxLines > MAX_CAPTION_LINES;
  const wordsFail = captions.maxWordsPerLine > MAX_CAPTION_WORDS_PER_LINE;
  const passed = outsideCount === 0 && !linesFail && !wordsFail;

  const details: string[] = [];
  if (outsideCount > 0) {
    const shown = offenders.slice(0, MAX_NAMED_OFFENDERS).join('; ');
    const more = offenders.length > MAX_NAMED_OFFENDERS ? ` and ${offenders.length - MAX_NAMED_OFFENDERS} more` : '';
    const listed = offenders.length > 0 ? ` ${shown}${more}.` : '';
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

// ---------------------------------------------------------------------------
// FFmpeg runners. Every call uses argument arrays (no shell); numeric arguments are rounded
// integers built here, never taken from file contents or user text.
// ---------------------------------------------------------------------------

const FFMPEG_TIMEOUT_MS = 60_000;
const FRAME_WIDTH = 1080;
const FRAME_HEIGHT = 1920;
const CAPTION_CROP = { w: 900, h: 300, x: 90, y: 950 } as const;

interface RunOptions {
  signal?: AbortSignal;
}

async function ffmpegText(args: string[], options: RunOptions = {}): Promise<{ stdout: string; stderr: string }> {
  const { stdout, stderr } = await execFileAsync('ffmpeg', args, {
    timeout: FFMPEG_TIMEOUT_MS,
    maxBuffer: 8 * 1024 * 1024,
    signal: options.signal,
  });
  return { stdout, stderr };
}

// framelog=-8 is AV_LOG_QUIET as a number: the named value `quiet` is rejected by the FFmpeg 5.1 in the Docker image.
export async function measureLoudness(file: string, options: RunOptions = {}) {
  const { stderr } = await ffmpegText(['-nostats', '-hide_banner', '-i', file, '-vn', '-af', 'ebur128=peak=true:framelog=-8', '-f', 'null', '-'], options);
  return parseEbur128Summary(stderr);
}

/** Decodes the speech band of the master's audio and returns the first sustained speech, or null when unmeasurable. */
export async function measureSpeechOnset(file: string, options: RunOptions = {}): Promise<number | null> {
  const { stdout } = await execFileAsync('ffmpeg', [
    '-nostdin', '-v', 'error', '-i', file, '-vn', '-t', String(SPEECH_ANALYSIS_MAX_SEC), '-af', SPEECH_BAND_FILTER,
    '-ac', '1', '-ar', String(SPEECH_SAMPLE_RATE), '-f', 's16le', 'pipe:1',
  ], { encoding: 'buffer', timeout: FFMPEG_TIMEOUT_MS, maxBuffer: SPEECH_ANALYSIS_MAX_SEC * SPEECH_SAMPLE_RATE * 2 + 1024 * 1024, signal: options.signal });
  return speechOnsetFromLevels(speechBandLevelsDb(stdout));
}

const OUTSIDE_REGIONS = {
  top: 'crop=1080:270:0:0',
  bottom: 'crop=1080:670:0:1250',
  left: 'crop=90:980:0:270',
  right: 'crop=90:980:990:270',
} as const;

async function maxYmax(file: string, cropFilter: string, options: RunOptions, seek?: number): Promise<number> {
  const args = ['-nostdin', '-v', 'error'];
  if (seek !== undefined) args.push('-ss', seek.toFixed(3));
  args.push('-i', file);
  if (seek !== undefined) args.push('-frames:v', '1');
  const prefix = seek === undefined ? 'fps=10,' : '';
  args.push('-vf', `${prefix}${cropFilter},signalstats,metadata=print:key=lavfi.signalstats.YMAX:file=-`, '-an', '-f', 'null', '-');
  const { stdout } = await ffmpegText(args, options);
  const values = parseSignalstatsYmax(stdout);
  if (values.length === 0) throw new Error('no frames measured');
  return Math.max(...values);
}

export async function measureOutsideZoneLuma(file: string, options: RunOptions = {}) {
  const [top, bottom, left, right] = await Promise.all(
    (Object.keys(OUTSIDE_REGIONS) as Array<keyof typeof OUTSIDE_REGIONS>).map((region) => maxYmax(file, OUTSIDE_REGIONS[region], options)),
  );
  return { top, bottom, left, right };
}

export async function measureBoxLuma(
  file: string,
  timeSec: number,
  box: { x0: number; y0: number; x1: number; y1: number },
  options: RunOptions = {},
): Promise<number> {
  const pad = 4;
  const x0 = Math.max(0, Math.floor(box.x0) - pad);
  const y0 = Math.max(0, Math.floor(box.y0) - pad);
  const x1 = Math.min(FRAME_WIDTH, Math.ceil(box.x1) + pad);
  const y1 = Math.min(FRAME_HEIGHT, Math.ceil(box.y1) + pad);
  const w = x1 - x0;
  const h = y1 - y0;
  if (![x0, y0, w, h, timeSec].every(Number.isFinite) || w < 2 || h < 2) throw new Error('degenerate box');
  return maxYmax(file, `crop=${w}:${h}:${x0}:${y0}`, options, Math.max(0, timeSec));
}

/** Streams gray caption-band frames from FFmpeg so a long video is never buffered whole. */
export function measureCaptionLines(file: string, options: RunOptions = {}): Promise<{ maxLines: number; frames: number }> {
  const frameBytes = CAPTION_CROP.w * CAPTION_CROP.h;
  const args = ['-nostdin', '-v', 'error', '-i', file, '-an', '-vf', `fps=5,crop=${CAPTION_CROP.w}:${CAPTION_CROP.h}:${CAPTION_CROP.x}:${CAPTION_CROP.y},format=gray`, '-f', 'rawvideo', 'pipe:1'];
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'ignore'], signal: options.signal, timeout: FFMPEG_TIMEOUT_MS });
    let pending: Buffer = Buffer.alloc(0);
    let maxLines = 0;
    let frames = 0;
    child.stdout.on('data', (chunk: Buffer) => {
      pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk]);
      while (pending.length >= frameBytes) {
        maxLines = Math.max(maxLines, countCaptionLines(pending.subarray(0, frameBytes), CAPTION_CROP.w, CAPTION_CROP.h).lines);
        frames += 1;
        pending = pending.subarray(frameBytes);
      }
    });
    child.on('error', reject);
    child.on('close', (code, signal) => {
      if (code !== 0 || signal) return reject(new Error('caption measurement failed'));
      if (frames === 0) return reject(new Error('no frames measured'));
      resolve({ maxLines, frames });
    });
  });
}

export interface MeasureMasterOptions {
  source: MasterSource;
  layout: LayoutSample[] | null;
  fonts: FontStatus | 'not_recorded' | null;
  signal?: AbortSignal;
  /** The picture is generated video filling the whole frame; only what the studio drew on top can be judged. */
  footage?: boolean;
}

function offenderNames(layout: LayoutSample[]): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  const note = (box: TextBox, edge: string, value: number) => {
    const key = `${box.text}|${edge}`;
    if (seen.has(key)) return;
    seen.add(key);
    names.push(`'${box.text}' ${edge} edge ${edge === 'left' || edge === 'right' ? 'x' : 'y'}=${Math.round(value)}`);
  };
  for (const sample of layout) {
    for (const box of sample.boxes) {
      if (box.y0 < SAFE_ZONE.y0) note(box, 'top', box.y0);
      if (box.y1 > SAFE_ZONE.y1) note(box, 'bottom', box.y1);
      if (box.x0 < SAFE_ZONE.x0) note(box, 'left', box.x0);
      if (box.x1 > SAFE_ZONE.x1) note(box, 'right', box.x1);
    }
  }
  return names;
}

/** The error a cancelled measurement raises; the render job handler reads `name` to cancel rather than fail. */
export function measurementAbortError(): Error {
  return Object.assign(new Error('The file QA measurement was cancelled.'), { name: 'AbortError', code: 'JOB_CANCELLED' });
}

async function attempt<T>(check: string, work: () => Promise<T>, signal: AbortSignal | undefined): Promise<T | null> {
  try {
    return await work();
  } catch (err) {
    // A cancelled job is not a measurement failure: degrading to Not measured would keep a "failed" master.
    if (signal?.aborted) throw measurementAbortError();
    // Fixed fields only: ffmpeg stderr and temp paths stay out of the log line.
    getLogger().warn({ check, reason: err instanceof Error ? err.name : 'unknown' }, 'file QA measurement failed');
    return null;
  }
}

/**
 * Measures the actual master and returns the five measured QA checks. A failed measurement degrades to Not measured;
 * the only throw is an AbortError when `signal` fires, so a cancelled job is cancelled rather than failed.
 */
export async function measureMaster(file: string, options: MeasureMasterOptions): Promise<QaCheck[]> {
  const { source, layout, fonts, signal } = options;
  if (signal?.aborted) throw measurementAbortError();
  const run: RunOptions = { signal };
  const [loudness, onset] = await Promise.all([
    attempt('loudness', () => measureLoudness(file, run), signal),
    attempt('speech-onset', () => measureSpeechOnset(file, run), signal),
  ]);
  const checks: QaCheck[] = [loudnessCheck(loudness), speechOnsetCheck(onset, source)];

  if (source !== 'studio-render') {
    return [...checks, proofCheck(null, source), safeZoneCheck(null, source), fontsCheck(null, source)];
  }
  if (!layout) {
    return [...checks, notMeasuredCheck(IDS.proof, PROOF_REQUIREMENT), notMeasuredCheck(IDS.safeZone, SAFE_ZONE_REQUIREMENT), fontsCheck(fonts, source)];
  }

  if (options.footage) {
    // Pixels outside the safe zone belong to the video, so the drawn text's own boxes are judged instead.
    const offenders = offenderNames(layout);
    const luma = offenders.length > 0 ? 255 : 0;
    const safe = safeZoneCheck({ regionMaxLuma: { top: luma, bottom: 0, left: 0, right: 0 }, captions: captionLineStats(layout), offenders }, source);
    return [...checks, footageProofCheck(), safe, fontsCheck(fonts, source)];
  }

  const [regions, pixelCaptions] = await Promise.all([
    attempt('outside-zone', () => measureOutsideZoneLuma(file, run), signal),
    attempt('caption-lines', () => measureCaptionLines(file, run), signal),
  ]);
  const stats = captionLineStats(layout);
  const safeInput: SafeZoneInput | null =
    regions && pixelCaptions
      ? {
          regionMaxLuma: regions,
          captions: { ...stats, maxLines: Math.max(stats.maxLines, pixelCaptions.maxLines) },
          offenders: offenderNames(layout),
        }
      : null;

  const first = findFirstProof(layout);
  let proof: ProofInput | 'none' | null;
  if (!first) {
    proof = 'none';
  } else {
    const luma = await attempt('proof-luma', () => measureBoxLuma(file, first.timeSec, first.box, run), signal);
    proof = luma === null ? null : { ...first, verifiedLuma: luma };
  }

  if (signal?.aborted) throw measurementAbortError();
  return [...checks, proofCheck(proof, source), safeZoneCheck(safeInput, source), fontsCheck(fonts, source)];
}
