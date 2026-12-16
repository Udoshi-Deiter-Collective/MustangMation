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
  'checkout-vault': {
    summary: 'A card with a headline offer that turns into a spinning vault (an appealing offer hiding a money engine).',
    required: ['label', 'value'],
    slots: { label: 'small card header', value: 'headline offer or number', footer: 'what it really becomes (optional)' },
  },
  'stacked-fee-comparison': {
    summary: 'Two stacked bars of the same amount; the top loses a small slice, the bottom a large coral slice.',
    required: ['label', 'value', 'note', 'compareLabel', 'compareValue', 'compareNote'],
    slots: {
      label: 'top option name', value: 'top amount', note: 'top cost or rate',
      compareLabel: 'bottom option name', compareValue: 'bottom amount', compareNote: 'bottom (larger) cost or rate',
    },
  },
  'price-tag-slice': {
    summary: 'A whole price tag sliced into four equal mint pieces, with items dropping into a cart.',
    required: ['value', 'unit'],
    slots: { value: 'whole amount', unit: 'one of the four equal parts', footer: 'resulting effect (optional)' },
  },
  'calendar-late-fee': {
    summary: 'Four calendar tiles; three show a recurring amount and the fourth flips coral to a penalty.',
    required: ['unit', 'note'],
    slots: { unit: 'recurring amount', note: 'penalty shown on the flipped tile (two short words)' },
  },
  'checkout-loop': {
    summary: 'A pulsing button with a hovering cursor that loops back to the opening.',
    required: ['value'],
    slots: { value: 'button text', label: 'card header (optional)', note: 'amount at top right (optional)', footer: 'loop hint (optional)' },
  },
  'compound-curve': {
    summary: 'An exponential mint curve pulling away from a flat coral baseline.',
    required: [],
    slots: { label: 'chart title (optional, default COMPOUND GROWTH)' },
  },
  'split-comparison': {
    summary: 'Two stacked panels contrasting a lever and its hidden cost; panel text comes from kineticText split on "/".',
    required: [],
    slots: { label: 'top panel header (optional)', compareLabel: 'bottom panel header (optional)' },
  },
  'metric-callout': {
    summary: 'A single framed callout of the scene kinetic text.',
    required: [],
    slots: {},
  },
};

/** Own-property lookup: visualTemplate comes from model output, so "constructor" must not resolve. */
export function templateSpec(id: string): VisualTemplateSpec | undefined {
  return Object.hasOwn(VISUAL_TEMPLATES, id) ? VISUAL_TEMPLATES[id as SceneVisualTemplate] : undefined;
}

function hasSlot(labels: SceneGraphicLabels | undefined, slot: GraphicLabelSlot) {
  return Boolean(labels?.[slot]?.trim());
}

/**
 * The template actually drawn for a scene. Templates that depict specific figures need their slots filled;
 * without them the scene falls back to a callout of its own text rather than showing another topic's numbers.
 */
export function resolveSceneTemplate(scene: Pick<StoryboardScene, 'visualTemplate' | 'graphicLabels'>): SceneVisualTemplate {
  const spec = templateSpec(scene.visualTemplate);
  if (!spec) return 'metric-callout';
  return spec.required.every((slot) => hasSlot(scene.graphicLabels, slot)) ? scene.visualTemplate : 'metric-callout';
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
