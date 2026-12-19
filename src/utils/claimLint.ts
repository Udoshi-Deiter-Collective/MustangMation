import type { ClaimFlag, ClaimFlagSource, ClaimLocation, ProductionRun } from '../types/pipeline';

export interface ClaimLintRule {
  id: string;
  pattern: RegExp;
  issue: string;
}

/** Starter set; the editorial owner amends this list. Patterns are linear (bounded repeats, no nested quantifiers). */
export const CLAIM_LINT_RULES: readonly ClaimLintRule[] = [
  {
    id: 'absolute-guarantee',
    pattern: /\b(guarantee[ds]?|risk[- ]free|can'?t lose|cannot lose|will make you)\b/gi,
    issue: 'Guarantees promise an outcome no one can promise.',
  },
  {
    id: 'absolute-universal',
    pattern: /\b(always|never|everyone|no one|nobody|100%)(?!\w)/gi,
    issue: 'Absolute words state as certain what is only usual.',
  },
  {
    id: 'absolute-certainty',
    pattern: /\b(proven|certain(ly)?|definitely)\b/gi,
    issue: 'Certainty words overstate what the source shows.',
  },
  {
    id: 'over-precise-exact',
    pattern: /\b(exact(ly)?|precisely)\b(?:\W+\w+){0,4}?\W+(\d|\$|%|how many|how much|years?|months?|weeks?|days?|dollars?|percent|times|amount|number|rate|cost|price)(?:\s+\w+)?/gi,
    issue: "'Exactly' implies precision this estimate does not have.",
  },
  {
    id: 'over-precise-figure',
    pattern: /(?:\b(?:about|approximately|roughly|around|estimated|projected|average|up to)|~)\W+\$?\d{1,3}(?:,\d{3})*\.\d{2,}|\$?\d{1,3}(?:,\d{3})*\.\d{2,}(?:\W+\w+){0,3}?\W+(?:estimated|projected|on average|approximately)\b/gi,
    issue: 'This figure is more precise than an estimate can be.',
  },
];

export function lintClaimText(text: string): { ruleId: string; quote: string; issue: string }[] {
  const found: { ruleId: string; quote: string; issue: string }[] = [];
  const seen = new Set<string>();
  for (const rule of CLAIM_LINT_RULES) {
    const pattern = new RegExp(rule.pattern.source, rule.pattern.flags);
    for (const match of text.matchAll(pattern)) {
      const quote = match[0].trim().slice(0, 200);
      const dedupe = quote.toLowerCase();
      if (!quote || seen.has(dedupe)) continue;
      seen.add(dedupe);
      found.push({ ruleId: rule.id, quote, issue: rule.issue });
    }
  }
  return found;
}

export interface ClaimTextSegment {
  location: ClaimLocation;
  text: string;
}

const PACKAGE_FIELDS: { ref: string; read: (pkg: NonNullable<ProductionRun['stage5']>['package']) => string | undefined }[] = [
  { ref: 'tiktok.caption', read: (p) => p.tiktok?.caption },
  { ref: 'tiktok.pinnedComment', read: (p) => p.tiktok?.pinnedComment },
  { ref: 'youtubeShorts.title', read: (p) => p.youtubeShorts?.title },
  { ref: 'youtubeShorts.description', read: (p) => p.youtubeShorts?.description },
  // Appended to the posted YouTube description as "Related: <link>" (WR-02).
  { ref: 'youtubeShorts.relatedVideoLink', read: (p) => p.youtubeShorts?.relatedVideoLink },
  { ref: 'instagramReels.caption', read: (p) => p.instagramReels?.caption },
  { ref: 'facebookReels.caption', read: (p) => p.facebookReels?.caption },
];

export function claimSegments(run: ProductionRun): ClaimTextSegment[] {
  const out: ClaimTextSegment[] = [];
  const push = (kind: ClaimLocation['kind'], ref: string, text: string | undefined) => {
    if (text && text.trim()) out.push({ location: { kind, ref }, text });
  };
  const s2 = run.stage2;
  if (s2) {
    s2.researchStats?.forEach((stat, i) => push('stat', `stat:${i}`, `${stat.value} ${stat.label}`));
    push('script', 'payoff', s2.payoffStatement);
    push('script', 'sendTrigger', s2.sendTriggerLine);
    s2.researchBullets?.forEach((text, i) => push('script', `bullet:${i}`, text));
    s2.learningPearls?.forEach((pearl, i) => push('script', `pearl:${i}`, pearl.text));
    for (const beat of s2.beats ?? []) {
      push('beat', `beat:${beat.id}:voiceover`, beat.voiceover);
      push('beat', `beat:${beat.id}:headline`, beat.onScreenHeadline);
    }
  }
  const scenes = [...(run.stage3?.scenes ?? [])].sort((a, b) => a.sceneNumber - b.sceneNumber);
  for (const scene of scenes) {
    push('scene', `scene:${scene.sceneNumber}:voiceover`, scene.voiceover);
    push('scene', `scene:${scene.sceneNumber}:kineticText`, scene.kineticText);
    const labels = Object.values(scene.graphicLabels ?? {}).filter((v): v is string => typeof v === 'string' && v.trim() !== '');
    push('label', `scene:${scene.sceneNumber}:labels`, labels.join(' · '));
  }
  const pkg = run.stage5?.package;
  if (pkg) for (const field of PACKAGE_FIELDS) push('package', field.ref, field.read(pkg));
  return out;
}

export function segmentText(run: ProductionRun, location: ClaimLocation): string | null {
  const match = claimSegments(run).find((s) => s.location.kind === location.kind && s.location.ref === location.ref);
  return match ? match.text : null;
}

/** FNV-1a 64-bit in BigInt so the browser and server compute the same key. */
export function claimFlagKey(source: ClaimFlagSource, location: ClaimLocation, quote: string): string {
  const input = `${source}|${location.kind}|${location.ref}|${quote.trim().toLowerCase()}`;
  const mask = (1n << 64n) - 1n;
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(input)) {
    hash ^= BigInt(byte);
    hash = (hash * 0x100000001b3n) & mask;
  }
  return hash.toString(16).padStart(16, '0');
}

export function lintRun(run: ProductionRun): ClaimFlag[] {
  const flags: ClaimFlag[] = [];
  for (const segment of claimSegments(run)) {
    for (const hit of lintClaimText(segment.text)) {
      flags.push({
        key: claimFlagKey('lint', segment.location, hit.quote),
        source: 'lint',
        location: segment.location,
        quote: hit.quote,
        issue: hit.issue,
      });
    }
  }
  return flags;
}

const PACKAGE_LABELS: Record<string, string> = {
  'tiktok.caption': 'TikTok caption',
  'tiktok.pinnedComment': 'Pinned comment',
  'youtubeShorts.title': 'YouTube title',
  'youtubeShorts.description': 'Description',
  'youtubeShorts.relatedVideoLink': 'Related video link',
  'instagramReels.caption': 'Instagram caption',
  'facebookReels.caption': 'Facebook caption',
};

export function claimLocationLabel(location: ClaimLocation): string {
  const parts = location.ref.split(':');
  switch (location.kind) {
    case 'stat': return `Research stat ${Number(parts[1]) + 1}`;
    case 'script':
      if (location.ref === 'payoff') return 'Payoff';
      if (location.ref === 'sendTrigger') return 'Send trigger';
      if (parts[0] === 'bullet') return `Research bullet ${Number(parts[1]) + 1}`;
      if (parts[0] === 'pearl') return `Learning pearl ${Number(parts[1]) + 1}`;
      return 'Script text';
    case 'beat':
      return parts[2] === 'headline' ? `Script beat ${parts[1]} headline` : `Script beat ${parts[1]} narration`;
    case 'scene':
      return parts[2] === 'kineticText' ? `On-screen text, scene ${parts[1]}` : `Scene ${parts[1]} narration`;
    case 'label': return `On-screen label, scene ${parts[1]}`;
    case 'package': return PACKAGE_LABELS[location.ref] ?? 'Script text';
    default: return 'Script text';
  }
}

const normalise = (value: string) => value.replace(/\s+/g, ' ').trim().toLowerCase();

export function quotePresent(text: string, quote: string): boolean {
  return normalise(text).includes(normalise(quote));
}
