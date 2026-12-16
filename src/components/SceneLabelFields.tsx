import { GRAPHIC_LABEL_MAX_LENGTH, resolveSceneTemplate, templateSpec } from '../data/visualTemplates';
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
  const fallsBack = resolveSceneTemplate(scene) !== scene.visualTemplate;
  const idPrefix = `scene-${scene.sceneNumber}-label`;

  return (
    <fieldset className="rounded-lg border border-white/[0.08] p-3">
      <legend className="px-1 text-[11px] font-mono text-slate-400">On-screen figures</legend>
      {fallsBack && (
        <p role="status" className="mb-2 text-xs text-amber-300">
          Fill the required figures to use this template. Until then the scene renders its kinetic text as a callout.
        </p>
      )}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {slots.map(([slot, meaning]) => {
          const required = spec.required.includes(slot);
          return (
            <div key={slot}>
              <label htmlFor={`${idPrefix}-${slot}`} className="block text-[11px] font-mono text-slate-400 mb-1">
                {SLOT_NAMES[slot]}{required ? ' (required)' : ''}
              </label>
              <input
                id={`${idPrefix}-${slot}`}
                type="text"
                maxLength={GRAPHIC_LABEL_MAX_LENGTH}
                value={labels[slot] ?? ''}
                placeholder={meaning}
                aria-describedby={`${idPrefix}-${slot}-hint`}
                onChange={(event) => onChange({ ...labels, [slot]: event.target.value })}
                className="w-full px-3 py-1.5 text-xs font-mono bg-[#0E1117] border border-white/[0.08] rounded-lg text-slate-100 focus:outline-none focus:border-[#00F5A0]/60"
              />
              <span id={`${idPrefix}-${slot}-hint`} className="sr-only">{meaning}</span>
            </div>
          );
        })}
      </div>
    </fieldset>
  );
}
