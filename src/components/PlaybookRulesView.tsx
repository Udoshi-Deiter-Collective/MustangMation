import React, { useState } from 'react';
import { Copy, Check, Plus, X } from 'lucide-react';
import type { ABHypothesis } from '../types/pipeline';
import { SYSTEM_PROMPT_BLOCK } from '../data/sampleRun';

interface PlaybookRulesViewProps {
  banList: string[];
  onUpdateBanList: (next: string[]) => void;
  hypotheses: ABHypothesis[];
  onUpdateHypotheses: (next: ABHypothesis[]) => void;
}

export function PlaybookRulesView({
  banList,
  onUpdateBanList,
  hypotheses,
  onUpdateHypotheses,
}: PlaybookRulesViewProps) {
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [newBanTerm, setNewBanTerm] = useState('');

  const handleCopyPrompt = () => {
    void navigator.clipboard?.writeText(SYSTEM_PROMPT_BLOCK);
    setCopiedPrompt(true);
    setTimeout(() => setCopiedPrompt(false), 1600);
  };

  const handleAddBanTerm = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newBanTerm.trim().toLowerCase();
    if (!cleaned || banList.includes(cleaned)) return;
    onUpdateBanList([...banList, cleaned]);
    setNewBanTerm('');
  };

  const handleRemoveBanTerm = (term: string) => {
    onUpdateBanList(banList.filter((t) => t !== term));
  };

  const handleStatusChange = (id: string, status: ABHypothesis['status']) => {
    onUpdateHypotheses(hypotheses.map((h) => (h.id === id ? { ...h, status } : h)));
  };

  return (
    <div className="space-y-8">
      <div className="pb-6 border-b border-white/[0.08]">
        <p className="text-xs font-mono text-[#00F5A0]">
          Gen Z Short-Form Retention Playbook · Dec 2026
        </p>
        <h1 className="mt-1 text-2xl lg:text-3xl font-bold tracking-tight text-white">
          Prompt Checklist, Ban List & A/B Tests
        </h1>
        <p className="mt-1.5 text-sm text-slate-400 max-w-2xl">
          Hard specifications and negative prompts configured here are enforced live by the Stage 2 AI Script Writer, Stage 3 Critic Gate, and Stage 4 Automated QA Gate.
        </p>
      </div>

      {/* Paste-In System Prompt Block + Negative Prompt Ban List */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <section className="lg:col-span-7 bg-[#141923] border border-white/[0.08] rounded-xl p-5 flex flex-col justify-between space-y-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <h2 className="text-sm font-semibold text-white">Paste-In System-Prompt Block</h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Master constraint prompt injected into every 62–68s cross-post generation run.
              </p>
            </div>
            <button
              type="button"
              onClick={handleCopyPrompt}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#1B2231] hover:bg-[#242D40] rounded-lg whitespace-nowrap cursor-pointer"
            >
              {copiedPrompt ? (
                <Check className="w-3.5 h-3.5 text-[#00F5A0]" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              {copiedPrompt ? 'Copied' : 'Copy Block'}
            </button>
          </div>
          <pre className="p-4 rounded-lg bg-[#0E1117] border border-white/[0.08] text-xs font-mono text-slate-200 leading-relaxed whitespace-pre-wrap">
            {SYSTEM_PROMPT_BLOCK}
          </pre>
          <p className="text-xs text-slate-400">
            Hard specs: 1080×1920 · 9:16 full frame · 30 fps · ≥5 Mbps · Safe zone x90–990, y270–1250 · Captions y950–1250 · Zero claimable audio or watermarks.
          </p>
        </section>

        <section className="lg:col-span-5 bg-[#141923] border border-white/[0.08] rounded-xl p-5 space-y-4">
          <div>
            <h2 className="text-sm font-semibold text-white">Negative Prompts (Live QA Ban List)</h2>
            <p className="text-xs text-slate-400 mt-0.5">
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
              className="flex-1 px-3 py-2 text-xs bg-[#0E1117] border border-white/[0.1] rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-[#00F5A0]"
            />
            <button
              type="submit"
              className="inline-flex items-center gap-1 px-3 py-2 text-xs font-semibold text-[#0E1117] bg-[#00F5A0] hover:bg-[#00DF92] rounded-lg cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              Add
            </button>
          </form>

          <ul className="divide-y divide-white/[0.06] max-h-60 overflow-y-auto border-t border-white/[0.08]">
            {banList.map((term) => (
              <li
                key={term}
                className="py-2 flex items-center justify-between text-xs font-mono text-slate-300"
              >
                <span>× {term}</span>
                <button
                  type="button"
                  onClick={() => handleRemoveBanTerm(term)}
                  aria-label={`Remove banned term ${term}`}
                  className="p-1 text-slate-500 hover:text-[#FF4D6D] cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </li>
            ))}
          </ul>
        </section>
      </div>

      {/* [TEST] A/B Hypothesis Tracker */}
      <section className="bg-[#141923] border border-white/[0.08] rounded-xl overflow-hidden">
        <div className="p-5 border-b border-white/[0.08]">
          <h2 className="text-sm font-semibold text-white">
            [TEST] A/B Hypothesis Tracker
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Because no platform publishes Gen Z-segmented retention curves, test these playbook hypotheses against your own analytics.
          </p>
        </div>

        <div className="divide-y divide-white/[0.06]">
          {hypotheses.map((item) => (
            <div
              key={item.id}
              className="p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
            >
              <div className="space-y-1 max-w-3xl">
                <div className="flex items-center gap-2 text-xs">
                  <span className="font-semibold text-white">{item.tag}</span>
                  <span className="text-slate-600" aria-hidden="true">
                    ·
                  </span>
                  <span className="font-mono text-slate-400">{item.metric}</span>
                </div>
                <p className="text-xs text-slate-300 leading-relaxed">{item.hypothesis}</p>
                <p className="text-[11px] text-slate-500">{item.notes}</p>
              </div>
              <select
                aria-label={`Experiment status for ${item.tag}`}
                value={item.status}
                onChange={(e) =>
                  handleStatusChange(item.id, e.target.value as ABHypothesis['status'])
                }
                className="px-3 py-1.5 text-xs font-mono bg-[#0E1117] border border-white/[0.1] rounded-lg text-slate-200 focus:outline-none focus:border-[#00F5A0] self-start lg:self-center"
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
      <section className="bg-[#141923] border border-white/[0.08] rounded-xl p-5 space-y-4">
        <div>
          <h2 className="text-sm font-semibold text-white">
            Local Docker Deployment & MCP Server
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Connect Claude Desktop, Codex CLI, or local automation runners to all 5 pipeline stages via Streamable HTTP (<code className="font-mono text-slate-200">POST /api/mcp</code>) or stdio (<code className="font-mono text-slate-200">npm run mcp</code>). See <code className="font-mono text-slate-200">HANDOFF.md</code> for Phase 2 platform OAuth setup.
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="space-y-2">
            <p className="text-xs font-medium text-slate-200">1. Local Docker Quickstart</p>
            <pre className="p-3.5 rounded-lg bg-[#0E1117] border border-white/[0.08] text-xs font-mono text-slate-300 overflow-x-auto leading-relaxed">
{`cp .env.example .env
# Add GEMINI_API_KEY (and optional MCP_API_TOKEN)
docker compose up --build`}
            </pre>
          </div>
          <div className="space-y-2">
            <p className="text-xs font-medium text-slate-200">2. Claude Desktop / Codex MCP Config</p>
            <pre className="p-3.5 rounded-lg bg-[#0E1117] border border-white/[0.08] text-xs font-mono text-slate-300 overflow-x-auto leading-relaxed">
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
