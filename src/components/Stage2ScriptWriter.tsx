import { Loader2, RefreshCw, ArrowRight, AlertTriangle } from 'lucide-react';
import type {
  ContentPillar,
  LearnedHookFormula,
  ProductionRun,
  ScriptBeat,
  Stage2ScriptOutput,
  TopicItem,
  VideoFormat,
} from '../types/pipeline';
import { estimateScriptMetrics, findBannedTerms } from '../utils/qaValidator';

interface Stage2ScriptWriterProps {
  topic: TopicItem;
  pillar: ContentPillar;
  run?: ProductionRun;
  format: VideoFormat;
  onChangeFormat: (format: VideoFormat) => void;
  learnedHooks: LearnedHookFormula[];
  banList: string[];
  isGenerating: boolean;
  error: string | null;
  onGenerateScript: () => void;
  onUpdateScript: (script: Stage2ScriptOutput) => void;
  onProceedToStage3: () => void;
}

export function Stage2ScriptWriter({
  topic,
  pillar,
  run,
  format,
  onChangeFormat,
  learnedHooks,
  banList,
  isGenerating,
  error,
  onGenerateScript,
  onUpdateScript,
  onProceedToStage3,
}: Stage2ScriptWriterProps) {
  const script = run?.stage2;

  const metrics = script ? estimateScriptMetrics(script.beats, script.targetWpm) : null;
  const bannedHits = script
    ? findBannedTerms(
        [
          script.payoffStatement,
          script.sendTriggerLine,
          ...script.beats.map((b) => `${b.voiceover} ${b.onScreenHeadline ?? ''}`),
        ],
        banList,
      )
    : [];

  const handleSelectHook = (hookId: 'a' | 'b' | 'c') => {
    if (!script) return;
    const chosen = script.hookVariants.find((h) => h.id === hookId);
    if (!chosen) return;
    const updatedBeats: ScriptBeat[] = script.beats.map((beat, idx) =>
      idx === 0 ? { ...beat, voiceover: chosen.line } : beat,
    );
    onUpdateScript({
      ...script,
      selectedHookId: hookId,
      beats: updatedBeats,
    });
  };

  const handleEditBeat = (beatId: string, field: keyof ScriptBeat, value: string | number) => {
    if (!script) return;
    const updatedBeats = script.beats.map((b) =>
      b.id === beatId ? { ...b, [field]: value } : b,
    );
    onUpdateScript({ ...script, beats: updatedBeats });
  };

  return (
    <div className="space-y-8">
      {/* Header + Format Selector */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-6 border-b border-white/[0.08]">
        <div>
          <p className="text-xs font-mono text-[#00F5A0]">
            Stage 2 · AI Script Writer · Pillar {pillar.code}
          </p>
          <h1 className="mt-1 text-2xl lg:text-3xl font-bold tracking-tight text-white">
            #{topic.topicCode} {topic.title}
          </h1>
          <p className="mt-1.5 text-sm text-slate-400 max-w-2xl">{topic.learningPearl}</p>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          {/* Format Switcher */}
          <div
            role="group"
            aria-label="Target video format"
            className="flex items-center gap-1 p-1 bg-[#141923] border border-white/[0.08] rounded-lg"
          >
            <button
              type="button"
              onClick={() => onChangeFormat('crosspost-65s')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                format === 'crosspost-65s'
                  ? 'bg-[#222B3D] text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              62–68s Cross-Post Master
            </button>
            <button
              type="button"
              onClick={() => onChangeFormat('rapid-30s')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                format === 'rapid-30s'
                  ? 'bg-[#222B3D] text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              30s Four-Beat Rapid
            </button>
          </div>

          <button
            type="button"
            onClick={onGenerateScript}
            disabled={isGenerating}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-[#0E1117] bg-[#00F5A0] hover:bg-[#00DF92] disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
          >
            {isGenerating ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5" />
            )}
            {script ? 'Regenerate Script' : 'Generate Research & Script'}
          </button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="p-4 rounded-xl bg-[#FF4D6D]/10 border border-[#FF4D6D]/30 text-sm text-[#FF99AB] flex items-start gap-3"
        >
          <AlertTriangle className="w-4 h-4 text-[#FF4D6D] shrink-0 mt-0.5" />
          <div>
            <p className="font-medium text-white">Script generation failed</p>
            <p className="text-xs mt-0.5">{error}</p>
          </div>
        </div>
      )}

      {!script && !isGenerating && (
        <div className="bg-[#141923] border border-white/[0.08] rounded-xl p-10 text-center">
          <h2 className="text-lg font-semibold text-white">No script compiled for Topic #{topic.topicCode}</h2>
          <p className="mt-2 text-sm text-slate-400 max-w-xl mx-auto">
            Run Stage 2 to synthesize a fact-checked research brief, generate the payoff first, build three single-variable hook variants, and time the voiceover beats for{' '}
            {format === 'crosspost-65s'
              ? 'a 62–68s monetizable cross-post master (>1:00 TikTok CRP gate).'
              : 'a tight 30-second four-beat educational animation (~75–85 words).'}
          </p>
          <button
            type="button"
            onClick={onGenerateScript}
            className="mt-5 inline-flex items-center gap-2 px-5 py-2.5 text-xs font-semibold text-[#0E1117] bg-[#00F5A0] hover:bg-[#00DF92] rounded-lg transition-colors cursor-pointer"
          >
            Generate Stage 2 Brief & Script
          </button>
        </div>
      )}

      {isGenerating && (
        <div className="bg-[#141923] border border-white/[0.08] rounded-xl p-10 text-center space-y-3">
          <Loader2 className="w-6 h-6 text-[#00F5A0] animate-spin mx-auto" />
          <p className="text-sm font-medium text-white">
            Synthesizing research brief, payoff-first hooks, and timed beats...
          </p>
          <p className="text-xs text-slate-400">
            Applying Gen Z Retention Playbook constraints and {learnedHooks.length} learned hook formula(s).
          </p>
        </div>
      )}

      {script && !isGenerating && (
        <>
          {/* 2A. Fact-Checked Research Synthesis */}
          <section className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-white">2A. Research Synthesis</h2>
              <span className="text-xs font-mono text-slate-400">
                Keyword: <strong className="text-[#00F5A0] font-medium">{script.topicKeyword}</strong>
              </span>
            </div>

            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              {script.researchStats.map((stat, idx) => (
                <div
                  key={idx}
                  className="bg-[#141923] border border-white/[0.08] rounded-xl p-4"
                >
                  <p className="font-mono tabular-nums text-2xl font-bold text-[#00F5A0]">
                    {stat.value}
                  </p>
                  <p className="mt-1.5 text-xs text-slate-300 leading-relaxed">{stat.label}</p>
                </div>
              ))}
            </div>

            <div className="bg-[#141923] border border-white/[0.08] rounded-xl p-5 grid grid-cols-1 lg:grid-cols-12 gap-6">
              <div className="lg:col-span-7 space-y-2">
                <h3 className="text-xs font-semibold text-slate-300">Fact-Checked Brief</h3>
                <ul className="space-y-2 text-[13px] text-slate-300 leading-relaxed list-disc pl-4">
                  {script.researchBullets.map((b, i) => (
                    <li key={i}>{b}</li>
                  ))}
                </ul>
              </div>
              <div className="lg:col-span-5 space-y-3 border-t lg:border-t-0 lg:border-l border-white/[0.08] pt-4 lg:pt-0 lg:pl-6">
                <h3 className="text-xs font-semibold text-slate-300">2B. Key Learning Pearls</h3>
                {script.learningPearls.map((pearl, idx) => (
                  <div key={idx} className="pb-3 last:pb-0 border-b last:border-b-0 border-white/[0.06]">
                    <p className="text-[11px] font-mono text-[#00F5A0]">{pearl.kind}</p>
                    <p className="mt-1 text-[13px] text-slate-200 leading-relaxed">{pearl.text}</p>
                  </div>
                ))}
              </div>
            </div>
          </section>

          {/* Payoff-First & Send Trigger + 3 Hook Variants */}
          <section className="space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-white">
                2C. Payoff-First Architecture & 3 Hook Variants [TEST]
              </h2>
              <span className="text-xs text-slate-400">
                Click any variant to swap Beat 1 voiceover
              </span>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="bg-[#141923] border border-white/[0.08] rounded-xl p-4">
                <p className="text-[11px] font-mono text-slate-400">
                  Payoff Promised & Delivered (Rule: Generate payoff first)
                </p>
                <p className="mt-1.5 text-sm text-white leading-relaxed">{script.payoffStatement}</p>
              </div>
              <div className="bg-[#141923] border border-white/[0.08] rounded-xl p-4">
                <p className="text-[11px] font-mono text-slate-400">
                  Spoken Send Trigger (Instagram Sends ÷ Reach lever)
                </p>
                <p className="mt-1.5 text-sm text-[#00F5A0] leading-relaxed">
                  “{script.sendTriggerLine}”
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              {script.hookVariants.map((variant) => {
                const selected = script.selectedHookId === variant.id;
                return (
                  <button
                    key={variant.id}
                    type="button"
                    onClick={() => handleSelectHook(variant.id)}
                    className={`text-left p-4 rounded-xl border transition-colors cursor-pointer ${
                      selected
                        ? 'bg-[#192334] border-[#00F5A0]'
                        : 'bg-[#141923] border-white/[0.08] hover:border-white/20'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-white">{variant.label}</span>
                      {selected && (
                        <span className="text-[11px] font-mono text-[#00F5A0] shrink-0">Active</span>
                      )}
                    </div>
                    <p className="mt-2 text-sm text-slate-100 leading-snug">“{variant.line}”</p>
                    <p className="mt-2 text-xs text-slate-400">{variant.visualCue}</p>
                  </button>
                );
              })}
            </div>
          </section>

          {/* 2D. Editable Timed Voiceover Script */}
          <section className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h2 className="text-base font-semibold text-white">2D. Timed Voiceover Script</h2>
                {metrics && (
                  <p className="text-xs font-mono tabular-nums text-slate-400 mt-0.5">
                    {metrics.totalWords} words · Target {script.targetWpm} WPM · Spoken ~
                    {metrics.spokenDurationSec}s · Timeline {metrics.timelineDurationSec}s
                  </p>
                )}
              </div>
              <div className="flex items-center gap-3">
                {bannedHits.length > 0 && (
                  <span className="text-xs font-mono text-[#FF4D6D]">
                    Ban-list hit: {bannedHits.join(', ')}
                  </span>
                )}
                <button
                  type="button"
                  onClick={onProceedToStage3}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-[#0E1117] bg-[#00F5A0] hover:bg-[#00DF92] rounded-lg transition-colors cursor-pointer"
                >
                  Handoff to Stage 3 Animator
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* Proportional Timeline Bar (mirrors PDF Figure 5) */}
            <div className="bg-[#141923] border border-white/[0.08] rounded-xl p-4">
              <div className="flex h-7 rounded-md overflow-hidden gap-0.5">
                {script.beats.map((beat, idx) => {
                  const total = Math.max(metrics?.timelineDurationSec ?? 30, 1);
                  const pct = Math.max(8, ((beat.endSec - beat.startSec) / total) * 100);
                  const colors = [
                    'bg-[#FF4D6D] text-white',
                    'bg-sky-500 text-[#0E1117]',
                    'bg-amber-400 text-[#0E1117]',
                    'bg-[#00F5A0] text-[#0E1117]',
                    'bg-violet-400 text-[#0E1117]',
                    'bg-teal-400 text-[#0E1117]',
                    'bg-indigo-400 text-[#0E1117]',
                  ];
                  return (
                    <div
                      key={beat.id}
                      style={{ width: `${pct}%` }}
                      className={`${colors[idx % colors.length]} px-2 flex items-center justify-center text-[11px] font-semibold truncate`}
                      title={`${beat.startSec}s–${beat.endSec}s · ${beat.beatLabel}`}
                    >
                      {beat.beatLabel}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Editable Beat Rows */}
            <div className="bg-[#141923] border border-white/[0.08] rounded-xl divide-y divide-white/[0.06]">
              {script.beats.map((beat) => (
                <div key={beat.id} className="p-4 grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
                  <div className="lg:col-span-3 space-y-1">
                    <div className="flex items-center gap-2 font-mono text-xs tabular-nums text-[#00F5A0]">
                      <span>
                        0:{String(Math.floor(beat.startSec)).padStart(2, '0')}–0:
                        {String(Math.floor(beat.endSec)).padStart(2, '0')}
                      </span>
                    </div>
                    <p className="text-sm font-medium text-white">{beat.beatLabel}</p>
                    <p className="text-[11px] text-slate-400">
                      {[
                        beat.isProofShot ? 'Proof <5s' : null,
                        beat.opensLoop ? 'Opens loop' : null,
                        beat.closesLoop ? 'Closes loop' : null,
                      ]
                        .filter(Boolean)
                        .join(' · ') || 'Body beat'}
                    </p>
                  </div>
                  <div className="lg:col-span-9 space-y-2">
                    <label htmlFor={`vo-${beat.id}`} className="sr-only">
                      Voiceover for {beat.beatLabel}
                    </label>
                    <textarea
                      id={`vo-${beat.id}`}
                      rows={2}
                      value={beat.voiceover}
                      onChange={(e) => handleEditBeat(beat.id, 'voiceover', e.target.value)}
                      className="w-full px-3 py-2 text-sm bg-[#0E1117] border border-white/[0.08] rounded-lg text-slate-100 focus:outline-none focus:border-[#00F5A0]/60"
                    />
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* Learned Hook Formulas fed back from Stage 5 */}
          {learnedHooks.length > 0 && (
            <section className="bg-[#141923] border border-white/[0.08] rounded-xl p-5">
              <h2 className="text-sm font-semibold text-white">
                Winning Hook Formulas (Routed from Stage 5 Telemetry)
              </h2>
              <div className="mt-3 divide-y divide-white/[0.06]">
                {learnedHooks.map((h) => (
                  <div key={h.id} className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                    <span className="text-slate-200 font-medium">“{h.formula}”</span>
                    <span className="font-mono text-slate-400 whitespace-nowrap">
                      {h.bestPillars} · {h.winMetric}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
