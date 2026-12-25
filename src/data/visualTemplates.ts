import type { GraphicLabelSlot, SceneGraphicLabels, SceneVisualTemplate, StoryboardScene } from '../types/pipeline';

export const GRAPHIC_LABEL_SLOTS: readonly GraphicLabelSlot[] = [
  'label', 'value', 'note', 'compareLabel', 'compareValue', 'compareNote', 'unit', 'footer',
];
/** On-screen labels are short by design; the renderer also shrinks text to fit its box. */
export const GRAPHIC_LABEL_MAX_LENGTH = 32;

interface VisualTemplateSpec {
  summary: string;
  /** Slots that must be filled for the template to render; otherwise the scene falls back to metric-callout. */
  required: readonly GraphicLabelSlot[];
  slots: Partial<Record<GraphicLabelSlot, string>>;
}

export const VISUAL_TEMPLATES: Record<SceneVisualTemplate, VisualTemplateSpec> = {
  'reveal-card': {
    summary: 'A card that reveals a headline above a spinning dial.',
    required: ['label', 'value'],
    slots: { label: 'small card header', value: 'headline or number', footer: 'short explanation (optional)' },
  },
  'stacked-comparison': {
    summary: 'Two stacked bars with contrasting segments for two observations.',
    required: ['label', 'value', 'note', 'compareLabel', 'compareValue', 'compareNote'],
    slots: {
      label: 'top option name', value: 'top amount', note: 'top annotation',
      compareLabel: 'bottom option name', compareValue: 'bottom amount', compareNote: 'bottom (larger) annotation',
    },
  },
  'four-parts': {
    summary: 'A single block splits into four equal pieces, then reforms as a square.',
    required: ['value', 'unit'],
    slots: { value: 'whole amount', unit: 'one of the four equal parts', footer: 'resulting effect (optional)' },
  },
  'calendar-highlight': {
    summary: 'Four calendar tiles; the fourth flips to reveal a highlighted detail.',
    required: ['unit', 'note'],
    slots: { unit: 'repeated label', note: 'highlight shown on the flipped tile (two short words)' },
  },
  'replay-loop': {
    summary: 'A pulsing button with a hovering cursor that loops back to the opening.',
    required: ['value'],
    slots: { value: 'button text', label: 'card header (optional)', note: 'amount at top right (optional)', footer: 'loop hint (optional)' },
  },
  'growth-curve': {
    summary: 'An exponential mint curve pulling away from a flat coral baseline.',
    required: [],
    slots: { label: 'chart title (optional, default GROWTH OVER TIME)' },
  },
  'split-comparison': {
    summary: 'Two stacked panels contrasting two ideas; panel text comes from kineticText split on "/".',
    required: [],
    slots: { label: 'top panel header (optional)', compareLabel: 'bottom panel header (optional)' },
  },
  'metric-callout': {
    summary: 'A single framed callout of the scene kinetic text.',
    required: [],
    slots: {},
  },
};

/**
 * Names used before the templates became subject-neutral. Saved storyboards keep them: the name is part of the
 * revision fingerprint, so rewriting stored scenes would void their approvals. They are translated on read instead.
 */
const RETIRED_TEMPLATE_IDS: Readonly<Record<string, SceneVisualTemplate>> = {
  'checkout-vault': 'reveal-card',
  'stacked-fee-comparison': 'stacked-comparison',
  'price-tag-slice': 'four-parts',
  'calendar-late-fee': 'calendar-highlight',
  'checkout-loop': 'replay-loop',
  'compound-curve': 'growth-curve',
};

/**
 * The current name of a template, or undefined when it is unknown.
 * Own-property lookups: visualTemplate comes from model output, so "constructor" must not resolve.
 */
export function currentTemplateId(id: string): SceneVisualTemplate | undefined {
  if (Object.hasOwn(VISUAL_TEMPLATES, id)) return id as SceneVisualTemplate;
  return Object.hasOwn(RETIRED_TEMPLATE_IDS, id) ? RETIRED_TEMPLATE_IDS[id] : undefined;
}

export function templateSpec(id: string): VisualTemplateSpec | undefined {
  const current = currentTemplateId(id);
  return current && VISUAL_TEMPLATES[current];
}

function hasSlot(labels: SceneGraphicLabels | undefined, slot: GraphicLabelSlot) {
  return Boolean(labels?.[slot]?.trim());
}

/**
 * The template actually drawn for a scene. Templates that depict specific figures need their slots filled;
 * without them the scene falls back to a callout of its own text rather than showing another topic's numbers.
 */
export function resolveSceneTemplate(scene: Pick<StoryboardScene, 'visualTemplate' | 'graphicLabels'>): SceneVisualTemplate {
  const current = currentTemplateId(scene.visualTemplate);
  if (!current) return 'metric-callout';
  return VISUAL_TEMPLATES[current].required.every((slot) => hasSlot(scene.graphicLabels, slot)) ? current : 'metric-callout';
}

/** Template guide embedded in the storyboard and critic prompts. */
export function describeVisualTemplatesForPrompt(): string {
  return (Object.entries(VISUAL_TEMPLATES) as [SceneVisualTemplate, VisualTemplateSpec][])
    .map(([id, spec]) => {
      const slots = Object.entries(spec.slots).map(([slot, meaning]) => `${slot} = ${meaning}`).join('; ');
      const required = spec.required.length ? ` Required graphicLabels: ${spec.required.join(', ')}.` : '';
      return `- "${id}": ${spec.summary}${required}${slots ? ` Slots: ${slots}.` : ''}`;
    })
    .join('\n');
}

/** Returns cleaned labels, or null when the value is not a plain object of short strings in known slots. */
export function parseGraphicLabels(input: unknown): SceneGraphicLabels | null {
  if (input === undefined) return {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const result: SceneGraphicLabels = {};
  for (const [slot, value] of Object.entries(input as Record<string, unknown>)) {
    if (!(GRAPHIC_LABEL_SLOTS as readonly string[]).includes(slot)) return null;
    if (value === undefined || value === null || value === '') continue;
    if (typeof value !== 'string' || value.trim().length > GRAPHIC_LABEL_MAX_LENGTH) return null;
    result[slot as GraphicLabelSlot] = value.trim();
  }
  return result;
}

/** Lenient form for model output: keeps every valid slot and drops only invalid ones, so one long value doesn't discard the set. */
export function cleanGraphicLabels(input: unknown): SceneGraphicLabels {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  const result: SceneGraphicLabels = {};
  for (const [slot, value] of Object.entries(input as Record<string, unknown>)) {
    if (!(GRAPHIC_LABEL_SLOTS as readonly string[]).includes(slot) || typeof value !== 'string') continue;
    const text = value.trim();
    if (text && text.length <= GRAPHIC_LABEL_MAX_LENGTH) result[slot as GraphicLabelSlot] = text;
  }
  return result;
}
