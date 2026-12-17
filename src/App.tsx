import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Info } from 'lucide-react';
import type {
  AudioDirection,
  PipelineStage,
  PipelineWorkspaceState,
  PlatformTelemetryRow,
  ProductionRun,
  PublishReceipt,
  Stage2ScriptOutput,
  Stage3StoryboardOutput,
  TopicStatus,
  VideoFormat,
} from './types/pipeline';
import { CONTENT_PILLARS, createInitialTopics } from './data/topics';
import {
  DEFAULT_BAN_LIST,
  INITIAL_AB_HYPOTHESES,
  INITIAL_LEARNED_HOOKS,
  INITIAL_LEARNED_TEMPLATES,
  INITIAL_MONETIZATION_PROFILE,
  SAMPLE_RUN_TOPIC_13,
} from './data/sampleRun';
import {
  applyFeedbackActionToWorkspace,
  getNextQueuedTopic,
  reorderTopicsByBump,
} from './utils/feedbackEngine';
import {
  fetchWorkspaceFromServer,
  generateStage2Script,
  generateStage3Storyboard,
  generateStage4Voiceover,
  generateStage5Feedback,
  generateStage5PublishPackage,
  runStage3CriticGate,
  saveWorkspaceToServer,
} from './utils/apiClient';
import {
  buildStage4ForExternalUpload,
  buildStage4FromStoryboard,
  canRecordPublication,
  invalidateDownstreamApproval,
} from './utils/productionRun';
import type { AdminSettings } from './types/admin';
import { addTopic as addTaxonomyTopic } from './utils/taxonomy';
import { studioRequest } from './utils/studioRequest';
import { pushToast } from './utils/toast';
import { toErrorNotice, type ErrorNotice } from './utils/apiError';
import { ErrorReference } from './components/ErrorReference';
import { AdminPanel, type AdminSectionId } from './components/AdminPanel';
import { Sidebar } from './components/Sidebar';
import { TopBar } from './components/TopBar';
import { Stage1TopicList } from './components/Stage1TopicList';
import { Stage2ScriptWriter } from './components/Stage2ScriptWriter';
import { Stage3Animator } from './components/Stage3Animator';
import { Stage4VideoProducer } from './components/Stage4VideoProducer';
import { Stage5PublisherMonitor } from './components/Stage5PublisherMonitor';
import { VideoCatalogue } from './components/VideoCatalogue';
import { UploadVideoModal, type ExternalUploadCompletion } from './components/UploadVideoModal';
import { PlaybookRulesView } from './components/PlaybookRulesView';

const STORAGE_KEY = 'mustangmation_studio_workspace_v1';

function createDefaultWorkspace(): PipelineWorkspaceState {
  return {
    topics: createInitialTopics(),
    pillars: CONTENT_PILLARS,
    runs: {
      13: SAMPLE_RUN_TOPIC_13,
    },
    activeTopicId: 13,
    activeStage: 1,
    learnedHooks: INITIAL_LEARNED_HOOKS,
    learnedTemplates: INITIAL_LEARNED_TEMPLATES,
    banList: DEFAULT_BAN_LIST,
    abHypotheses: INITIAL_AB_HYPOTHESES,
    monetization: INITIAL_MONETIZATION_PROFILE,
  };
}

function loadWorkspace(): PipelineWorkspaceState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return createDefaultWorkspace();
    const parsed = JSON.parse(raw) as Partial<PipelineWorkspaceState>;
    if (!Array.isArray(parsed.topics) || parsed.topics.length === 0) {
      return createDefaultWorkspace();
    }
    return {
      ...createDefaultWorkspace(),
      ...parsed,
    };
  } catch {
    return createDefaultWorkspace();
  }
}

export default function App({ onSignOut }: { onSignOut: () => Promise<void> }) {
  const [adminOpen, setAdminOpen] = useState(false);
  const [adminSection, setAdminSection] = useState<AdminSectionId>('overview');
  const openAdmin = (targetSection: AdminSectionId = 'overview') => {
    setAdminSection(targetSection);
    setAdminOpen(true);
  };
  const [settings, setSettings] = useState<AdminSettings | null>(null);
  useEffect(() => {
    if (adminOpen) return;
    let alive = true;
    void studioRequest<AdminSettings>('/api/admin/settings').then((response) => {
      if (alive) setSettings(response);
    }).catch(() => {});
    return () => { alive = false; };
  }, [adminOpen]);
  const [workspace, setWorkspace] = useState<PipelineWorkspaceState>(loadWorkspace);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [stage4UploadOpen, setStage4UploadOpen] = useState(false);

  // Loading & error states per stage
  const [isGeneratingScript, setIsGeneratingScript] = useState(false);
  const [isGeneratingStoryboard, setIsGeneratingStoryboard] = useState(false);
  const [isRunningCritic, setIsRunningCritic] = useState(false);
  const [isGeneratingTts, setIsGeneratingTts] = useState(false);
  const [isGeneratingPackage, setIsGeneratingPackage] = useState(false);
  const [isGeneratingFeedback, setIsGeneratingFeedback] = useState(false);

  const [isAutopilotRunning, setIsAutopilotRunning] = useState(false);
  const [autopilotLabel, setAutopilotLabel] = useState('');
  const [stageError, setStageError] = useState<ErrorNotice | null>(null);
  const [selectedFormat, setSelectedFormat] = useState<VideoFormat>('crosspost-65s');

  const [serverHydrated, setServerHydrated] = useState(false);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  // Import results show on every stage; stage errors only render inside stages 2–5.
  const [importNotice, setImportNotice] = useState<ErrorNotice | null>(null);
  const [syncReference, setSyncReference] = useState<string | undefined>();
  const workspaceRevision = useRef<string | null>(null);
  const lastServerSnapshot = useRef('');
  const saveQueue = useRef(Promise.resolve());

  useEffect(() => {
    let active = true;
    void fetchWorkspaceFromServer().then(({ workspace: serverWorkspace, revision }) => {
      if (!active) return;
      const initialWorkspace = { ...createDefaultWorkspace(), ...serverWorkspace };
      workspaceRevision.current = revision;
      lastServerSnapshot.current = JSON.stringify(initialWorkspace);
      setWorkspace(initialWorkspace);
    }).catch((error: unknown) => {
      const notice = toErrorNotice(error, 'The server workspace is unavailable.');
      if (active) {
        setSyncNotice(`${notice.message} Changes are saved in this browser.`);
        setSyncReference(notice.correlationId);
      }
    }).finally(() => {
      if (active) setServerHydrated(true);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!serverHydrated) return;
    const sanitizedRuns: Record<number, ProductionRun> = {};
    for (const [id, run] of Object.entries(workspace.runs)) {
      sanitizedRuns[Number(id)] = run.stage4?.ttsAudioBase64
        ? { ...run, stage4: { ...run.stage4, ttsAudioBase64: undefined } }
        : run;
    }
    const sanitizedWorkspace = { ...workspace, runs: sanitizedRuns };
    const snapshot = JSON.stringify(sanitizedWorkspace);
    try {
      localStorage.setItem(STORAGE_KEY, snapshot);
    } catch {
      // The server can still save this workspace if browser storage is full.
    }

    if (!workspaceRevision.current || snapshot === lastServerSnapshot.current) return;
    const timer = setTimeout(() => {
      saveQueue.current = saveQueue.current.then(async () => {
        const revision = workspaceRevision.current;
        if (!revision || snapshot === lastServerSnapshot.current) return;
        try {
          const saved = await saveWorkspaceToServer(sanitizedWorkspace, revision);
          if (saved.conflict) {
            workspaceRevision.current = null;
            setSyncReference(undefined);
            setSyncNotice('The server workspace changed. Export this workspace to keep your edits, then reload to open the server version.');
            return;
          }
          workspaceRevision.current = saved.revision;
          lastServerSnapshot.current = snapshot;
          setSyncNotice(null);
          setSyncReference(undefined);
        } catch (error) {
          const notice = toErrorNotice(error, 'The server could not save the workspace.');
          setSyncNotice(`Server save failed: ${notice.message} Changes are saved in this browser. Export the workspace to keep a separate copy.`);
          setSyncReference(notice.correlationId);
        }
      });
    }, 500);
    return () => clearTimeout(timer);
  }, [workspace, serverHydrated]);

  const activeTopics = useMemo(
    () => workspace.topics.filter((t) => !t.archived),
    [workspace.topics],
  );

  const activeTopic = useMemo(
    () =>
      workspace.topics.find((t) => t.id === workspace.activeTopicId) ??
      activeTopics[0] ??
      workspace.topics[0],
    [workspace.topics, activeTopics, workspace.activeTopicId],
  );

  const activePillar = useMemo(
    () =>
      workspace.pillars.find((p) => p.id === activeTopic.pillarId) ??
      workspace.pillars[0],
    [workspace.pillars, activeTopic.pillarId],
  );

  const activeRun = workspace.runs[activeTopic.id];
  const effectiveFormat: VideoFormat = activeRun?.format ?? selectedFormat;

  const publishedCount = useMemo(
    () => activeTopics.filter((t) => t.status === 'published').length,
    [activeTopics],
  );

  const generatedCount = useMemo(
    () => workspace.topics.filter((t) => Boolean(workspace.runs[t.id])).length,
    [workspace.topics, workspace.runs],
  );

  const setTopicStatus = (topicId: number, status: TopicStatus) => {
    setWorkspace((prev) => ({
      ...prev,
      topics: prev.topics.map((t) => (t.id === topicId ? { ...t, status } : t)),
    }));
  };

  const upsertRun = (topicId: number, updater: (prev?: ProductionRun) => ProductionRun) => {
    setWorkspace((prev) => ({
      ...prev,
      runs: {
        ...prev.runs,
        [topicId]: updater(prev.runs[topicId]),
      },
    }));
  };

  const handleSelectTopic = (topicId: number, goToStage2 = false) => {
    setStageError(null);
    const existing = workspace.runs[topicId];
    if (existing) {
      setSelectedFormat(existing.format);
    }
    setWorkspace((prev) => ({
      ...prev,
      activeTopicId: topicId,
      activeStage: goToStage2 ? 2 : prev.activeStage,
    }));
  };

  const handleSelectStage = (stage: PipelineStage) => {
    setStageError(null);
    setWorkspace((prev) => ({ ...prev, activeStage: stage }));
  };

  const handleOpenTopicInStage = (topicId: number, stage: PipelineStage) => {
    setStageError(null);
    const existing = workspace.runs[topicId];
    if (existing) {
      setSelectedFormat(existing.format);
    }
    setWorkspace((prev) => ({
      ...prev,
      activeTopicId: topicId,
      activeStage: stage,
    }));
  };

  const handlePromoteTopic = (topicId: number) => {
    setWorkspace((prev) => ({
      ...prev,
      topics: reorderTopicsByBump(prev.topics, [topicId], 'Manually prioritized'),
    }));
  };

  const handleAddTopic = (input: { pillarId: number; title: string; learningPearl: string }) => {
    setWorkspace((prev) => {
      const result = addTaxonomyTopic(prev, {
        pillarId: input.pillarId,
        title: input.title,
        learningPearl: input.learningPearl,
        placement: 'top',
        makeActive: true,
      });
      return result.ok ? result.workspace : prev;
    });
  };

  const handlePullNextQueued = () => {
    const next = getNextQueuedTopic(workspace.topics);
    if (!next) return;
    setSelectedFormat('crosspost-65s');
    setWorkspace((prev) => ({
      ...prev,
      activeTopicId: next.id,
      activeStage: 2,
    }));
  };

  const handleChangeFormat = (format: VideoFormat) => {
    setSelectedFormat(format);
    if (activeRun) {
      upsertRun(activeTopic.id, (prev) => ({
        ...(prev ? invalidateDownstreamApproval(prev, activeTopic.topicCode) : { topicId: activeTopic.id, format }),
        format,
        updatedAt: new Date().toISOString(),
      }));
    }
  };

  // STAGE 2: Generate Research & Script
  const runStage2 = async (targetTopic = activeTopic, format = effectiveFormat) => {
    setStageError(null);
    setIsGeneratingScript(true);
    try {
      const pillar =
        workspace.pillars.find((p) => p.id === targetTopic.pillarId) ?? workspace.pillars[0];
      const script = await generateStage2Script({
        topic: targetTopic,
        pillarName: `Pillar ${pillar.code}: ${pillar.name}`,
        format,
        learnedHooks: workspace.learnedHooks,
        banList: workspace.banList,
      });

      upsertRun(targetTopic.id, (prev) => ({
        ...(prev ? invalidateDownstreamApproval(prev, targetTopic.topicCode) : { topicId: targetTopic.id, format }),
        format,
        stage2: script,
        updatedAt: new Date().toISOString(),
      }));
      setTopicStatus(targetTopic.id, 'scripting');
      return script;
    } catch (err) {
      setStageError(toErrorNotice(err, 'Stage 2 generation failed.'));
      throw err;
    } finally {
      setIsGeneratingScript(false);
    }
  };

  // STAGE 3A: Generate Storyboard
  const runStage3Storyboard = async (
    targetTopic = activeTopic,
    scriptOverride?: Stage2ScriptOutput,
  ) => {
    const script = scriptOverride ?? workspace.runs[targetTopic.id]?.stage2;
    if (!script) return null;
    setStageError(null);
    setIsGeneratingStoryboard(true);
    try {
      const storyboard = await generateStage3Storyboard({
        topic: targetTopic,
        script,
        learnedTemplates: workspace.learnedTemplates,
      });
      upsertRun(targetTopic.id, (prev) => ({
        ...(prev ?? {
          topicId: targetTopic.id,
          format: script.format,
          updatedAt: new Date().toISOString(),
        }),
        stage3: storyboard,
        stage4: buildStage4FromStoryboard(targetTopic.topicCode, storyboard, prev?.stage4),
        updatedAt: new Date().toISOString(),
      }));
      setTopicStatus(targetTopic.id, 'storyboard');
      return storyboard;
    } catch (err) {
      setStageError(toErrorNotice(err, 'Stage 3 storyboard generation failed.'));
      throw err;
    } finally {
      setIsGeneratingStoryboard(false);
    }
  };

  // STAGE 3B: Run Critic Verification Gate
  const runStage3Critic = async (
    targetTopic = activeTopic,
    storyboardOverride?: Stage3StoryboardOutput,
  ) => {
    const currentRun = workspace.runs[targetTopic.id];
    const sb = storyboardOverride ?? currentRun?.stage3;
    if (!sb) return null;

    setStageError(null);
    setIsRunningCritic(true);
    try {
      const res = await runStage3CriticGate({
        topic: targetTopic,
        scenes: sb.scenes,
        format: currentRun?.format ?? effectiveFormat,
        banList: workspace.banList,
      });
      const updatedStoryboard: Stage3StoryboardOutput = {
        ...sb,
        scenes: res.refinedScenes,
        criticFlags: res.criticFlags.map((f) => ({ ...f, resolved: true })),
        verificationStatus: 'approved',
      };
      upsertRun(targetTopic.id, (prev) => ({
        ...(prev ?? {
          topicId: targetTopic.id,
          format: effectiveFormat,
          updatedAt: new Date().toISOString(),
        }),
        stage3: updatedStoryboard,
        stage4: buildStage4FromStoryboard(targetTopic.topicCode, updatedStoryboard, prev?.stage4),
        updatedAt: new Date().toISOString(),
      }));
      return updatedStoryboard;
    } catch (err) {
      setStageError(toErrorNotice(err, 'Critic Gate failed.'));
      throw err;
    } finally {
      setIsRunningCritic(false);
    }
  };

  // STAGE 4: Gemini TTS Voiceover
  const runStage4Tts = async (
    voice: AudioDirection['voiceName'],
    targetTopic = activeTopic,
    scenesOverride?: Stage3StoryboardOutput['scenes'],
  ) => {
    const run = workspace.runs[targetTopic.id];
    const scenes = scenesOverride ?? run?.stage3?.scenes ?? [];
    const combinedText = scenes.map((s) => s.voiceover).join(' ');
    if (!combinedText.trim()) return;

    setStageError(null);
    setIsGeneratingTts(true);
    try {
      const res = await generateStage4Voiceover({
        text: combinedText,
        voice,
        style: run?.stage4?.audioDirection.voicePersona,
        topicCode: targetTopic.topicCode,
      });

      upsertRun(targetTopic.id, (prev) => {
        const baseStage4 =
          prev?.stage4 ??
          buildStage4FromStoryboard(
            targetTopic.topicCode,
            prev?.stage3 ?? {
              generatedAt: new Date().toISOString(),
              verificationStatus: 'approved',
              scenes,
              criticFlags: [],
            },
          );
        return {
          ...(prev ?? {
            topicId: targetTopic.id,
            format: effectiveFormat,
            updatedAt: new Date().toISOString(),
          }),
          stage4: {
            ...baseStage4,
            masterRender: undefined,
            youtubeUnlistedVerified: false,
            manifest: { ...baseStage4.manifest, youtube_unlisted_verified: false },
            ttsAudioBase64: res.audioBase64,
            ttsMimeType: res.mimeType,
            ttsGeneratedAt: res.generatedAt,
            ttsProvider: res.provider,
          },
          updatedAt: new Date().toISOString(),
        };
      });
      setTopicStatus(targetTopic.id, 'producing');
    } catch (err) {
      setStageError(toErrorNotice(err, 'Voiceover synthesis failed.'));
      throw err;
    } finally {
      setIsGeneratingTts(false);
    }
  };

  // STAGE 5A: Generate Multi-Platform Publishing Package
  const runStage5Package = async (
    targetTopic = activeTopic,
    scriptOverride?: Stage2ScriptOutput,
  ) => {
    const script = scriptOverride ?? workspace.runs[targetTopic.id]?.stage2;
    if (!script) return null;

    setStageError(null);
    setIsGeneratingPackage(true);
    try {
      const pillar =
        workspace.pillars.find((p) => p.id === targetTopic.pillarId) ?? workspace.pillars[0];
      const res = await generateStage5PublishPackage({
        topic: targetTopic,
        pillarName: `Pillar ${pillar.code}: ${pillar.name}`,
        script,
      });

      const defaultTelemetry: PlatformTelemetryRow[] = [
        {
          platform: 'TikTok',
          views48h: 0,
          holdRate3sPct: 0,
          passRate5sPct: 0,
          avgViewedPct: 0,
          saves: 0,
          shares: 0,
          likes: 0,
          topCommentTheme: 'Awaiting 48h post-publish comments',
        },
        {
          platform: 'IG Reels',
          views48h: 0,
          holdRate3sPct: 0,
          passRate5sPct: 0,
          avgViewedPct: 0,
          saves: 0,
          shares: 0,
          likes: 0,
          topCommentTheme: 'Awaiting 48h post-publish comments',
        },
        {
          platform: 'YT Shorts',
          views48h: 0,
          holdRate3sPct: 0,
          passRate5sPct: 0,
          avgViewedPct: 0,
          saves: null,
          shares: 0,
          likes: 0,
          topCommentTheme: 'Awaiting 48h post-publish comments',
        },
        {
          platform: 'FB Reels',
          views48h: 0,
          holdRate3sPct: 0,
          passRate5sPct: 0,
          avgViewedPct: 0,
          saves: 0,
          shares: 0,
          likes: 0,
          topCommentTheme: 'Awaiting 48h post-publish comments',
        },
      ];

      upsertRun(targetTopic.id, (prev) => ({
        ...(prev ?? {
          topicId: targetTopic.id,
          format: script.format,
          updatedAt: new Date().toISOString(),
        }),
        stage5: {
          generatedAt: res.generatedAt,
          package: res.package,
          telemetry: prev?.stage5?.telemetry ?? defaultTelemetry,
          feedbackActions: prev?.stage5?.feedbackActions ?? [],
          receipts: prev?.stage5?.receipts,
        },
        updatedAt: new Date().toISOString(),
      }));
      return res.package;
    } catch (err) {
      setStageError(toErrorNotice(err, 'Publishing package generation failed.'));
      throw err;
    } finally {
      setIsGeneratingPackage(false);
    }
  };

  // STAGE 5C: Analyze Telemetry with AI Monitor
  const handleAnalyzeTelemetry = async () => {
    const telemetry = activeRun?.stage5?.telemetry;
    if (!telemetry) return;
    setStageError(null);
    setIsGeneratingFeedback(true);
    try {
      const candidates = workspace.topics
        .filter((t) => !t.archived && t.status === 'queued' && t.id !== activeTopic.id)
        .map((t) => ({ id: t.id, title: t.title, learningPearl: t.learningPearl }));
      const res = await generateStage5Feedback({
        topic: activeTopic,
        telemetry,
        candidateTopics: candidates,
      });

      upsertRun(activeTopic.id, (prev) => {
        if (!prev?.stage5) {
          return prev ?? { topicId: activeTopic.id, format: effectiveFormat, updatedAt: new Date().toISOString() };
        }
        return {
          ...prev,
          stage5: {
            ...prev.stage5,
            feedbackActions: res.feedbackActions,
          },
          updatedAt: new Date().toISOString(),
        };
      });
    } catch (err) {
      setStageError(toErrorNotice(err, 'Telemetry analysis failed.'));
    } finally {
      setIsGeneratingFeedback(false);
    }
  };

  // FULL PIPELINE AUTOPILOT (Stages 2 -> 3A -> 3B -> 4 -> 5A)
  const handleRunFullPipeline = async () => {
    if (isAutopilotRunning) return;
    // If currently on the already-published sample Topic 13 from Stage 1, pull the next queued topic automatically
    const targetTopic =
      workspace.activeStage === 1 && activeTopic.status === 'published'
        ? getNextQueuedTopic(workspace.topics) ?? activeTopic
        : activeTopic;

    const targetFormat: VideoFormat = workspace.runs[targetTopic.id]?.format ?? selectedFormat;

    setWorkspace((prev) => ({
      ...prev,
      activeTopicId: targetTopic.id,
      activeStage: 2,
    }));

    setIsAutopilotRunning(true);
    setStageError(null);
    try {
      setAutopilotLabel(`Stage 2/5 · Scripting #${targetTopic.topicCode}`);
      const script = await runStage2(targetTopic, targetFormat);

      setWorkspace((prev) => ({ ...prev, activeStage: 3 }));
      setAutopilotLabel(`Stage 3/5 · Storyboarding #${targetTopic.topicCode}`);
      const storyboard = await runStage3Storyboard(targetTopic, script);
      if (!storyboard) return;

      setAutopilotLabel(`Stage 3/5 · Critic Verification Gate`);
      const refined = await runStage3Critic(targetTopic, storyboard);

      setWorkspace((prev) => ({ ...prev, activeStage: 4 }));
      setAutopilotLabel(`Stage 4/5 · Synthesizing Voiceover`);
      await runStage4Tts('Kore', targetTopic, refined?.scenes ?? storyboard.scenes);

      setWorkspace((prev) => ({ ...prev, activeStage: 5 }));
      setAutopilotLabel(`Stage 5/5 · Compiling Cross-Platform Package`);
      await runStage5Package(targetTopic, script);

      setAutopilotLabel('');
    } catch {
      setAutopilotLabel('');
    } finally {
      setIsAutopilotRunning(false);
    }
  };

  // Desktop Workspace Export & Import
  const handleExportWorkspace = () => {
    const blob = new Blob([JSON.stringify(workspace, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `mustangmation-pipeline-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    pushToast('Exported studio workspace JSON.', 'success');
  };

  const handleImportWorkspace = (file: File) => {
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const parsed = JSON.parse(String(reader.result)) as Partial<PipelineWorkspaceState>;
        if (!Array.isArray(parsed.topics) || !parsed.topics.length) {
          setImportNotice({ message: 'Imported file is not a valid Mustangmation Studio project bundle.' });
          return;
        }
        // Check now with the server's rules, so a bundle the server would refuse is reported here instead of
        // failing every autosave afterwards.
        // Loaded on demand: the schema library is only needed for imports, not on every page load.
        const { parseWorkspacePayload } = await import('./utils/workspaceSchema');
        const checked = parseWorkspacePayload({ ...createDefaultWorkspace(), ...parsed });
        if (!checked.ok) {
          setImportNotice({ message: `This bundle was not imported because it does not match the studio format. ${checked.problems.join('; ')}` });
          return;
        }
        setWorkspace(checked.workspace);
        setImportNotice(null);
        pushToast('Imported studio workspace bundle.', 'success');
      } catch {
        setImportNotice({ message: 'Could not import this file. Check that it is a JSON bundle exported from the studio.' });
      }
    };
    reader.readAsText(file);
  };

  const buildEmptyTelemetry = (): PlatformTelemetryRow[] => [
    {
      platform: 'TikTok',
      views48h: 0,
      holdRate3sPct: 0,
      passRate5sPct: 0,
      avgViewedPct: 0,
      saves: 0,
      shares: 0,
      likes: 0,
      topCommentTheme: 'Awaiting 48h post-publish comments',
      simulated: false,
    },
    {
      platform: 'IG Reels',
      views48h: 0,
      holdRate3sPct: 0,
      passRate5sPct: 0,
      avgViewedPct: 0,
      saves: 0,
      shares: 0,
      likes: 0,
      topCommentTheme: 'Awaiting 48h post-publish comments',
      simulated: false,
    },
    {
      platform: 'YT Shorts',
      views48h: 0,
      holdRate3sPct: 0,
      passRate5sPct: 0,
      avgViewedPct: 0,
      saves: null,
      shares: 0,
      likes: 0,
      topCommentTheme: 'Awaiting 48h post-publish comments',
      simulated: false,
    },
    {
      platform: 'FB Reels',
      views48h: 0,
      holdRate3sPct: 0,
      passRate5sPct: 0,
      avgViewedPct: 0,
      saves: 0,
      shares: 0,
      likes: 0,
      topCommentTheme: 'Awaiting 48h post-publish comments',
      simulated: false,
    },
  ];

  const buildManualStage5 = (title: string, pearl: string) => ({
    generatedAt: new Date().toISOString(),
    package: {
      tiktok: {
        caption: `${title} — ${pearl}`,
        pinnedComment: 'Which part surprised you most? Drop your take below.',
      },
      youtubeShorts: {
        title,
        description: pearl,
        relatedVideoLink: 'Playlist: Mustangmation Shorts',
      },
      instagramReels: {
        caption: `${title}. ${pearl} Send this to a friend who needs to see it.`,
        coverFrameSpec: 'Centered 1:1 crop from opening hook frame.',
      },
      facebookReels: {
        caption: `${title} — ${pearl}`,
        fastTrackSlotDay: Math.min(30, (workspace.monetization.fbReelsPosted30d || 0) + 1),
      },
    },
    telemetry: buildEmptyTelemetry(),
    feedbackActions: [],
  });

  const handleExternalUploadComplete = (result: ExternalUploadCompletion) => {
    setWorkspace((prev) => {
      const nextTopics = result.newTopic
        ? [
            {
              id: result.newTopic.id,
              topicCode: result.newTopic.topicCode,
              pillarId: result.newTopic.pillarId,
              title: result.newTopic.title,
              learningPearl: result.newTopic.learningPearl,
              status: 'producing' as const,
              priority: Math.max(...prev.topics.map((t) => t.priority), 0) + 1,
            },
            ...prev.topics,
          ]
        : prev.topics.map((t) =>
            t.id === result.topicId && t.status === 'queued'
              ? { ...t, status: 'producing' as const }
              : t,
          );

      const targetTopic = nextTopics.find((t) => t.id === result.topicId);
      const existingRun = prev.runs[result.topicId];
      const stage4 = buildStage4ForExternalUpload(
        result.topicCode,
        result.masterRender,
        existingRun?.stage4,
      );
      const stage5 =
        existingRun?.stage5 ??
        (result.initTelemetry
          ? buildManualStage5(
              targetTopic?.title ?? `Video #${result.topicCode}`,
              targetTopic?.learningPearl ?? 'Externally produced video.',
            )
          : undefined);

      const nextRun: ProductionRun = {
        ...existingRun,
        topicId: result.topicId,
        format: result.detectedFormat,
        origin: existingRun?.stage2 || existingRun?.stage3 ? existingRun.origin ?? 'pipeline' : 'external',
        externalSourceTool: result.sourceTool ?? existingRun?.externalSourceTool,
        stage4,
        stage5,
        updatedAt: new Date().toISOString(),
      };

      return {
        ...prev,
        topics: nextTopics,
        activeTopicId: result.topicId,
        runs: {
          ...prev.runs,
          [result.topicId]: nextRun,
        },
      };
    });

    const passed = result.masterRender.report.passedAllHardChecks;
    const passedCount = result.masterRender.report.qaChecks.filter((c) => c.passed).length;
    const totalCount = result.masterRender.report.qaChecks.length;
    pushToast(
      passed
        ? `Uploaded #${result.topicCode} — passed ${passedCount}/${totalCount} FFprobe QA checks.`
        : `Uploaded #${result.topicCode} — ${passedCount}/${totalCount} FFprobe checks passed. Open Stage 4 to review.`,
      'success',
    );
  };

  const handleUpdateTopicTelemetry = (topicId: number, telemetry: PlatformTelemetryRow[]) => {
    upsertRun(topicId, (prev) => {
      if (!prev?.stage5) {
        return (
          prev ?? {
            topicId,
            format: effectiveFormat,
            updatedAt: new Date().toISOString(),
          }
        );
      }
      return {
        ...prev,
        stage5: {
          ...prev.stage5,
          telemetry,
        },
        updatedAt: new Date().toISOString(),
      };
    });
  };

  const handleRecordTopicReceipts = (topicId: number, receipts: PublishReceipt[]) => {
    if (receipts.length === 0) return;
    upsertRun(topicId, (prev) => {
      if (!prev?.stage5) {
        return (
          prev ?? {
            topicId,
            format: effectiveFormat,
            updatedAt: new Date().toISOString(),
          }
        );
      }
      const existing = prev.stage5.receipts ?? [];
      const merged = [...receipts, ...existing].slice(0, 64);
      return {
        ...prev,
        stage5: {
          ...prev.stage5,
          receipts: merged,
        },
        updatedAt: new Date().toISOString(),
      };
    });
  };

  const hasActiveWork =
    isAutopilotRunning ||
    isGeneratingScript ||
    isGeneratingStoryboard ||
    isRunningCritic ||
    isGeneratingTts ||
    isGeneratingPackage ||
    isGeneratingFeedback;

  if (!serverHydrated) {
    return (
      <main className="min-h-screen bg-[var(--color-background)] p-8 text-[var(--color-on-surface)]">
        Loading workspace…
      </main>
    );
  }

  if (adminOpen) {
    return (
      <AdminPanel
        initialSection={adminSection}
        onClose={() => setAdminOpen(false)}
        onSignOut={onSignOut}
        onSettingsUpdated={setSettings}
        workspace={workspace}
        onUpdateWorkspace={setWorkspace}
        syncNotice={syncNotice}
      />
    );
  }

  return (
    <div className="min-h-screen bg-[var(--color-background)] text-[var(--color-on-surface)] flex">
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>

      <Sidebar
        activeStage={workspace.activeStage}
        onSelectStage={handleSelectStage}
        activeTopic={activeTopic}
        activeRun={activeRun}
        totalTopics={activeTopics.length}
        publishedCount={publishedCount}
        generatedCount={generatedCount}
        onExportWorkspace={handleExportWorkspace}
        onImportWorkspace={handleImportWorkspace}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      <div className="flex-1 min-w-0 flex flex-col">
        <TopBar
          activeStage={workspace.activeStage}
          activeTopic={activeTopic}
          isAutopilotRunning={isAutopilotRunning}
          hasActiveWork={hasActiveWork}
          autopilotLabel={autopilotLabel}
          onRunAutopilot={() => void handleRunFullPipeline()}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          onOpenAdmin={() => openAdmin('overview')}
          onSignOut={async () => {
            try {
              await onSignOut();
            } catch (error) {
              setImportNotice(toErrorNotice(error, 'Sign out failed. Try again.'));
            }
          }}
        />

        <main id="main-content" className="flex-1 w-full max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 py-8">
          {syncNotice && (
            <div role="status" className="ember-alert ember-alert-warning mb-6">
              <Info className="size-4 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <p className="break-words">{syncNotice}</p>
                <ErrorReference correlationId={syncReference} className="mt-1" />
              </div>
            </div>
          )}
          {importNotice && (
            <div role="alert" className="ember-alert ember-alert-error mb-6 justify-between">
              <div className="flex items-start gap-3 min-w-0">
                <AlertTriangle className="size-4 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <p className="break-words">{importNotice.message}</p>
                  <ErrorReference correlationId={importNotice.correlationId} className="mt-1" />
                </div>
              </div>
              <button
                type="button"
                onClick={() => setImportNotice(null)}
                className="btn btn-outline btn-sm shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}
          {workspace.activeStage === 1 && (
            <Stage1TopicList
              topics={workspace.topics}
              pillars={workspace.pillars}
              runs={workspace.runs}
              activeTopicId={activeTopic.id}
              onSelectTopic={handleSelectTopic}
              onPromoteTopic={handlePromoteTopic}
              onAddTopic={handleAddTopic}
              onPullNextQueued={handlePullNextQueued}
              onOpenTaxonomyAdmin={() => openAdmin('pillars-topics')}
            />
          )}

          {workspace.activeStage === 2 && (
            <Stage2ScriptWriter
              topic={activeTopic}
              pillar={activePillar}
              run={activeRun}
              format={effectiveFormat}
              onChangeFormat={handleChangeFormat}
              learnedHooks={workspace.learnedHooks}
              banList={workspace.banList}
              isGenerating={isGeneratingScript}
              error={stageError}
              onGenerateScript={() => void runStage2().catch(() => {})}
              onUpdateScript={(script) =>
                upsertRun(activeTopic.id, (prev) => ({
                  ...(prev ? invalidateDownstreamApproval(prev, activeTopic.topicCode) : {
                    topicId: activeTopic.id,
                    format: script.format,
                  }),
                  stage2: script,
                  updatedAt: new Date().toISOString(),
                }))
              }
              onProceedToStage3={() => handleSelectStage(3)}
            />
          )}

          {workspace.activeStage === 3 && (
            <Stage3Animator
              sceneClipProvider={settings?.routing.sceneClips}
              topic={activeTopic}
              run={activeRun}
              learnedTemplates={workspace.learnedTemplates}
              isGeneratingStoryboard={isGeneratingStoryboard}
              isRunningCritic={isRunningCritic}
              error={stageError}
              onGenerateStoryboard={() => void runStage3Storyboard().catch(() => {})}
              onRunCriticGate={() => void runStage3Critic().catch(() => {})}
              onApproveStoryboard={() => {
                if (!activeRun?.stage3) return;
                const approved: Stage3StoryboardOutput = {
                  ...activeRun.stage3,
                  verificationStatus: 'approved',
                  criticFlags: activeRun.stage3.criticFlags.map((f) => ({ ...f, resolved: true })),
                };
                upsertRun(activeTopic.id, (prev) => ({
                  ...(prev ?? {
                    topicId: activeTopic.id,
                    format: effectiveFormat,
                    updatedAt: new Date().toISOString(),
                  }),
                  stage3: approved,
                  stage4: prev?.stage4 ?? buildStage4FromStoryboard(activeTopic.topicCode, approved),
                  updatedAt: new Date().toISOString(),
                }));
              }}
              onUpdateStoryboard={(storyboard) =>
                upsertRun(activeTopic.id, (prev) => ({
                  ...(prev ?? {
                    topicId: activeTopic.id,
                    format: effectiveFormat,
                    updatedAt: new Date().toISOString(),
                  }),
                  stage3: storyboard,
                  stage4: buildStage4FromStoryboard(activeTopic.topicCode, storyboard, prev?.stage4),
                  updatedAt: new Date().toISOString(),
                }))
              }
              onProceedToStage4={() => handleSelectStage(4)}
            />
          )}

          {workspace.activeStage === 4 && (
            <Stage4VideoProducer
              key={activeTopic.id}
              topic={activeTopic}
              run={activeRun}
              banList={workspace.banList}
              voiceProvider={settings?.routing.voiceover}
              captionProvider={settings?.routing.captions}
              isGeneratingTts={isGeneratingTts}
              error={stageError}
              onGenerateVoiceover={(voice) => void runStage4Tts(voice).catch(() => {})}
              onUpdateStage4={(stage4, expectedStoryboard) =>
                upsertRun(activeTopic.id, (prev) => expectedStoryboard && prev && prev.stage3 !== expectedStoryboard ? prev : ({
                  ...(prev ?? {
                    topicId: activeTopic.id,
                    format: effectiveFormat,
                    updatedAt: new Date().toISOString(),
                  }),
                  stage4,
                  updatedAt: new Date().toISOString(),
                }))
              }
              onRegenerateFailedRun={() => void handleRunFullPipeline()}
              onProceedToStage5={() => handleSelectStage(5)}
              onOpenExternalUpload={() => setStage4UploadOpen(true)}
            />
          )}

          {workspace.activeStage === 5 && (
            <Stage5PublisherMonitor
              topic={activeTopic}
              run={activeRun}
              monetization={workspace.monetization}
              platformReadiness={settings?.platformReadiness}
              onUpdateMonetization={(monetization) =>
                setWorkspace((prev) => ({ ...prev, monetization }))
              }
              isGeneratingPackage={isGeneratingPackage}
              isGeneratingFeedback={isGeneratingFeedback}
              error={stageError}
              onGeneratePackage={() => void runStage5Package().catch(() => {})}
              onInitializeManualStage5={() => {
                upsertRun(activeTopic.id, (prev) => ({
                  ...(prev ?? {
                    topicId: activeTopic.id,
                    format: effectiveFormat,
                    origin: 'external',
                  }),
                  stage5: prev?.stage5 ?? buildManualStage5(activeTopic.title, activeTopic.learningPearl),
                  updatedAt: new Date().toISOString(),
                }));
                pushToast(`Initialized 48h analytics for #${activeTopic.topicCode}.`, 'success');
              }}
              onUpdateTelemetry={(telemetry) => handleUpdateTopicTelemetry(activeTopic.id, telemetry)}
              onAnalyzeTelemetry={() => void handleAnalyzeTelemetry()}
              onApplyFeedbackAction={(actionId) => {
                setWorkspace((prev) =>
                  applyFeedbackActionToWorkspace(prev, activeTopic.id, actionId),
                );
                pushToast('Applied feedback action to studio pipeline.', 'success');
              }}
              onApplyAllFeedback={() => {
                setWorkspace((prev) => {
                  const actions = prev.runs[activeTopic.id]?.stage5?.feedbackActions ?? [];
                  return actions.reduce(
                    (acc, act) => applyFeedbackActionToWorkspace(acc, activeTopic.id, act.id),
                    prev,
                  );
                });
                pushToast('Applied all pending feedback actions.', 'success');
              }}
              onRecordReceipts={(receipts) => handleRecordTopicReceipts(activeTopic.id, receipts)}
              onOpenPublishingAdmin={() => openAdmin('publishing')}
              canMarkPublished={canRecordPublication(activeRun, workspace.banList)}
              onMarkPublished={() => {
                if (!activeRun?.stage5 || !canRecordPublication(activeRun, workspace.banList)) return;
                const stage5 = activeRun.stage5;
                upsertRun(activeTopic.id, (previous) => ({
                  ...activeRun,
                  ...previous,
                  stage5: { ...(previous?.stage5 ?? stage5), publishedAt: new Date().toISOString() },
                  updatedAt: new Date().toISOString(),
                }));
                setTopicStatus(activeTopic.id, 'published');
                pushToast(`Marked Topic #${activeTopic.topicCode} as published.`, 'success');
              }}
            />
          )}

          {workspace.activeStage === 'catalogue' && (
            <VideoCatalogue
              topics={workspace.topics}
              pillars={workspace.pillars}
              runs={workspace.runs}
              monetization={workspace.monetization}
              banList={workspace.banList}
              platformReadiness={settings?.platformReadiness}
              onUpdateMonetization={(monetization) =>
                setWorkspace((prev) => ({ ...prev, monetization }))
              }
              onUpdateTopicTelemetry={handleUpdateTopicTelemetry}
              onRecordTopicReceipts={handleRecordTopicReceipts}
              onOpenPublishingAdmin={() => openAdmin('publishing')}
              onUploadExternalVideo={handleExternalUploadComplete}
              onOpenTopicInStage={(topicId, stage) => handleOpenTopicInStage(topicId, stage)}
              onOpenQueue={() => handleSelectStage(1)}
              onPullNextQueued={handlePullNextQueued}
            />
          )}

          {workspace.activeStage === 'playbook' && (
            <PlaybookRulesView
              banList={workspace.banList}
              onUpdateBanList={(banList) => setWorkspace((prev) => ({ ...prev, banList }))}
              hypotheses={workspace.abHypotheses}
              onUpdateHypotheses={(abHypotheses) =>
                setWorkspace((prev) => ({ ...prev, abHypotheses }))
              }
            />
          )}
        </main>
      </div>

      <UploadVideoModal
        open={stage4UploadOpen}
        topics={workspace.topics}
        pillars={workspace.pillars}
        defaultMode="existing"
        defaultTopicId={activeTopic.id}
        onComplete={handleExternalUploadComplete}
        onClose={() => setStage4UploadOpen(false)}
      />
    </div>
  );
}
