import { AlertTriangle } from 'lucide-react';
import { currentTemplateId, GRAPHIC_LABEL_MAX_LENGTH, resolveSceneTemplate, templateSpec } from '../data/visualTemplates';
import type { GraphicLabelSlot, SceneGraphicLabels, StoryboardScene } from '../types/pipeline';

const SLOT_NAMES: Record<GraphicLabelSlot, string> = {
  label: 'Label', value: 'Value', note: 'Note', compareLabel: 'Compare label',
  compareValue: 'Compare value', compareNote: 'Compare note', unit: 'Unit', footer: 'Footer',
};

/** Edits the topic figures a scene's template draws on screen. */
export function SceneLabelFields({ scene, onChange }: {
  scene: Pick<StoryboardScene, 'sceneNumber' | 'visualTemplate' | 'graphicLabels'>;
  onChange: (labels: SceneGraphicLabels) => void;
}) {
  const spec = templateSpec(scene.visualTemplate);
  const slots = Object.entries(spec?.slots ?? {}) as [GraphicLabelSlot, string][];
  if (!spec || !slots.length) return null;
  const labels = scene.graphicLabels ?? {};
  const fallsBack = resolveSceneTemplate(scene) !== currentTemplateId(scene.visualTemplate);
  const idPrefix = `scene-${scene.sceneNumber}-label`;

  return (
    <fieldset className="rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-4">
      <legend className="px-1.5 ember-overline text-[var(--color-on-surface-variant)]">
        On-screen figures
      </legend>
      {fallsBack && (
        <div role="status" className="ember-alert ember-alert-warning mb-3 py-3 text-xs">
          <AlertTriangle className="size-4 shrink-0 mt-0.5" />
          <p>
            Fill the required figures to use this template. Until then the scene renders its kinetic text as a callout.
          </p>
        </div>
      )}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {slots.map(([slot, meaning]) => {
          const required = spec.required.includes(slot);
          return (
            <div key={slot}>
              <label
                htmlFor={`${idPrefix}-${slot}`}
                className="field-label text-xs mb-1"
              >
                {SLOT_NAMES[slot]}{required ? ' *' : ''}
              </label>
              <input
                id={`${idPrefix}-${slot}`}
                type="text"
                maxLength={GRAPHIC_LABEL_MAX_LENGTH}
                value={labels[slot] ?? ''}
                placeholder={meaning}
                aria-required={required}
                aria-describedby={`${idPrefix}-${slot}-hint`}
                onChange={(event) => onChange({ ...labels, [slot]: event.target.value })}
                className="field-input ember-data text-sm"
              />
              <span id={`${idPrefix}-${slot}-hint`} className="sr-only">{meaning}</span>
            </div>
          );
        })}
      </div>
    </fieldset>
  );
}
