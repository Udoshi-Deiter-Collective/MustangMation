import type { Stage2ScriptOutput, Stage3StoryboardOutput, StoryboardScene, VideoFormat } from '../types/pipeline';
import { campaignCopy, timeline, type Campaign } from './model';

export interface StoryPlan {
  script: Stage2ScriptOutput;
  board: Stage3StoryboardOutput;
  postCopy: string;
}

export const panelCount = (c: Campaign) => Math.max(6, Math.min(8, c.shots.length));
export const productionFormat = (c: Campaign): VideoFormat => (c.duration >= 45 ? 'crosspost-65s' : 'rapid-30s');
export function campaignRead(c: Campaign) {
  const name = c.brand.name.trim() || c.product.trim();
  const script =
    c.narration.trim() ||
    c.shots
      .flatMap((s) => [s.headline, s.body])
      .filter(Boolean)
      .join('. ');
  const lines: string[] = [];
  if (name && !script.toLocaleLowerCase().includes(name.toLocaleLowerCase())) lines.push(name + '.');
  lines.push(script);
  if (c.cta.trim() && !script.toLocaleLowerCase().includes(c.cta.trim().toLocaleLowerCase())) lines.push(c.cta.trim());
  return lines.filter(Boolean).join('\n');
}

/** Split the advertiser's own words, preferring natural pauses near each cut.
 * A script with an explicit line per panel bypasses automatic splitting. */
export function narrationLines(text: string, count: number): string[] {
  const manual = text
    .split(/\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (manual.length === count) return manual;
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length < count) return [];
  const lines: string[] = [];
  for (let i = 0; i < count - 1; i++) {
    const remaining = count - i;
    const target = words.length / remaining;
    let cut = Math.round(target),
      best = Infinity;
    for (let k = 1; k <= Math.min(words.length - remaining + 1, Math.ceil(target * 1.6)); k++) {
      const pause = /[.?!。？！]["”’]?$/.test(words[k - 1]) ? 0.45 : /[,，–—]$/.test(words[k - 1]) ? 0.2 : 0;
      const score = Math.abs(k - target) / target - pause;
      if (score < best) {
        best = score;
        cut = k;
      }
    }
    lines.push(words.splice(0, cut).join(' '));
  }
  return [...lines, words.join(' ')];
}

export function planFrames(c: Campaign, count: number) {
  const spans = timeline({ ...c, kind: 'video' });
  return Array.from({ length: count }, (_, index) => {
    const scene = Math.round((index * (spans.length - 1)) / (count - 1));
    const duplicates = Array.from({ length: count }, (_, i) => i).filter(
      (i) => Math.round((i * (spans.length - 1)) / (count - 1)) === scene,
    );
    return { scene, position: (duplicates.indexOf(index) + 0.5) / duplicates.length };
  });
}

export function planStory(
  c: Campaign,
  lines: string[],
  format: VideoFormat,
  frames: ReturnType<typeof planFrames>,
): StoryPlan {
  if (lines.length < 6 || lines.length > 8 || lines.length !== frames.length || lines.some((s) => !s.trim()))
    throw new Error('Give every panel a line of narration.');
  const generatedAt = new Date().toISOString();
  const seconds = format === 'rapid-30s' ? 30 : 65;
  const name = c.product || c.brand.name || c.title;
  const headline = c.shots[0].headline || name;
  const scenes: StoryboardScene[] = lines.map((line, i) => {
    const source = c.shots[frames[i].scene];
    const last = i === lines.length - 1;
    const kineticText = (last ? c.cta : source.headline) || name;
    return {
      sceneNumber: i + 1,
      startSec: Math.round((i * seconds) / lines.length),
      endSec: Math.round(((i + 1) * seconds) / lines.length),
      voiceover: line,
      kineticText,
      visualTemplate: 'metric-callout',
      hasFace: false,
      pictorial: true,
      highlightWords: [],
      audioSfx: '',
      camera: last ? 'still' : i % 2 ? 'pull' : 'push',
      visualAction: last
        ? 'Hold the final product shot and action.'
        : `Use the selected picture from scene ${frames[i].scene + 1}.`,
      assetPrompt: [name, source.headline, source.body, c.brand.tone].filter(Boolean).join(' · '),
      motionDirection: last
        ? 'Hold on the product.'
        : 'Keep the subject and packaging unchanged. Use a gentle camera move.',
    };
  });
  const script: Stage2ScriptOutput = {
    format,
    generatedAt,
    topicKeyword: name,
    payoffStatement: c.shots[0].body || headline,
    sendTriggerLine: c.cta,
    selectedHookId: 'a',
    hookVariants: [
      { id: 'a', label: 'Narration', mechanic: 'Opening line', line: lines[0], visualCue: headline },
      { id: 'b', label: 'Headline', mechanic: 'Headline first', line: headline, visualCue: headline },
      { id: 'c', label: 'Brand', mechanic: 'Product first', line: [name, headline].join('. '), visualCue: name },
    ],
    researchStats: [],
    researchBullets: [c.brief].filter(Boolean),
    learningPearls: c.brand.disclosure ? [{ kind: 'Required wording', text: c.brand.disclosure }] : [],
    targetWpm: 155,
    beats: scenes.map((s, i) => ({
      id: 'ad-' + s.sceneNumber,
      startSec: s.startSec,
      endSec: s.endSec,
      beatLabel: i === 0 ? 'Opening' : i === scenes.length - 1 ? 'Action' : 'Scene ' + s.sceneNumber,
      voiceover: s.voiceover,
      onScreenHeadline: s.kineticText,
    })),
  };
  return {
    script,
    postCopy: campaignCopy(c),
    board: { generatedAt, verificationStatus: 'draft', scenes, criticFlags: [] },
  };
}
