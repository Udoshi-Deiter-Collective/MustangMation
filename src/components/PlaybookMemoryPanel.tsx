import { useState } from 'react';
import { Check, Layers, Pencil, Plus, RotateCcw, Sparkles, Trash2 } from 'lucide-react';
import type { LearnedHookFormula, LearnedVisualTemplate } from '../types/pipeline';
import { pushToast } from '../utils/toast';

interface PlaybookMemoryPanelProps {
  learnedHooks: LearnedHookFormula[];
  learnedTemplates: LearnedVisualTemplate[];
  onUpdateLearnedHooks?: (next: LearnedHookFormula[]) => void;
  onUpdateLearnedTemplates?: (next: LearnedVisualTemplate[]) => void;
}

type ForgottenMemory =
  | { kind: 'hook'; item: LearnedHookFormula }
  | { kind: 'template'; item: LearnedVisualTemplate };

export function PlaybookMemoryPanel({
  learnedHooks,
  learnedTemplates,
  onUpdateLearnedHooks,
  onUpdateLearnedTemplates,
}: PlaybookMemoryPanelProps) {
  const [tab, setTab] = useState<'hooks' | 'templates'>('hooks');
  const [forgotten, setForgotten] = useState<ForgottenMemory | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftPrimary, setDraftPrimary] = useState('');
  const [draftSecondary, setDraftSecondary] = useState('');
  const [adding, setAdding] = useState(false);

  const canEditHooks = Boolean(onUpdateLearnedHooks);
  const canEditTemplates = Boolean(onUpdateLearnedTemplates);

  const startEditHook = (item: LearnedHookFormula) => {
    setAdding(false);
    setEditingId(item.id);
    setDraftPrimary(item.formula);
    setDraftSecondary(item.bestPillars);
  };

  const saveEditHook = (id: string) => {
    if (!onUpdateLearnedHooks || !draftPrimary.trim()) return;
    onUpdateLearnedHooks(
      learnedHooks.map((h) =>
        h.id === id
          ? { ...h, formula: draftPrimary.trim(), bestPillars: draftSecondary.trim() || h.bestPillars }
          : h,
      ),
    );
    setEditingId(null);
    pushToast('Updated learned hook formula.', 'success');
  };

  const forgetHook = (item: LearnedHookFormula) => {
    if (!onUpdateLearnedHooks) return;
    setForgotten({ kind: 'hook', item });
    onUpdateLearnedHooks(learnedHooks.filter((h) => h.id !== item.id));
    pushToast('Removed learned hook from Stage 2 memory.', 'default');
  };

  const startEditTemplate = (item: LearnedVisualTemplate) => {
    setAdding(false);
    setEditingId(item.id);
    setDraftPrimary(item.name);
    setDraftSecondary(item.description);
  };

  const saveEditTemplate = (id: string) => {
    if (!onUpdateLearnedTemplates || !draftPrimary.trim()) return;
    onUpdateLearnedTemplates(
      learnedTemplates.map((t) =>
        t.id === id
          ? { ...t, name: draftPrimary.trim(), description: draftSecondary.trim() || t.description }
          : t,
      ),
    );
    setEditingId(null);
    pushToast('Updated learned visual template.', 'success');
  };

  const forgetTemplate = (item: LearnedVisualTemplate) => {
    if (!onUpdateLearnedTemplates) return;
    setForgotten({ kind: 'template', item });
    onUpdateLearnedTemplates(learnedTemplates.filter((t) => t.id !== item.id));
    pushToast('Removed visual template from Stage 3 memory.', 'default');
  };

  const undoForget = () => {
    if (!forgotten) return;
    if (forgotten.kind === 'hook' && onUpdateLearnedHooks) {
      if (!learnedHooks.some((h) => h.id === forgotten.item.id)) {
        onUpdateLearnedHooks([forgotten.item, ...learnedHooks]);
      }
      setTab('hooks');
    } else if (forgotten.kind === 'template' && onUpdateLearnedTemplates) {
      if (!learnedTemplates.some((t) => t.id === forgotten.item.id)) {
        onUpdateLearnedTemplates([forgotten.item, ...learnedTemplates]);
      }
      setTab('templates');
    }
    setForgotten(null);
    pushToast('Restored learned rule to studio memory.', 'success');
  };

  const handleAddRule = (e: React.FormEvent) => {
    e.preventDefault();
    if (!draftPrimary.trim()) return;
    if (tab === 'hooks' && onUpdateLearnedHooks) {
      const next: LearnedHookFormula = {
        id: `hook-manual-${Date.now()}`,
        formula: draftPrimary.trim(),
        bestPillars: draftSecondary.trim() || 'All pillars',
        sourceTopicId: 0,
        winMetric: 'Manual studio rule',
      };
      onUpdateLearnedHooks([next, ...learnedHooks]);
      pushToast('Saved hook formula to Stage 2 memory.', 'success');
    } else if (tab === 'templates' && onUpdateLearnedTemplates) {
      const next: LearnedVisualTemplate = {
        id: `tpl-manual-${Date.now()}`,
        name: draftPrimary.trim(),
        description: draftSecondary.trim() || 'Reusable Stage 3 visual treatment.',
        sourceTopicId: 0,
      };
      onUpdateLearnedTemplates([next, ...learnedTemplates]);
      pushToast('Saved visual template to Stage 3 memory.', 'success');
    }
    setDraftPrimary('');
    setDraftSecondary('');
    setAdding(false);
  };

  return (
    <section data-testid="playbook-memory-panel" className="ember-card overflow-hidden">
      <div className="p-6 border-b border-[var(--color-outline-variant)] flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <p className="ember-overline text-[var(--color-primary-strong)]">
            Studio Learned Memory · Closed-Loop Rules
          </p>
          <h2 className="mt-1 text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
            Learned Hooks &amp; Visual Templates
          </h2>
          <p className="text-xs text-[var(--color-on-surface-variant)] mt-1">
            Validated patterns saved from Stage 5 telemetry (or added manually) are automatically injected into Stage 2 script generation and Stage 3 storyboard direction.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div role="group" aria-label="Learned memory category" className="ember-segmented flex-nowrap">
            <button
              type="button"
              aria-pressed={tab === 'hooks'}
              onClick={() => {
                setTab('hooks');
                setEditingId(null);
                setAdding(false);
              }}
              className={`ember-segmented-btn inline-flex items-center gap-1.5 whitespace-nowrap ${
                tab === 'hooks' ? 'ember-segmented-btn-active' : ''
              }`}
            >
              <Sparkles className="size-3.5" aria-hidden="true" />
              Hooks ({learnedHooks.length})
            </button>
            <button
              type="button"
              aria-pressed={tab === 'templates'}
              onClick={() => {
                setTab('templates');
                setEditingId(null);
                setAdding(false);
              }}
              className={`ember-segmented-btn inline-flex items-center gap-1.5 whitespace-nowrap ${
                tab === 'templates' ? 'ember-segmented-btn-active' : ''
              }`}
            >
              <Layers className="size-3.5" aria-hidden="true" />
              Visuals ({learnedTemplates.length})
            </button>
          </div>

          {((tab === 'hooks' && canEditHooks) || (tab === 'templates' && canEditTemplates)) && !adding && (
            <button
              type="button"
              onClick={() => {
                setEditingId(null);
                setDraftPrimary('');
                setDraftSecondary('');
                setAdding(true);
              }}
              className="btn btn-outline btn-sm"
            >
              <Plus className="size-3.5" aria-hidden="true" />
              Add {tab === 'hooks' ? 'hook' : 'template'}
            </button>
          )}
        </div>
      </div>

      {forgotten && (
        <div
          role="status"
          data-testid="memory-undo-banner"
          className="px-6 py-3 border-b border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] flex flex-wrap items-center justify-between gap-2 text-xs"
        >
          <span className="text-[var(--color-on-surface)]">
            Removed{' '}
            <strong className="font-semibold">
              {forgotten.kind === 'hook' ? forgotten.item.formula : forgotten.item.name}
            </strong>{' '}
            from {forgotten.kind === 'hook' ? 'Stage 2' : 'Stage 3'} memory.
          </span>
          <button type="button" onClick={undoForget} className="btn btn-outline btn-sm">
            <RotateCcw className="size-3.5" aria-hidden="true" />
            Undo remove
          </button>
        </div>
      )}

      {adding && (
        <form
          onSubmit={handleAddRule}
          className="p-5 border-b border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)]/75 space-y-3"
        >
          <p className="text-xs font-semibold text-[var(--color-on-surface)]">
            {tab === 'hooks' ? 'Add Stage 2 learned hook formula' : 'Add Stage 3 learned visual template'}
          </p>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <input
              type="text"
              value={draftPrimary}
              onChange={(e) => setDraftPrimary(e.target.value)}
              placeholder={
                tab === 'hooks'
                  ? 'e.g. Specific dollar figure + counterintuitive catch in ≤12 words'
                  : 'e.g. Split-screen receipt math breakdown'
              }
              aria-label={tab === 'hooks' ? 'Hook formula' : 'Template name'}
              className="field-input"
              required
            />
            <input
              type="text"
              value={draftSecondary}
              onChange={(e) => setDraftSecondary(e.target.value)}
              placeholder={
                tab === 'hooks'
                  ? 'Best pillars (e.g. Fintech, Investing)'
                  : 'Short description of when Stage 3 should use it'
              }
              aria-label={tab === 'hooks' ? 'Best pillars' : 'Template description'}
              className="field-input"
            />
          </div>
          <div className="flex items-center gap-2">
            <button type="submit" className="btn btn-secondary btn-sm">
              <Check className="size-3.5" aria-hidden="true" />
              Save to memory
            </button>
            <button type="button" onClick={() => setAdding(false)} className="btn btn-ghost btn-sm">
              Cancel
            </button>
          </div>
        </form>
      )}

      {tab === 'hooks' ? (
        learnedHooks.length === 0 ? (
          <div className="p-8 text-center text-sm text-[var(--color-on-surface-variant)]">
            No learned hook formulas saved yet. Apply Stage 5 telemetry feedback or add a rule above.
          </div>
        ) : (
          <ul className="divide-y divide-[var(--color-outline-variant)]">
            {learnedHooks.map((item) => {
              const isEditing = editingId === item.id;
              return (
                <li key={item.id} className="p-5 flex flex-col lg:flex-row lg:items-start justify-between gap-3">
                  {isEditing ? (
                    <div className="flex-1 space-y-2.5">
                      <input
                        type="text"
                        value={draftPrimary}
                        onChange={(e) => setDraftPrimary(e.target.value)}
                        aria-label="Edit hook formula"
                        className="field-input"
                      />
                      <input
                        type="text"
                        value={draftSecondary}
                        onChange={(e) => setDraftSecondary(e.target.value)}
                        aria-label="Edit target pillars"
                        className="field-input"
                      />
                      <div className="flex items-center gap-2">
                        <button type="button" onClick={() => saveEditHook(item.id)} className="btn btn-secondary btn-sm">
                          Save
                        </button>
                        <button type="button" onClick={() => setEditingId(null)} className="btn btn-ghost btn-sm">
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="min-w-0 space-y-1.5">
                        <p className="text-sm font-semibold text-[var(--color-on-surface)] break-words">
                          “{item.formula}”
                        </p>
                        <div className="flex flex-wrap items-center gap-1.5 text-xs">
                          <span className="ember-badge ember-badge-brand min-h-[20px] px-1.5 text-[11px]">
                            Stage 2 Scope: {item.bestPillars}
                          </span>
                          <span className="ember-badge ember-badge-neutral ember-data min-h-[20px] px-1.5 text-[11px]">
                            {item.sourceTopicId > 0
                              ? `From Topic #${String(item.sourceTopicId).padStart(3, '0')}`
                              : 'Manual rule'}
                          </span>
                          <span className="text-[var(--color-on-surface-variant)]">{item.winMetric}</span>
                        </div>
                      </div>
                      {canEditHooks && (
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => startEditHook(item)}
                            aria-label={`Edit hook formula ${item.formula}`}
                            className="btn-icon btn-icon-sm"
                          >
                            <Pencil className="size-4" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            onClick={() => forgetHook(item)}
                            aria-label={`Forget hook formula ${item.formula}`}
                            className="btn-icon btn-icon-sm hover:text-[var(--color-error)]"
                          >
                            <Trash2 className="size-4" aria-hidden="true" />
                          </button>
                        </div>
                      )}
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        )
      ) : learnedTemplates.length === 0 ? (
        <div className="p-8 text-center text-sm text-[var(--color-on-surface-variant)]">
          No learned visual templates saved yet. Apply Stage 5 telemetry feedback or add a rule above.
        </div>
      ) : (
        <ul className="divide-y divide-[var(--color-outline-variant)]">
          {learnedTemplates.map((item) => {
            const isEditing = editingId === item.id;
            return (
              <li key={item.id} className="p-5 flex flex-col lg:flex-row lg:items-start justify-between gap-3">
                {isEditing ? (
                  <div className="flex-1 space-y-2.5">
                    <input
                      type="text"
                      value={draftPrimary}
                      onChange={(e) => setDraftPrimary(e.target.value)}
                      aria-label="Edit visual template name"
                      className="field-input"
                    />
                    <input
                      type="text"
                      value={draftSecondary}
                      onChange={(e) => setDraftSecondary(e.target.value)}
                      aria-label="Edit visual template description"
                      className="field-input"
                    />
                    <div className="flex items-center gap-2">
                      <button type="button" onClick={() => saveEditTemplate(item.id)} className="btn btn-secondary btn-sm">
                        Save
                      </button>
                      <button type="button" onClick={() => setEditingId(null)} className="btn btn-ghost btn-sm">
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="min-w-0 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-[var(--color-on-surface)]">
                          {item.name}
                        </span>
                        <span className="ember-badge ember-badge-info min-h-[20px] px-1.5 text-[11px]">
                          Stage 3 Visual
                        </span>
                        <span className="ember-badge ember-badge-neutral ember-data min-h-[20px] px-1.5 text-[11px]">
                          {item.sourceTopicId > 0
                            ? `From Topic #${String(item.sourceTopicId).padStart(3, '0')}`
                            : 'Manual rule'}
                        </span>
                      </div>
                      <p className="text-xs text-[var(--color-on-surface-variant)] leading-5">
                        {item.description}
                      </p>
                    </div>
                    {canEditTemplates && (
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => startEditTemplate(item)}
                          aria-label={`Edit visual template ${item.name}`}
                          className="btn-icon btn-icon-sm"
                        >
                          <Pencil className="size-4" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => forgetTemplate(item)}
                          aria-label={`Forget visual template ${item.name}`}
                          className="btn-icon btn-icon-sm hover:text-[var(--color-error)]"
                        >
                          <Trash2 className="size-4" aria-hidden="true" />
                        </button>
                      </div>
                    )}
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
