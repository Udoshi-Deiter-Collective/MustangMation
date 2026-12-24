import type {
  ContentPillar,
  LearnedHookFormula,
  ScriptBeat,
  Stage2ScriptOutput,
  TopicItem,
  VideoFormat,
} from '../types/pipeline';
import type { VisualStyleSnapshot } from '../types/visualStyle';
import { CUT_PAPER_SHADOWBOX_STYLE } from '../data/visualStyles';
import { estimateScriptMetrics, findBannedTerms } from './qaValidator';
import {
  classifyReferenceFile,
  formatReferenceBytes,
  referenceExtensionLabel,
  referencePlatformLabel,
  type ReferenceDraft,
} from './scriptReferences';

export interface Stage2ManifestInput {
  topic: TopicItem;
  pillar: ContentPillar;
  format: VideoFormat;
  script: Stage2ScriptOutput;
  videoStyle?: VisualStyleSnapshot;
  draft?: ReferenceDraft;
  learnedHooks?: LearnedHookFormula[];
  banList?: string[];
}

export function formatManifestTimecode(seconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function formatDurationSeconds(startSec: number, endSec: number): string {
  const raw = Math.max(0, endSec - startSec);
  const rounded = Number(raw.toFixed(1));
  return Number.isInteger(rounded) ? `${rounded}s` : `${rounded.toFixed(1)}s`;
}

function beatRoles(beat: ScriptBeat): string[] {
  const roles: string[] = [];
  if (beat.isProofShot) roles.push('Proof shot (<5s)');
  if (beat.opensLoop) roles.push('Opens curiosity loop');
  if (beat.closesLoop) roles.push('Closes curiosity loop');
  return roles;
}

function formatSpecFor(format: VideoFormat): {
  label: string;
  durationWindow: string;
  shotPacing: string;
} {
  if (format === 'crosspost-65s') {
    return {
      label: '62–68s Cross-Post Master (>1:00 TikTok CRP / YT Shorts / Reels)',
      durationWindow: '62.0–68.0 seconds',
      shotPacing: '13–16 visual shots averaging 4–5 seconds each across 3–5 numbered beats',
    };
  }
  return {
    label: '30s Four-Beat Rapid (27–32s)',
    durationWindow: '27.0–32.0 seconds',
    shotPacing: '4–7 punchy visual beats with tight sentence transitions (~75–85 words)',
  };
}

/**
 * Builds a comprehensive, self-contained video production manifest from all Stage 2
 * Script Writer data, formatted for copy/paste into external video generators such as
 * Runway or Higgsfield.
 */
export function buildStage2VideoManifest({
  topic,
  pillar,
  format,
  script,
  videoStyle,
  draft,
  learnedHooks = [],
  banList = [],
}: Stage2ManifestInput): string {
  const activeStyle = videoStyle ?? CUT_PAPER_SHADOWBOX_STYLE;
  const spec = formatSpecFor(format);
  const metrics = estimateScriptMetrics(script.beats, script.targetWpm);
  const activeHook =
    script.hookVariants.find((h) => h.id === script.selectedHookId) ??
    script.hookVariants[0];
  const alternateHooks = script.hookVariants.filter(
    (h) => !activeHook || h.id !== activeHook.id,
  );

  const bannedHits = findBannedTerms(
    [
      script.payoffStatement,
      script.sendTriggerLine,
      ...script.beats.map((b) => `${b.voiceover} ${b.onScreenHeadline ?? ''}`),
    ],
    banList,
  );

  const lines: string[] = [];

  // Header
  lines.push('================================================================');
  lines.push(`VIDEO PRODUCTION MANIFEST — TOPIC #${topic.topicCode}: ${topic.title}`);
  lines.push('Target Platforms: Runway / Higgsfield (External Pro Production)');
  lines.push('================================================================');
  lines.push('');

  // 1. Project & Format Overview
  lines.push('## 1. VIDEO OVERVIEW & TECHNICAL SPECS');
  lines.push(`- Topic: #${topic.topicCode} — ${topic.title}`);
  lines.push(`- Content Pillar: Pillar ${pillar.code} — ${pillar.name}`);
  lines.push(`- Primary Keyword: ${script.topicKeyword}`);
  lines.push(`- Target Audience: Gen Z & Young Millennials (ages 17–27), mobile-first vertical feed`);
  lines.push(`- Format: ${spec.label}`);
  if (script.format !== format) {
    lines.push(`- Note: Script was compiled for ${formatSpecFor(script.format).label}; adapt pacing to ${spec.durationWindow} if needed.`);
  }
  lines.push(`- Target Runtime: ${spec.durationWindow} (Script timeline: ${metrics.timelineDurationSec}s · Est. spoken: ~${metrics.spokenDurationSec}s · ${metrics.totalWords} words at ${script.targetWpm} WPM)`);
  lines.push(`- Aspect Ratio & Output: 9:16 vertical (1080×1920), 30 fps, H.264 video / AAC audio`);
  lines.push(`- Video Style: ${activeStyle.name}`);
  lines.push(`- Visual Direction: ${activeStyle.prompt}`);
  lines.push(`- Shot Pacing: ${spec.shotPacing}`);
  lines.push(`- Core Learning Pearl: ${topic.learningPearl}`);
  lines.push('');

  // 2. Narrative Architecture (Payoff, Send Trigger, Hooks)
  lines.push('## 2. NARRATIVE ARCHITECTURE & HOOK DIRECTION');
  lines.push(`- Core Payoff (Promised & Delivered): ${script.payoffStatement}`);
  lines.push(`- Spoken Send Trigger (Share Lever): "${script.sendTriggerLine}"`);
  lines.push('');

  if (activeHook) {
    lines.push('### Active Opening Hook (Use for Frame 1 / 0:00–0:03)');
    lines.push(`- Variant: ${activeHook.label}`);
    lines.push(`- Hook Mechanic: ${activeHook.mechanic}`);
    lines.push(`- Opening Spoken Line: "${activeHook.line}"`);
    lines.push(`- Opening Visual Cue: ${activeHook.visualCue}`);
    lines.push('');
  }

  if (alternateHooks.length > 0) {
    lines.push('### Alternate Hook Variants (Optional A/B Takes)');
    for (const variant of alternateHooks) {
      lines.push(`- ${variant.label} (${variant.mechanic})`);
      lines.push(`  Spoken: "${variant.line}"`);
      lines.push(`  Visual Cue: ${variant.visualCue}`);
    }
    lines.push('');
  }

  // 3. Timed Beat-by-Beat Script & Visual Direction
  lines.push('## 3. TIMED BEAT-BY-BEAT SCRIPT & SHOT DIRECTION');
  script.beats.forEach((beat, index) => {
    const start = formatManifestTimecode(beat.startSec);
    const end = formatManifestTimecode(beat.endSec);
    const dur = formatDurationSeconds(beat.startSec, beat.endSec);
    const roles = beatRoles(beat);
    const roleSuffix = roles.length > 0 ? ` [${roles.join(' · ')}]` : '';

    lines.push(`### Beat ${index + 1} (${start}–${end}, ${dur}) — ${beat.beatLabel}${roleSuffix}`);
    lines.push(`- Voiceover: "${beat.voiceover.trim()}"`);
    if (beat.onScreenHeadline?.trim()) {
      lines.push(`- On-Screen Headline / Kinetic Text: ${beat.onScreenHeadline.trim()}`);
    }
    if (index === 0 && activeHook?.visualCue) {
      lines.push(`- Opening Visual Action: ${activeHook.visualCue}`);
    }
    if (index === script.beats.length - 1) {
      lines.push('- Loop Ending Note: Deliver final clause smoothly so audio & visuals loop seamlessly back into Beat 1 Frame 1 (no end card or outro).');
    }
    lines.push('');
  });

  // 4. Full Continuous Voiceover Script
  lines.push('## 4. FULL CONTINUOUS VOICEOVER SCRIPT');
  lines.push(`(Target pace: ${script.targetWpm} WPM · ${metrics.totalWords} words · ~${metrics.spokenDurationSec}s spoken)`);
  lines.push('');
  lines.push(
    script.beats
      .map((b) => b.voiceover.trim())
      .filter(Boolean)
      .join(' '),
  );
  lines.push('');

  // 5. Fact-Checked Research, Data Callouts & Learning Pearls
  lines.push('## 5. RESEARCH FACTS, ON-SCREEN DATA & LEARNING PEARLS');
  if (script.researchStats.length > 0) {
    lines.push('### Key Verified Stats (Use for On-Screen Graphics & Proof Shots)');
    for (const stat of script.researchStats) {
      lines.push(`- ${stat.value} — ${stat.label}`);
      if (stat.citations && stat.citations.length > 0) {
        for (const citation of stat.citations) {
          const dateNote = citation.date ? ` (${citation.dateKind} ${citation.date})` : '';
          lines.push(`  Source: ${citation.title}${dateNote} — ${citation.url}`);
        }
      }
    }
    lines.push('');
  }

  if (script.researchBullets.length > 0) {
    lines.push('### Fact-Checked Brief');
    for (const bullet of script.researchBullets) {
      lines.push(`- ${bullet}`);
    }
    lines.push('');
  }

  if (script.learningPearls.length > 0) {
    lines.push('### Key Learning Pearls');
    for (const pearl of script.learningPearls) {
      lines.push(`- [${pearl.kind}] ${pearl.text}`);
    }
    lines.push('');
  }

  // 6. Custom Director Notes & Style References (if provided on Stage 2)
  const notes = draft?.notes?.trim() ?? '';
  const links = draft?.links ?? [];
  const files = draft?.files ?? [];

  if (notes || links.length > 0 || files.length > 0) {
    lines.push('## 6. CUSTOM STYLE DIRECTION & REFERENCES');
    if (notes) {
      lines.push('### Director Notes & Script Tuning');
      lines.push(notes);
      lines.push('');
    }
    if (links.length > 0) {
      lines.push('### Reference Videos / Posts');
      for (const link of links) {
        const platform = referencePlatformLabel(link.platform);
        const titlePart = link.title ? `${link.title}${link.author ? ` by ${link.author}` : ''} — ` : '';
        lines.push(`- [${platform}] ${titlePart}${link.url}`);
        if (link.note.trim()) {
          lines.push(`  Direction: ${link.note.trim()}`);
        }
      }
      lines.push('');
    }
    if (files.length > 0) {
      lines.push('### Attached Style Reference Assets (Upload manually in Runway / Higgsfield if desired)');
      for (const file of files) {
        const kind = classifyReferenceFile(file) ?? 'file';
        lines.push(`- ${file.name} (${referenceExtensionLabel(file)} · ${kind} · ${formatReferenceBytes(file.size)})`);
      }
      lines.push('');
    }
  }

  // 7. Winning Hook Formulas (from Stage 5 Telemetry, if present)
  if (learnedHooks.length > 0) {
    lines.push('## WINNING HOOK FORMULAS (PRIOR TELEMETRY CONTEXT)');
    for (const hook of learnedHooks) {
      lines.push(`- "${hook.formula}" (${hook.bestPillars} · ${hook.winMetric})`);
    }
    lines.push('');
  }

  // 8. Visual Style, Audio & Compliance Guardrails (Runway / Higgsfield Ready)
  lines.push('## VISUAL STYLE, AUDIO & COMPLIANCE GUARDRAILS');
  lines.push(`- Primary Visual Style: ${activeStyle.name} — ${activeStyle.prompt}`);
  lines.push(`- Visual Consistency & Legibility: Maintain the "${activeStyle.name}" aesthetic consistently across every beat and transition (incorporating any attached style references above), designed for instant 9:16 mobile legibility with strong figure-ground contrast.`);
  lines.push('- Framing & Safe Zone: Keep ALL critical subjects, numbers, charts, and graphics inside the central 70% safe zone (x 90–990 px, y 270–1250 px on a 1080×1920 frame) so platform UI buttons do not obscure them.');
  lines.push('- Burned-In Captions: Bold sans-serif captions placed in y 950–1250 px, maximum 2 lines (5–7 words per line), highlighting power numbers and keywords.');
  lines.push('- Opening & Retention Rules: Speech begins on frame 1 (<=0.33s, zero silent intro). State the promise and primary keyword within 3 seconds. Show concrete visual proof or a number before 5 seconds. Include non-face visual demos/diagrams before 30 seconds.');
  lines.push(`- Voice & Sound Design: Conversational, sharp peer narrator (~${script.targetWpm} WPM), jump-cut breaths/fillers (no silence >0.5s), original claim-free background bed ducked under narration, target loudness -14 LUFS, crisp synced SFX on visual transitions.`);
  lines.push('- Negative Prompts / Strictly Exclude: No watermarks, no third-party brand logos or trademarks (use generic UI labels), no end cards, no outros, no "hey guys" / "welcome back" / "like and subscribe" filler, no licensed/copyrighted music.');

  if (banList.length > 0) {
    lines.push(`- Banned Terms List: ${banList.join(', ')}`);
  }
  if (bannedHits.length > 0) {
    lines.push(`- WARNING (Edit Before Generating): Current script contains ban-list term(s): ${bannedHits.join(', ')}`);
  }

  return lines.join('\n');
}
