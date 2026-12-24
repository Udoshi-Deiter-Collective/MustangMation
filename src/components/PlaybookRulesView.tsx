import React, { useState } from 'react';
import { Copy, Check, Plus, X } from 'lucide-react';
import type { ABHypothesis, LearnedHookFormula, LearnedVisualTemplate } from '../types/pipeline';
import { SYSTEM_PROMPT_BLOCK } from '../data/sampleRun';
import { pushToast } from '../utils/toast';
import { PlaybookMemoryPanel } from './PlaybookMemoryPanel';

interface PlaybookRulesViewProps {
  banList: string[];
  onUpdateBanList: (next: string[]) => void;
  hypotheses: ABHypothesis[];
  onUpdateHypotheses: (next: ABHypothesis[]) => void;
  learnedHooks?: LearnedHookFormula[];
  onUpdateLearnedHooks?: (next: LearnedHookFormula[]) => void;
  learnedTemplates?: LearnedVisualTemplate[];
  onUpdateLearnedTemplates?: (next: LearnedVisualTemplate[]) => void;
}

export function PlaybookRulesView({
  banList,
  onUpdateBanList,
  hypotheses,
  onUpdateHypotheses,
  learnedHooks = [],
  onUpdateLearnedHooks,
  learnedTemplates = [],
  onUpdateLearnedTemplates,
}: PlaybookRulesViewProps) {
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [newBanTerm, setNewBanTerm] = useState('');

  const handleCopyPrompt = () => {
    void navigator.clipboard?.writeText(SYSTEM_PROMPT_BLOCK);
    setCopiedPrompt(true);
    pushToast('Copied system-prompt block to clipboard.', 'success');
    setTimeout(() => setCopiedPrompt(false), 1600);
  };

  const handleAddBanTerm = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newBanTerm.trim().toLowerCase();
    if (!cleaned || banList.includes(cleaned)) return;
    onUpdateBanList([...banList, cleaned]);
    setNewBanTerm('');
    pushToast(`Added "${cleaned}" to live QA ban list.`, 'success');
  };

  const handleRemoveBanTerm = (term: string) => {
    onUpdateBanList(banList.filter((t) => t !== term));
  };

  const handleStatusChange = (id: string, status: ABHypothesis['status']) => {
    onUpdateHypotheses(hypotheses.map((h) => (h.id === id ? { ...h, status } : h)));
  };

  return (
    <div className="space-y-8">
      <div className="pb-6 border-b border-[var(--color-outline-variant)]">
        <p className="ember-overline text-[var(--color-primary-strong)]">
          Gen Z Short-Form Retention Playbook · Dec 2026
        </p>
        <h1 className="mt-1 text-[32px] leading-[40px] font-bold tracking-[-0.015em] text-[var(--color-on-surface)]">
          Prompt Checklist, Ban List & A/B Tests
        </h1>
        <p className="mt-1.5 text-sm text-[var(--color-on-surface-variant)] max-w-[72ch]">
          Hard specifications and negative prompts configured here are enforced live by the Stage 2 AI Script Writer, Stage 3 Critic Gate, and Stage 4 Automated QA Gate.
        </p>
      </div>

      {/* Paste-In System Prompt Block + Negative Prompt Ban List */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <section className="lg:col-span-7 ember-card p-6 flex flex-col justify-between space-y-4">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
                Paste-In System-Prompt Block
              </h2>
              <p className="text-xs text-[var(--color-on-surface-variant)] mt-1">
                Master constraint prompt injected into every 62–68s cross-post generation run.
              </p>
            </div>
            <button
              type="button"
              onClick={handleCopyPrompt}
              className="btn btn-outline btn-sm shrink-0"
            >
              {copiedPrompt ? (
                <Check className="size-3.5 text-[var(--color-success)]" />
              ) : (
                <Copy className="size-3.5" />
              )}
              {copiedPrompt ? 'Copied' : 'Copy block'}
            </button>
          </div>
          <pre tabIndex={0} className="ember-code whitespace-pre-wrap">
            {SYSTEM_PROMPT_BLOCK}
          </pre>
          <p className="text-xs text-[var(--color-on-surface-variant)] ember-data">
            Hard specs: 1080×1920 · 9:16 full frame · 30 fps · ≥5 Mbps · Safe zone x90–990, y270–1250 · Captions y950–1250 · Zero claimable audio or watermarks.
          </p>
        </section>

        <section className="lg:col-span-5 ember-card p-6 space-y-4">
          <div>
            <h2 className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
              Negative Prompts (Live QA Ban List)
            </h2>
            <p className="text-xs text-[var(--color-on-surface-variant)] mt-1">
              Any script or storyboard containing these strings automatically fails Stage 4 QA.
            </p>
          </div>

          <form onSubmit={handleAddBanTerm} className="flex gap-2">
            <input
              type="text"
              value={newBanTerm}
              onChange={(e) => setNewBanTerm(e.target.value)}
              placeholder="Add banned phrase or trademark..."
              aria-label="Add banned phrase"
              className="field-input flex-1"
            />
            <button type="submit" className="btn btn-primary shrink-0">
              <Plus className="size-4" />
              Add
            </button>
          </form>

          <ul className="divide-y divide-[var(--color-outline-variant)] max-h-60 overflow-y-auto border-t border-[var(--color-outline-variant)]">
            {banList.map((term) => (
              <li
                key={term}
                className="py-2 flex items-center justify-between gap-2 text-xs text-[var(--color-on-surface)]"
              >
                <code className="font-mono">× {term}</code>
                <button
                  type="button"
                  onClick={() => handleRemoveBanTerm(term)}
                  aria-label={`Remove banned term ${term}`}
                  title={`Remove ${term}`}
                  className="btn-icon btn-icon-sm hover:text-[var(--color-error)]"
                >
                  <X className="size-3.5" />
                </button>
              </li>
            ))}
          </ul>
        </section>
      </div>

      {/* Learned Hooks & Visual Templates Memory Manager */}
      <PlaybookMemoryPanel
        learnedHooks={learnedHooks}
        learnedTemplates={learnedTemplates}
        onUpdateLearnedHooks={onUpdateLearnedHooks}
        onUpdateLearnedTemplates={onUpdateLearnedTemplates}
      />

      {/* [TEST] A/B Hypothesis Tracker */}
      <section className="ember-card overflow-hidden">
        <div className="p-6 border-b border-[var(--color-outline-variant)]">
          <h2 className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
            [TEST] A/B Hypothesis Tracker
          </h2>
          <p className="text-xs text-[var(--color-on-surface-variant)] mt-1">
            Because no platform publishes Gen Z-segmented retention curves, test these playbook hypotheses against your own analytics.
          </p>
        </div>

        <div className="divide-y divide-[var(--color-outline-variant)]">
          {hypotheses.map((item) => (
            <div
              key={item.id}
              className="p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
            >
              <div className="space-y-1.5 max-w-[72ch]">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="font-semibold text-[var(--color-on-surface)]">{item.tag}</span>
                  <span className="ember-badge ember-badge-neutral">{item.metric}</span>
                </div>
                <p className="text-sm text-[var(--color-on-surface)] leading-5">
                  {item.hypothesis}
                </p>
                <p className="text-xs text-[var(--color-on-surface-variant)]">{item.notes}</p>
              </div>
              <select
                aria-label={`Experiment status for ${item.tag}`}
                value={item.status}
                onChange={(e) =>
                  handleStatusChange(item.id, e.target.value as ABHypothesis['status'])
                }
                className="field-select w-auto min-w-[140px] self-start lg:self-center"
              >
                <option value="queued">Queued</option>
                <option value="testing">Testing</option>
                <option value="validated">Validated</option>
                <option value="rejected">Rejected</option>
              </select>
            </div>
          ))}
        </div>
      </section>

      {/* Local Docker & MCP Server Integration Reference */}
      <section className="ember-card p-6 space-y-4">
        <div>
          <h2 className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
            Local Docker Deployment & MCP Server
          </h2>
          <p className="text-xs text-[var(--color-on-surface-variant)] mt-1 leading-5">
            Connect Claude Desktop, Codex CLI, or local automation runners to all 5 pipeline stages via Streamable HTTP (
            <code className="font-mono text-[var(--color-on-surface)] bg-[var(--color-surface-container)] px-1.5 py-0.5 rounded-[var(--radius-xs)]">
              POST /api/mcp
            </code>
            ) or stdio (
            <code className="font-mono text-[var(--color-on-surface)] bg-[var(--color-surface-container)] px-1.5 py-0.5 rounded-[var(--radius-xs)]">
              npm run mcp
            </code>
            ). See{' '}
            <code className="font-mono text-[var(--color-on-surface)] bg-[var(--color-surface-container)] px-1.5 py-0.5 rounded-[var(--radius-xs)]">
              HANDOFF.md
            </code>{' '}
            for Phase 2 platform OAuth setup.
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="space-y-2">
            <p className="text-xs font-semibold text-[var(--color-on-surface)]">
              1. Local Docker Quickstart
            </p>
            <pre tabIndex={0} className="ember-code">
{`cp .env.example .env
# Add GEMINI_API_KEY (and optional MCP_API_TOKEN)
docker compose up --build`}
            </pre>
          </div>
          <div className="space-y-2">
            <p className="text-xs font-semibold text-[var(--color-on-surface)]">
              2. Claude Desktop / Codex MCP Config
            </p>
            <pre tabIndex={0} className="ember-code">
{`{
  "mcpServers": {
    "mustangmation": {
      "command": "docker",
      "args": ["exec", "-i", "mustangmation-studio", "npm", "run", "mcp"]
    }
  }
}`}
            </pre>
          </div>
        </div>
      </section>
    </div>
  );
}
