import { advertisingBrief, adScriptDirection, commercialContext, commercialGuardrails, preserveDisclosure, type CreativeTopic } from '../src/campaign/direction';
import {artDirection,impactFor} from '../src/utils/artDirection';
import { CHARACTERS_MAX } from '../src/types/visualStyle';
import { measuredRow } from '../src/utils/telemetryRows';
import { getLogger } from './logger';
import { getCorrelationId, newCorrelationId } from './requestContext';
import { getCredential, getProductionSettings, resolveGeminiModel } from './adminSettings';
import { synthesizeLocalSpeech } from './headlessAudio';
import { geminiRequestOptions, geminiRetryAttempts } from './geminiPolicy';
import { trackProviderCall } from './providerLog';
import { attachGroundedCitations, parseCriticClaimFlags, parsePackageClaimFlags } from './claimSources';
import { resolveGroundingRedirect } from './linkCheck';
import { createTextInteraction, elevenLabsTimedVoiceover, geminiClient, geminiError, isProviderError, paidGeminiError, pcmToWav, providerError, type ProviderFailureCategory } from './providerClient';
import { cleanGraphicLabels, describeVisualTemplatesForPrompt, GRAPHIC_LABEL_MAX_LENGTH, GRAPHIC_LABEL_SLOTS } from '../src/data/visualTemplates';
import type { CaptionWord } from '../src/types/media';
import type {
  ClaimFlag,
  CriticFlag,
  FeedbackLoopAction,
  PlatformTelemetryRow,
  PublishingPackage,
  Stage2ScriptOutput,
  Stage3StoryboardOutput,
  StoryboardScene,
  TopicItem,
  VideoFormat,
} from '../src/types/pipeline';

// Resolved per call (Admin → environment → default) so an operator can switch models when one is
// overloaded or outside the account's tier, without a restart or code edit.
export const geminiTextModel = () => resolveGeminiModel('text').effective;
export const geminiTtsModel = () => resolveGeminiModel('tts').effective;

export function hasConfiguredGeminiKey(): boolean {
  try {
    return Boolean(getCredential('gemini'));
  } catch {
    return false;
  }
}

function parseJsonSafe<T>(raw: string | undefined, fallbackLabel: string): T {
  const cleaned = (raw ?? '').trim().replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
  try {
    if (!cleaned) throw new Error('empty response');
    return JSON.parse(cleaned) as T;
  } catch {
    // The parser message can quote model output, so the caller gets a fixed, categorized message.
    throw providerError(502, `The model returned an incomplete response for ${fallbackLabel}. Try again.`, {
      category: 'failed',
      retryable: true,
    });
  }
}

export interface ApiErrorBody {
  error: string;
  /** Present for provider failures, so callers can tell a retryable outage from a settings problem. */
  category?: ProviderFailureCategory;
  retryable?: boolean;
  /** Stable machine-readable code (uppercase token) from structured storage errors. */
  code?: string;
  details?: unknown;
  /** Server-generated ID matching the X-Correlation-Id header; quote it to find the full error in the logs. */
  correlationId: string;
}

/** True for errors raised by the Gemini SDK, which carry provider status codes and raw provider messages. */
function isGeminiSdkError(err: unknown) {
  const candidate = err as { rawResponse?: unknown; httpMeta?: unknown; body?: unknown; statusCode?: unknown };
  return Boolean(candidate && typeof candidate === 'object' && typeof candidate.statusCode === 'number'
    && (candidate.rawResponse !== undefined || candidate.httpMeta !== undefined || typeof candidate.body === 'string'));
}

export function formatApiError(err: unknown): { status: number } & ApiErrorBody {
  const correlationId = getCorrelationId() ?? newCorrelationId();
  const log = getLogger();
  const safe = isProviderError(err) ? err : isGeminiSdkError(err) ? geminiError(err) : null;
  if (safe) {
    // Raw provider text stays server-side; never log the whole SDK error (httpMeta can carry request headers).
    const providerMessage = isProviderError(err) ? err.message : String((err as Error).message ?? '').slice(0, 2000);
    log.warn({ correlationId, status: safe.statusCode, category: safe.category, retryable: safe.retryable, providerMessage }, 'provider error returned to caller');
    return {
      status: safe.statusCode,
      error: safe.message,
      ...(safe.category ? { category: safe.category, retryable: safe.retryable } : {}),
      correlationId,
    };
  }
  const customStatus = (err as { statusCode?: number })?.statusCode;
  // Storage and render errors set statusCode with messages written for the editor.
  if (customStatus && err instanceof Error) {
    if (customStatus >= 500) log.error({ correlationId, status: customStatus, err }, 'request failed');
    else log.warn({ correlationId, status: customStatus, err }, 'request failed');
    const extras = err as { code?: unknown; details?: unknown; retryable?: unknown };
    return {
      status: customStatus,
      error: err.message,
      ...(typeof extras.code === 'string' && /^[A-Z][A-Z_]{2,40}$/.test(extras.code) ? { code: extras.code } : {}),
      ...(typeof extras.details === 'object' && extras.details !== null && !Array.isArray(extras.details) ? { details: extras.details } : {}),
      ...(typeof extras.retryable === 'boolean' ? { retryable: extras.retryable } : {}),
      correlationId,
    };
  }
  // Anything else (fs, network, FFmpeg, parser errors) can carry paths or model text: log it here, return a fixed message.
  log.error({ correlationId, err }, 'Unhandled studio error');
  return {
    status: 500,
    error: `The server could not complete this request. Details are in the server log. Reference ${correlationId}.`,
    correlationId,
  };
}

/** Stage 2 Google Search grounding (Gemini route only). On by default; STAGE2_GROUNDING_ENABLED=false turns it off. */
export function groundingEnabled(): boolean {
  return process.env.STAGE2_GROUNDING_ENABLED !== 'false';
}

const CRITIC_CLAIM_FLAG_SCHEMA = {
  type: 'array',
  items: {
    type: 'object',
    properties: {
      sceneNumber: { type: 'integer' },
      field: { type: 'string' },
      quote: { type: 'string' },
      issue: { type: 'string' },
      suggestion: { type: 'string' },
    },
    required: ['sceneNumber', 'field', 'quote', 'issue', 'suggestion'],
  },
};

const PACKAGE_CLAIM_FLAG_SCHEMA = {
  type: 'array',
  items: {
    type: 'object',
    properties: {
      field: { type: 'string' },
      quote: { type: 'string' },
      issue: { type: 'string' },
      suggestion: { type: 'string' },
    },
    required: ['field', 'quote', 'issue'],
  },
};

export const CLAIM_FLAG_SCHEMAS = { critic: CRITIC_CLAIM_FLAG_SCHEMA, package: PACKAGE_CLAIM_FLAG_SCHEMA };

export async function runStage2ScriptGeneration(params: {
  references?: import('../src/utils/scriptReferences').ScriptReferences;
  topic: Pick<TopicItem, 'topicCode' | 'title' | 'learningPearl'>;
  pillarName: string;
  format?: VideoFormat;
  learnedHooks?: { formula: string }[];
  banList?: string[];
}): Promise<Stage2ScriptOutput> {
  const format = params.format ?? 'crosspost-65s';
  const learnedHooks = params.learnedHooks ?? [];
  const banList = params.banList ?? [];
  const isLongMaster = format === 'crosspost-65s';

  const advertising = advertisingBrief(params.topic);
  const systemInstruction = advertising ? adScriptDirection(isLongMaster,banList) : `You are Stage 2 (AI Script Writer) for Verio, producing educational vertical motion-graphics animations for the audience of the selected topic.

Follow the Short-Form Retention Playbook strictly:
1. Generate the PAYOFF first, then write hooks promising exactly that payoff and nothing bigger.
2. First spoken word MUST occur in frame 1 (0.0s). NEVER use silent intros, "hey guys", "welcome back", or "follow for more".
3. Put the exact topic keyword in the first sentence.
4. Show a concrete proof number, stat, or result BEFORE 5.0 seconds (TikTok CRP qualified-view gate).
5. Generate 3 single-variable hook variants:
   - Variant A: spoken claim + result on screen
   - Variant B: spoken question + face
   - Variant C: result visual first + voice
6. Include one specific spoken "send trigger" ("send this to the friend who…") right after the main payoff.
7. NEVER include real company brand names that cause trademark issues (keep globally evergreen) and NEVER use any term in the Negative Prompt Ban List: ${banList.join(', ')}.
${
  isLongMaster
    ? `8. Format is CROSS-POST MASTER (62–68 seconds total, ~160–185 words at 165 WPM). Follow the 7-window timeline:
   - 0–1s: Frame-1 hook + headline <= 6 words
   - 1–3s: Specific checkable promise + topic keyword aloud
   - 3–5s: First proof / concrete number before 5.0s
   - 5–15s: First full value point + open 1 curiosity loop
   - 15–45s: 3–4 numbered beats (each ~7–8s), closing secondary loop
   - 45–60s: Biggest payoff promised at 0–3s + spoken send trigger
   - 60–65s: Real bonus beat (not padding), then a clear ending: a complete final sentence that closes the video. Never write a loop: the last words and last shot must not lead back into the opening.`
    : `8. Format is RAPID 30-SECOND FOUR-BEAT ANIMATION (29–30 seconds total, 72–85 words at 165 WPM). Follow 5 tight beats:
   - 0–3s: Hook (pattern interrupt + topic keyword)
   - 3–11s: The mechanism (concrete proof numbers before 5s)
   - 11–20s: The psychology / visual metaphor
   - 20–26s: Actionable learning pearl / catch
   - 26–30s: A clear ending: close on the takeaway and the send trigger. Never write a loop: the last words and last shot must not lead back into the opening.`
}
Use Google Search to verify every statistic. Never write URLs in the output; sources are attached automatically.
${learnedHooks.length ? `Winning hook formulas from prior telemetry (adapt where relevant): ${learnedHooks.map((h) => h.formula).join(' | ')}` : ''}`;

  const interaction = await createTextInteraction('script', {
    media: params.references?.media,
    videoUris: params.references?.videoUris,
    model: geminiTextModel(),
    system_instruction: systemInstruction,
    input: `Topic #${params.topic.topicCode}: "${params.topic.title}"
Pillar: ${params.pillarName}
${advertising ? 'Advertising brief' : 'Core Learning Pearl'}: ${params.topic.learningPearl}
Target Format: ${advertising ? (isLongMaster ? '65s vertical commercial' : '30s vertical commercial') : isLongMaster ? '62-68s Cross-Post Master (TikTok CRP + Shorts + Reels + FB)' : '30s Rapid Four-Beat Animation'}

${params.references ? 'Style references: use these examples for pacing, voice and visual direction. Verify factual claims independently.\n' + params.references.notes : ''}

Produce the complete Stage 2 JSON output with ${advertising ? 'supported facts, verification reminders, 2 audience benefits' : '4 fact-checked research stats, 4 research bullets, 2 key learning pearls'}, 3 hook variants (a, b, c), payoff statement, send trigger line, and timed voiceover beats.`,
    store: false,
    generation_config: { thinking_level: 'low' },
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          topicKeyword: { type: 'string' },
          payoffStatement: { type: 'string' },
          sendTriggerLine: { type: 'string' },
          researchStats: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                value: { type: 'string' },
                label: { type: 'string' },
              },
              required: ['value', 'label'],
            },
          },
          researchBullets: { type: 'array', items: { type: 'string' } },
          learningPearls: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                kind: { type: 'string' },
                text: { type: 'string' },
              },
              required: ['kind', 'text'],
            },
          },
          hookVariants: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                label: { type: 'string' },
                mechanic: { type: 'string' },
                line: { type: 'string' },
                visualCue: { type: 'string' },
              },
              required: ['id', 'label', 'mechanic', 'line', 'visualCue'],
            },
          },
          beats: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                startSec: { type: 'number' },
                endSec: { type: 'number' },
                beatLabel: { type: 'string' },
                voiceover: { type: 'string' },
                onScreenHeadline: { type: 'string' },
                isProofShot: { type: 'boolean' },
                opensLoop: { type: 'boolean' },
                closesLoop: { type: 'boolean' },
              },
              required: ['id', 'startSec', 'endSec', 'beatLabel', 'voiceover'],
            },
          },
        },
        required: [
          'topicKeyword',
          'payoffStatement',
          'sendTriggerLine',
          'researchStats',
          'researchBullets',
          'learningPearls',
          'hookVariants',
          'beats',
        ],
      },
    },
  }, { grounding: groundingEnabled() });

  const parsed = parseJsonSafe<Omit<Stage2ScriptOutput, 'format' | 'selectedHookId' | 'targetWpm' | 'generatedAt'>>(
    interaction.output_text,
    'Stage 2 Script',
  );
  const grounded = await attachGroundedCitations(parsed, interaction.grounding, {
    resolveRedirect: resolveGroundingRedirect,
    today: new Date().toISOString().slice(0, 10),
    provider: getProductionSettings().routing.script,
  });
  return {
    ...grounded,
    format,
    selectedHookId: 'a',
    targetWpm: 165,
    generatedAt: new Date().toISOString(),
  };
}

const GRAPHIC_LABELS_SCHEMA = {
  type: 'object',
  properties: Object.fromEntries(GRAPHIC_LABEL_SLOTS.map((slot) => [slot, { type: 'string' }])),
};

/**
 * Keeps the valid graphic labels from model output, dropping only invalid slots. When the critic returns a scene
 * without labels, the scene keeps the labels it was audited with rather than losing its template.
 */
export function sanitizeScenes(scenes: StoryboardScene[], previous: StoryboardScene[] = []): StoryboardScene[] {
  return scenes.map((scene) => {
    const source = scene.graphicLabels ?? previous.find((p) => p.sceneNumber === scene.sceneNumber)?.graphicLabels;
    const labels = cleanGraphicLabels(source);
    const { graphicLabels: _discarded, ...rest } = scene;
    return Object.keys(labels).length ? { ...rest, graphicLabels: labels } : rest;
  });
}

export async function runStage3StoryboardGeneration(params: {
  panelCount?: number;
  style?: import('../src/types/visualStyle').VisualStyleSnapshot;
  topic: CreativeTopic;
  script: Stage2ScriptOutput;
  learnedTemplates?: { name: string; description: string }[];
}): Promise<Stage3StoryboardOutput> {
  const learnedTemplates = params.learnedTemplates ?? [];
  const isLongMaster = params.script.format === 'crosspost-65s';
  const count = params.panelCount ?? (isLongMaster ? 8 : 6);
  const brief = commercialContext(params.topic);
  const targetShotCount = `Exactly ${count} illustrated panels covering 0 to ${isLongMaster ? 65 : 30} seconds. Preserve every word of narration in order. Show the first evidence before 5 seconds.`;

  const interaction = await createTextInteraction('storyboard', {
    model: geminiTextModel(),
    system_instruction: `You are Stage 3 (AI Animator) for Verio.
Selected art and motion direction:
${artDirection(params.style)}
- Each visualAction describes one filmable continuous action with an opening pose, physical movement and a clear end pose leading into the next panel. Keep text and sound effects out of the illustration. Template IDs are metadata for the renderer.
- Safe Zone: All key text & icons locked strictly inside x 90–990 px, y 270–1250 px (captions at y 950–1250 px, <= 2 lines, <= 6 words per line).
- Visual Template options (pick the best semantic fit for each scene; use exactly one of these IDs):
${describeVisualTemplatesForPrompt()}
- graphicLabels: fill every required slot of the chosen template with this topic's own figures and terms (each <= ${GRAPHIC_LABEL_MAX_LENGTH} characters, uppercase preferred). Never reuse figures from other topics. If no template's slots fit the scene, use "metric-callout".
- Ensure at least one non-face diagram/demo shot before 30s (hasFace: false).
- characters: describe everyone who appears in more than one scene (2 people at most; new, original people invented for this video) with fixed age, build, hair, clothing and colours, so they look the same in every shot. In visualAction refer to them by the same name. Use an empty string when nobody recurs.
- ${brief ? commercialGuardrails + ' Match the product in every scene. End with the supplied action. Use the advertiser’s visual reference for the product and leave logo placement to the original brand artwork.' : 'Never use real trademarked brand logos (use generic UI like "PLAY" or "SETTINGS").'}
${learnedTemplates.length ? `High-performing visual templates from prior telemetry: ${learnedTemplates.map((t) => `${t.name}: ${t.description}`).join(' | ')}` : ''}`,
    input: `Compile one continuous pictorial storyboard with consistent art direction and recurring characters for Topic #${params.topic.topicCode}: "${params.topic.title}".
Target shot count: ${targetShotCount}.${brief}
Script beats:
${JSON.stringify(params.script.beats, null, 2)}

Return a JSON object with a "characters" string and a "scenes" array. Keep kineticText ultra-concise (<= 8 words, high punch) and highlightWords to 1–3 uppercase power words from the voiceover.`,
    store: false,
    generation_config: { thinking_level: 'low' },
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          characters: { type: 'string' },
          scenes: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                sceneNumber: { type: 'integer' },
                startSec: { type: 'number' },
                endSec: { type: 'number' },
                voiceover: { type: 'string' },
                visualAction: { type: 'string' },
                kineticText: { type: 'string' },
                audioSfx: { type: 'string' },
                visualTemplate: { type: 'string' },
                hasFace: { type: 'boolean' },
                highlightWords: { type: 'array', items: { type: 'string' } },
                graphicLabels: GRAPHIC_LABELS_SCHEMA,
                assetPrompt: { type: 'string' },
              },
              required: [
                'sceneNumber',
                'startSec',
                'endSec',
                'voiceover',
                'visualAction',
                'kineticText',
                'audioSfx',
                'visualTemplate',
                'hasFace',
                'highlightWords',
                'assetPrompt',
              ],
            },
          },
        },
        required: ['characters', 'scenes'],
      },
    },
  });

  const parsed = parseJsonSafe<{ scenes: StoryboardScene[]; characters?: unknown }>(
    interaction.output_text,
    'Stage 3 Storyboard',
  );
  if (!Array.isArray(parsed.scenes) || parsed.scenes.length !== count || count < 6 || count > 8) {
    throw Object.assign(new Error('Expected six to eight storyboard panels. Generate the board again.'), {statusCode:422,safeMessage:true});
  }
  return {
    generatedAt: new Date().toISOString(),
    verificationStatus: 'draft',
    scenes: sanitizeScenes(parsed.scenes).map((scene,i)=>({
      ...scene,comicEffect:impactFor(params.style,i),sceneNumber:i+1,pictorial:true,panel:undefined,locked:false,camera:i%2?'pull':'push',
    })),
    criticFlags: [],
    ...(typeof parsed.characters === 'string' && parsed.characters.trim() ? { characters: parsed.characters.trim().slice(0, CHARACTERS_MAX) } : {}),
  };
}

export async function runStage3CriticAudit(params: {
  topic: CreativeTopic;
  scenes: StoryboardScene[];
  format: VideoFormat;
  banList?: string[];
  characters?: string;
}): Promise<{ criticFlags: CriticFlag[]; refinedScenes: StoryboardScene[]; claimFlags: ClaimFlag[] }> {
  const banList = params.banList ?? [];
  const brief = commercialContext(params.topic);

  const interaction = await createTextInteraction('storyboard', {
    model: geminiTextModel(),
    system_instruction: `You are the Verification & Refinement Gate Critic Agent for Verio.
Audit a 9:16 vertical storyboard for:
1. Pacing & Clutter: side-by-side layouts that shrink mobile labels (prefer top-and-bottom stacked comparisons), overcrowded kinetic text (> 10 words).
2. ${brief ? commercialGuardrails + ' Flag any omission or change to required wording, product identity or action.' : 'Global Neutrality: any specific trademarked consumer brand names that should be replaced with generic evergreen UI labels.'}
3. Safe Zone: ensure captions and icons stay within x90–990, y270–1250.
4. Negative Prompt compliance: zero banned ${brief ? 'terms' : 'intros/outros/trademarks'} (${banList.join(', ')}).
5. Retention Rules: proof before 5s, a clear ending (the last scene must not loop or wrap back to the opening; rewrite it if it does), ${params.format === 'crosspost-65s' ? '62–68s total duration' : '29–30s total duration'}.
6. On-screen figures: each scene's graphicLabels must state this topic's own figures, agree with its voiceover, and fill the chosen template's required slots. Keep correct labels unchanged in refinedScenes; fix wrong ones. Templates:
${describeVisualTemplatesForPrompt()}
7. Claim integrity: quote verbatim any absolute or over-precise wording (always, never, guaranteed, exactly/precisely on an estimate, false precision) in narration, on-screen text or labels. Do not rewrite it in refinedScenes; report it. Report it in claimFlags with the scene number, the field (voiceover, kineticText or labels) and the exact quote.

8. visualAction describes only what happens in the shot, never the art style. ${params.characters ? `Recurring characters keep these names and looks: ${params.characters}` : ''}

Return 1–3 crisp, actionable critic flags (even minor polish refinements if already clean) AND return the refined "scenes" array with those fixes applied cleanly.`,
    input: `Audit Topic #${params.topic.topicCode ?? '000'}: "${params.topic.title ?? ''}" (${params.format}).${brief}
Current scenes:
${JSON.stringify(params.scenes, null, 2)}`,
    store: false,
    generation_config: { thinking_level: 'low' },
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          criticFlags: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                category: { type: 'string' },
                sceneNumber: { type: 'integer' },
                issue: { type: 'string' },
                refinement: { type: 'string' },
                resolved: { type: 'boolean' },
              },
              required: ['id', 'category', 'sceneNumber', 'issue', 'refinement', 'resolved'],
            },
          },
          claimFlags: CRITIC_CLAIM_FLAG_SCHEMA,
          refinedScenes: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                sceneNumber: { type: 'integer' },
                startSec: { type: 'number' },
                endSec: { type: 'number' },
                voiceover: { type: 'string' },
                visualAction: { type: 'string' },
                kineticText: { type: 'string' },
                audioSfx: { type: 'string' },
                visualTemplate: { type: 'string' },
                hasFace: { type: 'boolean' },
                highlightWords: { type: 'array', items: { type: 'string' } },
                graphicLabels: GRAPHIC_LABELS_SCHEMA,
                assetPrompt: { type: 'string' },
                revisionNote: { type: 'string' },
              },
              required: [
                'sceneNumber',
                'startSec',
                'endSec',
                'voiceover',
                'visualAction',
                'kineticText',
                'audioSfx',
                'visualTemplate',
                'hasFace',
                'highlightWords',
                'assetPrompt',
              ],
            },
          },
        },
        required: ['criticFlags', 'refinedScenes', 'claimFlags'],
      },
    },
  });

  const audit = parseJsonSafe<{ criticFlags: CriticFlag[]; refinedScenes: StoryboardScene[]; claimFlags?: unknown }>(
    interaction.output_text,
    'Stage 3 Critic Gate',
  );
  const refinedScenes = params.scenes.map(original => {
    const proposed = audit.refinedScenes.find(s => s.sceneNumber === original.sceneNumber);
    if (original.locked || !proposed) return original;
    return {...sanitizeScenes([proposed], params.scenes)[0]!, pictorial:original.pictorial, panel:original.panel, camera:original.camera, locked:original.locked, motionVersion:original.motionVersion, motionDirection:original.motionDirection, comicEffect:original.comicEffect};
  });
  return {
    criticFlags: audit.criticFlags,
    refinedScenes,
    claimFlags: parseCriticClaimFlags(audit.claimFlags, refinedScenes),
  };
}

export async function runStage4TtsSynthesis(params: {
  text: string;
  voice?: string;
  style?: string;
  signal?: AbortSignal;
  purpose?: 'request' | 'job';
  /**
   * The provider fixed when a job was submitted. Jobs pass it so a routing change in Admin while the job waited can
   * never turn free work into a paid call (or the reverse) behind the job's recorded `paid` flag (WR-02).
   */
  provider?: 'studio' | 'gemini' | 'elevenlabs';
}): Promise<{ audioBase64: string; mimeType: string; generatedAt: string; provider: 'studio' | 'gemini' | 'elevenlabs'; words?: CaptionWord[] | null }> {
  const text = params.text.trim();
  if (!text || text.length > 5000) throw providerError(400, 'Narration must contain between 1 and 5,000 characters.');
  const { routing, elevenLabsVoiceId } = getProductionSettings();
  const provider = params.provider ?? routing.voiceover;
  if (provider !== 'gemini') {
    params.signal?.throwIfAborted();
    const { wav, words } = provider === 'elevenlabs'
      ? await elevenLabsTimedVoiceover(text, elevenLabsVoiceId, { signal: params.signal })
      : { wav: await synthesizeLocalSpeech(text, { signal: params.signal }), words: undefined };
    params.signal?.throwIfAborted();
    return { audioBase64: wav.toString('base64'), mimeType: 'audio/wav', generatedAt: new Date().toISOString(), provider, ...(words !== undefined ? { words } : {}) };
  }
  const voice = params.voice || 'Kore';

  const ttsModel = geminiTtsModel();
  const baseOptions = geminiRequestOptions(params.purpose === 'job' ? 'job' : 'generate');
  // @google/genai drops timeout_ms whenever a signal is passed, so a job's signal must carry the deadline itself;
  // without it a hung TTS request holds the job until the connection dies.
  const deadline = params.signal ? AbortSignal.timeout(baseOptions.timeout_ms ?? 90_000) : undefined;
  const requestOptions = params.signal && deadline
    ? { ...baseOptions, signal: AbortSignal.any([params.signal, deadline]) }
    : baseOptions;
  params.signal?.throwIfAborted();
  const interaction = await trackProviderCall(
    { provider: 'gemini', operation: 'interactions.create:tts', model: ttsModel, maxAttempts: geminiRetryAttempts() },
    () => geminiClient().interactions.create({
    model: ttsModel,
    input: [
      {
        type: 'text',
        text: params.text.trim(),
        annotations: [
          {
            type: 'speech_metadata',
            style:
              params.style ||
              'Conversational, clear, energetic narrator explaining the topic at ~165 WPM',
          },
        ],
      },
    ],
    response_format: { type: 'audio' },
    generation_config: {
      speech_config: [
        {
          language: 'en-US',
          voice,
        },
      ],
    },
    store: false,
  }, requestOptions).catch((error: unknown) => {
    // Mapped inside the tracked call so the provider-call log records the same category the job sees.
    throw paidGeminiError(error, ttsModel, params.signal, deadline?.aborted === true);
  }),
  );
  params.signal?.throwIfAborted();

  const audio = interaction.output_audio;
  if (!audio?.data) {
    throw providerError(502, `Google Gemini (${ttsModel}) returned no audio. Choose a TTS model in Admin and try again.`);
  }

  return { provider, ...normalizeTtsAudio(audio.data, audio.mime_type), generatedAt: new Date().toISOString() };
}

const DEFAULT_PCM_RATE = 24_000;

function isRiffWave(buf: Buffer): boolean {
  return buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WAVE';
}

/**
 * Gemini TTS answers with headerless 16-bit PCM (`audio/L16;codec=pcm;rate=24000`), which FFmpeg cannot probe. Wrap it
 * in a WAV header with the stated rate and channel count so the saved `.wav` is one (P2 WR-07). A RIFF/WAVE payload is
 * kept as is. Any other stated type (MP3, Opus...) keeps its own MIME type, so callers refuse it instead of
 * activating an unusable file.
 * Gemini's PCM is little-endian in practice (Google's own samples write it straight into a WAV), not the network byte
 * order RFC 2586 gives `audio/L16`.
 */
export function normalizeTtsAudio(base64: string, mimeType: string | undefined): { audioBase64: string; mimeType: string } {
  const raw = Buffer.from(base64, 'base64');
  if (isRiffWave(raw)) return { audioBase64: base64, mimeType: 'audio/wav' };
  const mime = (mimeType ?? '').toLowerCase();
  // No MIME type at all: Gemini TTS documents 24 kHz mono 16-bit PCM as its only output, so treat it as that.
  if (mime === '' || /audio\/(l16|pcm)\b|codec=pcm/.test(mime)) {
    const rate = Number(/rate=(\d{4,6})/.exec(mime)?.[1] ?? DEFAULT_PCM_RATE);
    const channels = Number(/channels=([12])/.exec(mime)?.[1] ?? 1);
    const pcm = raw.length % (2 * channels) === 0 ? raw : raw.subarray(0, raw.length - (raw.length % (2 * channels)));
    return { audioBase64: pcmToWav(pcm, rate, channels).toString('base64'), mimeType: 'audio/wav' };
  }
  return { audioBase64: base64, mimeType: mime || 'application/octet-stream' };
}

export async function runStage5PackageGeneration(params: {
  topic: CreativeTopic;
  pillarName: string;
  script: Pick<Stage2ScriptOutput, 'topicKeyword' | 'payoffStatement' | 'sendTriggerLine'>;
}): Promise<{ generatedAt: string; package: PublishingPackage; claimFlags: ClaimFlag[] }> {
  const brief = advertisingBrief(params.topic);
  const interaction = await createTextInteraction('publishing', {
    model: geminiTextModel(),
    system_instruction: `You are Stage 5 (AI Publisher) for Verio.
Tailor metadata cleanly for all 4 short-form monetization platforms:
- TikTok: Put the topic keyword in the caption + 4–5 crisp niche hashtags. Write a curiosity-driven pinned comment (comment ask goes in pinned comment, NOT the 45–60s video slot).
- YouTube Shorts: SEO-optimized searchable title, concise description reinforcing the keyword & payoff, and related video/playlist link idea.
- Instagram Reels: High-forwardability caption triggering sends per reach, plus a 1:1 profile-grid cover frame spec.
- Facebook Reels: Direct punchy cross-post caption suitable for Meta Creator Fast Track.
Do not use absolute or over-precise wording (always, never, guaranteed, exactly on an estimate). If you must, report each instance in claimFlags with the exact quote and field (tiktok.caption, tiktok.pinnedComment, youtubeShorts.title, youtubeShorts.description, youtubeShorts.relatedVideoLink, instagramReels.caption or facebookReels.caption).
${brief ? commercialGuardrails + ' Follow the brand tone and action. Use the exact required wording in all captions and the YouTube description. Include only complete supplied links. Leave the related video link empty when none was supplied.' : 'Keep tone authentic, educational, zero hard-sell hype.'}`,
    input: `Topic #${params.topic.topicCode}: "${params.topic.title}" (${params.pillarName})
Keyword: ${params.script.topicKeyword}
Payoff: ${params.script.payoffStatement}
Send Trigger: ${params.script.sendTriggerLine}${commercialContext(params.topic)}`,
    store: false,
    generation_config: { thinking_level: 'low' },
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          tiktok: {
            type: 'object',
            properties: {
              caption: { type: 'string' },
              pinnedComment: { type: 'string' },
            },
            required: ['caption', 'pinnedComment'],
          },
          youtubeShorts: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              description: { type: 'string' },
              relatedVideoLink: { type: 'string' },
            },
            required: ['title', 'description', 'relatedVideoLink'],
          },
          instagramReels: {
            type: 'object',
            properties: {
              caption: { type: 'string' },
              coverFrameSpec: { type: 'string' },
            },
            required: ['caption', 'coverFrameSpec'],
          },
          facebookReels: {
            type: 'object',
            properties: {
              caption: { type: 'string' },
              fastTrackSlotDay: { type: 'integer' },
            },
            required: ['caption', 'fastTrackSlotDay'],
          },
          claimFlags: PACKAGE_CLAIM_FLAG_SCHEMA,
        },
        required: ['tiktok', 'youtubeShorts', 'instagramReels', 'facebookReels'],
      },
    },
  });

  const { claimFlags: rawClaimFlags, ...pkg } = parseJsonSafe<PublishingPackage & { claimFlags?: unknown }>(
    interaction.output_text,
    'Stage 5 Publishing Package',
  );
  return {
    generatedAt: new Date().toISOString(),
    package: preserveDisclosure(pkg,brief),
    claimFlags: parsePackageClaimFlags(rawClaimFlags, pkg),
  };
}

export async function runStage5FeedbackGeneration(params: {
  topic: CreativeTopic;
  telemetry: PlatformTelemetryRow[];
  candidateTopics?: { id: number; title: string; learningPearl: string }[];
}): Promise<{ feedbackActions: FeedbackLoopAction[] }> {
  const candidates = params.candidateTopics ?? [];

  const interaction = await createTextInteraction('publishing', {
    model: geminiTextModel(),
    system_instruction: `You are Stage 5 (AI Monitor / Feedback Loop Agent).
Analyze 48-hour cross-platform telemetry (TikTok 5s pass rate, YT Shorts 3s hold & avg % viewed, IG Reels sends/reach & saves/1K, comment demand) and emit exactly 3 concrete optimization actions:
1. Routed to "Stage 1": pick 2 existing topic IDs from the provided candidate list to bump to the top of the production queue based on viewer demand.
2. Routed to "Stage 3": log 1 winning visual mechanic template to the Animator library.
3. Routed to "Stage 2": log 1 winning hook formula to the Script Writer library.
A null metric means the platform does not report it or has not yet: never treat it as 0 or as poor performance. Retention above 100 means replays.`,
    input: `Published Topic #${params.topic.topicCode}: "${params.topic.title}"
48h Telemetry:
${JSON.stringify(params.telemetry.map(measuredRow), null, 2)}

Candidate Queued Topics (pick 2 IDs from here for Stage 1 bump):
${JSON.stringify(candidates.slice(0, 30), null, 2)}`,
    store: false,
    generation_config: { thinking_level: 'low' },
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          feedbackActions: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                title: { type: 'string' },
                signalAndResponse: { type: 'string' },
                routedTo: { type: 'string' },
                bumpTopicIds: { type: 'array', items: { type: 'integer' } },
                newVisualTemplate: {
                  type: 'object',
                  properties: {
                    id: { type: 'string' },
                    name: { type: 'string' },
                    description: { type: 'string' },
                  },
                  required: ['id', 'name', 'description'],
                },
                newHookFormula: {
                  type: 'object',
                  properties: {
                    id: { type: 'string' },
                    formula: { type: 'string' },
                    bestPillars: { type: 'string' },
                  },
                  required: ['id', 'formula', 'bestPillars'],
                },
              },
              required: ['id', 'title', 'signalAndResponse', 'routedTo'],
            },
          },
        },
        required: ['feedbackActions'],
      },
    },
  });

  const parsed = parseJsonSafe<{ feedbackActions: FeedbackLoopAction[] }>(
    interaction.output_text,
    'Stage 5 Feedback Loop',
  );
  return {
    feedbackActions: parsed.feedbackActions.map((a) => ({ ...a, applied: false })),
  };
}
