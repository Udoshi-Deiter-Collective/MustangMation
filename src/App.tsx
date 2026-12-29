import type { EditReturn } from './utils/editReturn';
import { qaEvidence } from './utils/fileQaView';
import { draftPosts } from './utils/platformCopy';
import { productionProgress, productionQueue } from './campaign/productionQueue';
import { advertisingBrief } from './campaign/direction';
import CampaignStudio from './campaign/CampaignStudio';
import { productionBrief, linkedMasters, prepareMaster } from './campaign/bridge';
import type { Production } from './campaign/studio';
import {impactFor} from './utils/artDirection';
import {runVideoStyle} from './utils/productionRun';
import {defaultStyleOf} from './data/visualStyles';
import type { PublishPlatformId } from './types/admin';
import { prepareReferences, type ReferenceDraft } from './utils/scriptReferences';
import { videoRouteProvider } from './utils/wholeVideo';
import { useEffect, useMemo, useLayoutEffect, useRef, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { AlertTriangle, Info } from 'lucide-react';
import type {
  AudioDirection,
  Stage4ProducerOutput,
  PipelineStage,
  PipelineWorkspaceState,
  PlatformTelemetryRow,
  ProductionRun,
  PublishReceipt,
  Stage2ScriptOutput,
  Stage3StoryboardOutput,
  StoryboardScene,
  TopicItem,
  TopicStatus,
  VideoFormat,
} from './types/pipeline';
import {
  applyFeedbackActionToWorkspace,
  getNextQueuedTopic,
  reorderTopicsByBump,
} from './utils/feedbackEngine';
import {
  deleteTopicArtifactsOnServer,
  generateStage2Script,
  generateStage3Storyboard,
  generateStage5Feedback,
  generateStage5PublishPackage,
  fetchWorkspaceExport,
  importWorkspaceOnServer,
  reserveWorkspaceId,
  runStage3CriticGate,
  fetchArtifactBase64,
} from './utils/apiClient';
import { submitJobApi } from './utils/jobsApi';
import { jobsStore } from './utils/jobsStore';
import { announcementText } from './utils/jobFormat';
import { saveBeforePaying } from './utils/saveBeforePaying';
import { newIdempotencyKey } from './utils/studioRequest';
import { useControlJob, useJobs, useJobTransitions } from './hooks/useJobs';
import { useSchedule } from './hooks/useSchedule';
import { useTopicProvenance } from './hooks/useTopicProvenance';
import { useVisualStyles } from './hooks/useVisualStyles';
import type { VisualStyleSnapshot } from './types/visualStyle';
import type { PublicationScheduleSlot } from './types/calendar';
import { classifyScheduleSlot } from './utils/timelinessMetrics';
import { createInFlightLock, VOICEOVER_IN_FLIGHT } from './utils/inFlightLock';
import type { ClaimsDecision } from './types/provenance';
import { approveStageApi, decideClaimsApi } from './utils/provenanceApi';
import {
  buildStage4ForExternalUpload,
  buildStage4FromStoryboard,
  canRecordPublication,
  invalidateDownstreamApproval,
  attachVoiceoverAudio,
  masterPublishState,
  recordMasterRender,
  recordVoiceoverTake,
} from './utils/productionRun';
import { patchStatCitations } from './utils/citations';
import { findCitations, findCitationsMessage, type FindCitationsMode } from './utils/citationsApi';
import { CREDENTIALS, type CredentialId } from './types/admin';
import type { SettingsSummary } from './types/auth';
import type { CommitTopicImportResponse } from './types/topicImport';
import { useSessionUser } from './components/SessionUserContext';
import { AccessDenied } from './components/AccessDenied';
import { AccountSettings, type AccountSectionId } from './components/AccountSettings';
import {
  addTopic as addTaxonomyTopic,
  archiveTopics as archiveTaxonomyTopics,
  deleteTopics as deleteTaxonomyTopics,
} from './utils/taxonomy';
import { studioRequest } from './utils/studioRequest';
import { pushToast } from './utils/toast';
import { FOCUS_REQUEST_TTL_MS, focusStageHeadingWhenReady, labelStageHeading, stageDocumentTitle } from './utils/stageFocus';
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
import { AnalyticsView } from './components/AnalyticsView';
import { ScheduleCalendarView } from './components/ScheduleCalendarView';
import { ScheduleSlotDialog } from './components/ScheduleSlotDialog';
import { UploadVideoModal, type ExternalUploadCompletion } from './components/UploadVideoModal';
import { DeleteTopicDialog } from './components/DeleteTopicDialog';
import { PlaybookRulesView } from './components/PlaybookRulesView';
import { StudioHomeView } from './components/StudioHomeView';
import { ConflictDraftsPanel } from './components/ConflictDraftsPanel';
import {
  AutopilotPlanPanel,
  type AutopilotRunState,
  type AutopilotStepStatus,
} from './components/AutopilotPlanPanel';
import {
  computeCriticSceneDiffs,
  type AppliedCriticReceipt,
  type PendingCriticProposal,
} from './components/CriticDiffReview';
import { ImportConfirmDialog } from './components/ImportConfirmDialog';
import { OnboardingModal } from './components/OnboardingModal';
import { hasSeenOnboarding, markOnboardingSeen } from './utils/onboarding';
import { useWorkspaceSync } from './hooks/useWorkspaceSync';
import type { SyncState, WorkspaceSync } from './utils/workspaceSync';
import { emptyTelemetry } from './utils/telemetryRows';
import type { ViewState } from './types/storage';

interface StudioWorkspaceProps {
  workspace: PipelineWorkspaceState;
  setWorkspace: Dispatch<SetStateAction<PipelineWorkspaceState>>;
  syncState: SyncState;
  sync: WorkspaceSync;
  setView: (view: Partial<ViewState>) => void;
  onSignOut: () => Promise<void>;
  focusHeadingOnMount?: boolean;
}

function describeSyncNotice(syncState: SyncState): string | null {
  if (syncState.status === 'offline') {
    const kept = syncState.durable
      ? 'They are stored in this browser and sent automatically once the server is reachable, or the next time the studio is opened in this browser.'
      : 'This browser could not store them, so keep this tab open until they save.';
    return `Offline: ${syncState.pendingCount} change(s) waiting to save. ${kept}`;
  }
  if (syncState.lastError) return syncState.lastError.message;
  return null;
}

function StudioWorkspace({ workspace, setWorkspace, syncState, sync, setView, onSignOut, focusHeadingOnMount = false }: StudioWorkspaceProps) {
  const [advanced,setAdvanced] = useState(() => window.location.pathname === '/production' || new URLSearchParams(window.location.search).has('calendar_oauth'));
  const creativeReturn = useRef(window.location.hash || '#create');
  const switchWorkspace = (production: boolean) => {
    if (production && !advanced) creativeReturn.current = window.location.hash || '#create';
    window.history.pushState(null,'',production ? '/production' : '/studio' + creativeReturn.current);
    setAdvanced(production);
    window.scrollTo(0,0);
  };
  useEffect(() => {
    const pop = () => setAdvanced(window.location.pathname === '/production');
    window.addEventListener('popstate',pop);
    return () => window.removeEventListener('popstate',pop);
  },[]);
  const mainRef = useRef<HTMLElement | null>(null);
  const stageFirstRun = useRef(true);
  const [headingId, setHeadingId] = useState('stage-heading');
  // Focus follows a user-initiated stage change only (sidebar, handoff, open topic, autopilot start). A sync pull,
  // import or other background write that changes activeStage retitles the page but never moves focus.
  const stageFocusRequestedAt = useRef<number | null>(null);
  const requestStageFocus = () => {
    stageFocusRequestedAt.current = performance.now();
  };
  useEffect(() => {
    if (!advanced) return;
    document.title = stageDocumentTitle(workspace.activeStage);
    const requestedAt = stageFocusRequestedAt.current;
    stageFocusRequestedAt.current = null;
    const userInitiated = requestedAt !== null && performance.now() - requestedAt < FOCUS_REQUEST_TTL_MS;
    const frames = { request: (fn: () => void) => requestAnimationFrame(fn), cancel: (h: number) => cancelAnimationFrame(h) };
    const label = requestAnimationFrame(() => {
      const heading = labelStageHeading(mainRef.current);
      if (heading) setHeadingId(heading.id);
    });
    let cancelFocus: (() => void) | null = null;
    if (stageFirstRun.current) {
      stageFirstRun.current = false;
      // A reload moves no focus unless the user just signed in.
      if (focusHeadingOnMount || userInitiated) cancelFocus = focusStageHeadingWhenReady(() => mainRef.current, frames);
    } else if (userInitiated) {
      // The new stage's h1 may mount after async data, so retry for a bounded number of frames.
      cancelFocus = focusStageHeadingWhenReady(
        () => mainRef.current,
        frames,
        () => {
          const heading = labelStageHeading(mainRef.current);
          if (heading) setHeadingId(heading.id);
        },
      );
    }
    return () => {
      cancelAnimationFrame(label);
      cancelFocus?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspace.activeStage, workspace.activeTopicId, advanced]);
  const [adminOpen, setAdminOpen] = useState(false);
  const [adminSection, setAdminSection] = useState<AdminSectionId>('overview');
  const user = useSessionUser();
  const isAdmin = user.role === 'admin';
  const [accessDenied, setAccessDenied] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [accountSection, setAccountSection] = useState<AccountSectionId>('profile');
  const openAccount = (section: AccountSectionId = 'profile') => {
    setAccountSection(section);
    setAccountOpen(true);
  };
  const [pendingReauthReveal, setPendingReauthReveal] = useState<CredentialId | null>(null);
  const openAdmin = (targetSection: AdminSectionId = 'overview') => {
    // Editors may edit taxonomy only (D-13); everything else is the admin-required page (D-14).
    if (!isAdmin && targetSection !== 'pillars-topics') {
      setAccessDenied(true);
      return;
    }
    setAdminSection(targetSection);
    setAdminOpen(true);
  };
  // Authentik re-authentication return (D-19): allowlisted values only; the server still enforces the reauth marker.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const result = params.get('reauth');
    if (result === null) return;
    const section = params.get('section');
    const credential = params.get('credential');
    const sections: readonly AdminSectionId[] = ['overview', 'pillars-topics', 'ai-media', 'publishing', 'calendar', 'studio', 'users'];
    if (result === 'ok') {
      const validSection = sections.find((candidate) => candidate === section);
      const validCredential = (Object.keys(CREDENTIALS) as CredentialId[]).find((candidate) => candidate === credential);
      if (validSection && validCredential && isAdmin) {
        setPendingReauthReveal(validCredential);
        setAdminSection(validSection);
        setAdminOpen(true);
      }
    } else if (result === 'failed') {
      pushToast("We couldn't confirm it's you. Try again.", 'error');
    }
    window.history.replaceState(null, '', window.location.pathname);
  }, [isAdmin]);
  const schedule = useSchedule(true);
  const [quickScheduleTarget, setQuickScheduleTarget] = useState<{ topicId: number; slot?: PublicationScheduleSlot; platform?: PublishPlatformId } | null>(null);

  // Calendar OAuth return handler (?calendar_oauth=ok|denied|failed|expired|not_configured&provider=google|outlook)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const status = params.get('calendar_oauth');
    if (!status) return;
    const provider = params.get('provider') === 'outlook' ? 'Microsoft Outlook' : 'Google Calendar';
    const returnTo = params.get('returnTo');
    if (status === 'ok') {
      pushToast(`Connected ${provider} with two-way sync.`, 'success');
      void schedule.refresh();
    } else if (status === 'denied') {
      pushToast(`${provider} authorization was cancelled.`, 'default');
    } else if (status === 'not_configured') {
      pushToast(`${provider} OAuth is not configured yet in Admin → Calendar & Scheduling.`, 'error');
    } else if (status === 'expired') {
      pushToast(`${provider} connection link expired. Try connecting again.`, 'error');
    } else if (status === 'rate_limited') {
      pushToast('Too many calendar connection attempts. Wait a moment and try again.', 'error');
    } else {
      pushToast(`Could not connect ${provider}. Try again.`, 'error');
    }
    if (returnTo === 'admin' && isAdmin) {
      setAdminSection('calendar');
      setAdminOpen(true);
    } else {
      setView({ activeStage: 'calendar' });
      setWorkspace((prev) => ({ ...prev, activeStage: 'calendar' }));
    }
    window.history.replaceState(null, '', window.location.pathname);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAdmin]);

  const scheduleByTopic = useMemo(() => {
    const map: Record<number, PublicationScheduleSlot> = {};
    for (const slot of schedule.slots) {
      if (slot.status === 'cancelled') continue;
      // Prefer the primary topic slot, or earliest platform slot
      if (!map[slot.topicId] || (slot.platformId === null && map[slot.topicId].platformId !== null)) {
        map[slot.topicId] = slot;
      }
    }
    return map;
  }, [schedule.slots]);

  const { upcomingScheduleCount, overdueScheduleCount } = useMemo(() => {
    let upcoming = 0;
    let overdue = 0;
    const now = new Date();
    for (const slot of schedule.slots) {
      if (slot.status === 'cancelled' || slot.actualPublishedAt) continue;
      const { classification } = classifyScheduleSlot(slot, schedule.config, now);
      if (classification === 'overdue' || classification === 'blocked' || classification === 'failed') overdue += 1;
      else upcoming += 1;
    }
    return { upcomingScheduleCount: upcoming, overdueScheduleCount: overdue };
  }, [schedule.slots, schedule.config]);

  const [settings, setSettings] = useState<SettingsSummary | null>(null);
  useEffect(() => {
    if (adminOpen || accountOpen) return;
    let alive = true;
    void studioRequest<SettingsSummary>('/api/settings/summary').then((response) => {
      if (alive) setSettings(response);
    }).catch(() => {});
    void schedule.refresh();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adminOpen, accountOpen]);
  // Under Zernio every user connects their own account; the direct APIs are an admin's to set up.
  const openPublishingSetup = settings?.publishTransport === 'zernio'
    ? () => openAccount('zernio')
    : isAdmin ? () => openAdmin('publishing') : undefined;
  const [destinations,setDestinations] = useState<PublishPlatformId[]>([]);
  const [simpleUpload, setSimpleUpload] = useState(false);
  const [returnEdit, setReturnEdit] = useState<EditReturn>();
  const [registeringUpload, setRegisteringUpload] = useState<number>();
  useEffect(()=>{
    if(registeringUpload !== undefined && syncState.status==='ready') setRegisteringUpload(undefined);
  }, [registeringUpload, syncState.status]);
  const [simpleTopic, setSimpleTopic] = useState<number | null>(null);
  const [stage4UploadOpen, setStage4UploadOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<TopicItem | null>(null);
  const [onboardingOpen, setOnboardingOpen] = useState(() => window.location.pathname === '/production' && !hasSeenOnboarding());
  const closeOnboarding = () => {
    markOnboardingSeen();
    setOnboardingOpen(false);
  };

  // Loading & error states per stage
  const [references, setReferences] = useState<Record<number, ReferenceDraft>>({});
  const [isGeneratingScript, setIsGeneratingScript] = useState(false);
  const [isGeneratingStoryboard, setIsGeneratingStoryboard] = useState(false);
  const [isRunningCritic, setIsRunningCritic] = useState(false);
  const [isGeneratingPackage, setIsGeneratingPackage] = useState(false);
  const [isGeneratingFeedback, setIsGeneratingFeedback] = useState(false);

  const [isAutopilotRunning, setIsAutopilotRunning] = useState(false);
  const [autopilotLabel, setAutopilotLabel] = useState('');
  const [autopilotRun, setAutopilotRun] = useState<AutopilotRunState | null>(null);
  const [pendingCriticProposal, setPendingCriticProposal] = useState<PendingCriticProposal | null>(null);
  const [criticReceipt, setCriticReceipt] = useState<AppliedCriticReceipt | null>(null);
  const [stageError, setStageError] = useState<ErrorNotice | null>(null);
  const [selectedFormat, setSelectedFormat] = useState<VideoFormat>('crosspost-65s');
  const [scrollToStage2Style, setScrollToStage2Style] = useState(false);
  const styleLibrary = useVisualStyles();

  const syncNotice = describeSyncNotice(syncState);
  const syncReference = syncState.status === 'offline' ? undefined : syncState.lastError?.correlationId;
  // Import results show on every stage; stage errors only render inside stages 2–5.
  const [importNotice, setImportNotice] = useState<ErrorNotice | null>(null);
  const [pendingImport, setPendingImport] = useState<{
    fileName: string;
    parsed: Partial<PipelineWorkspaceState>;
    counts: { topics: number; pillars: number; runs: number };
  } | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  const [importError, setImportError] = useState<ErrorNotice | null>(null);

  const queue = useMemo(
    () => productionQueue(workspace.topics, workspace.runs, references, schedule.slots),
    [workspace.topics, workspace.runs, references, schedule.slots],
  );
  const activeTopics = useMemo(
    () => queue.filter((t) => !t.archived),
    [queue],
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
  const ttsJob = useControlJob({ topicId: activeTopic.id, kind: 'tts' });
  const isGeneratingTts = ttsJob !== null && (ttsJob.state === 'queued' || ttsJob.state === 'running');
  const jobsState = useJobs();
  const finishedJobCount = jobsState.recent.filter(
    (job) => job.topicId === activeTopic.id && job.state !== 'queued' && job.state !== 'running',
  ).length;
  const topicProvenance = useTopicProvenance(
    activeRun && activeTopic.id !== registeringUpload ? activeTopic.id : null,
    `${activeRun?.updatedAt ?? ''}|${syncState.lastSyncedAt ?? ''}|${finishedJobCount}`,
  );
  const [storyboardApproving, setStoryboardApproving] = useState(false);
  const [findingCitationsFor, setFindingCitationsFor] = useState<number | null>(null);
  const handleFindCitations = async (topicId: number, mode: FindCitationsMode) => {
    if (findingCitationsFor !== null) return;
    setFindingCitationsFor(topicId);
    try {
      // The server searches for the stats it has stored, so unsaved edits go first.
      await sync.flush();
      const result = await findCitations(topicId, mode);
      await sync.refresh();
      pushToast(findCitationsMessage(result), result.addedCount > 0 ? 'success' : 'default');
    } catch (err) {
      const notice = toErrorNotice(err, 'Could not search for sources.');
      pushToast(notice.message, 'error', { correlationId: notice.correlationId });
    } finally {
      setFindingCitationsFor(null);
    }
  };
  const [ttsSubmitLock] = useState(() => createInFlightLock<number>());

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

  /** Updates stage 4 only when the run already has one; never creates a run. */
  const patchStage4 = (topicId: number, updater: (stage4: Stage4ProducerOutput) => Stage4ProducerOutput) => {
    setWorkspace((prev) => {
      const run = prev.runs[topicId];
      if (!run?.stage4) return prev;
      const stage4 = updater(run.stage4);
      if (stage4 === run.stage4) return prev;
      return { ...prev, runs: { ...prev.runs, [topicId]: { ...run, stage4, updatedAt: new Date().toISOString() } } };
    });
  };

  const handleSelectTopic = (topicId: number, goToStage2 = false) => {
    setStageError(null);
    if (goToStage2) requestStageFocus();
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

  // Each stage opens at its top. Before paint and before the stage's own effects, so a jump to a section still wins.
  useLayoutEffect(() => {
    window.scrollTo(0, 0);
  }, [workspace.activeStage]);

  const handleSelectStage = (stage: PipelineStage) => {
    setSimpleTopic(null);
    setStageError(null);
    requestStageFocus();
    setWorkspace((prev) => ({ ...prev, activeStage: stage }));
  };

  const handleOpenTopicInStage = (topicId: number, stage: PipelineStage) => {
    setStageError(null);
    requestStageFocus();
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

  const handleAddTopic = async (input: { pillarId: number; title: string; learningPearl: string }) => {
    const { id } = await reserveWorkspaceId('topic');
    const next = { ...input, id, placement: 'top' as const, makeActive: true };
    // The sync engine applies the edit synchronously against its current workspace.
    let error: string | null = 'The workspace is still loading. Try again.';
    setWorkspace((prev) => {
      const updated = addTaxonomyTopic(prev, next);
      error = updated.ok ? null : updated.error;
      return updated.ok ? updated.workspace : prev;
    });
    return error;
  };

  const handleTopicsImported = async (result: CommitTopicImportResponse) => {
    await sync.refresh();
    if (result.firstTopicId !== undefined) {
      setView({ activeTopicId: result.firstTopicId });
    }
    const pillarDetail =
      result.createdPillars.length > 0
        ? ` (${result.createdPillars.length} new ${result.createdPillars.length === 1 ? 'pillar' : 'pillars'})`
        : '';
    pushToast(
      `Imported ${result.createdTopics.length} ${result.createdTopics.length === 1 ? 'topic' : 'topics'}${pillarDetail} into the production queue.`,
      'success',
    );
  };

  const handleConfirmDeleteTopic = async (
    topic: TopicItem,
    opts: { deleteDiskFiles: boolean },
  ) => {
    const check = deleteTaxonomyTopics(workspace, [topic.id]);
    if (!check.ok) {
      throw new Error(check.error);
    }

    const wasActiveInProductionStage =
      topic.id === activeTopic.id &&
      (workspace.activeStage === 2 ||
        workspace.activeStage === 3 ||
        workspace.activeStage === 4 ||
        workspace.activeStage === 5);

    setWorkspace((prev) => {
      const applied = deleteTaxonomyTopics(prev, [topic.id]);
      if (!applied.ok) return prev;
      return wasActiveInProductionStage
        ? { ...applied.workspace, activeStage: 1 }
        : applied.workspace;
    });

    setReferences((prev) => {
      if (!(topic.id in prev)) return prev;
      const next = { ...prev };
      delete next[topic.id];
      return next;
    });
    if (pendingCriticProposal?.topicId === topic.id) setPendingCriticProposal(null);
    if (criticReceipt?.topicId === topic.id) setCriticReceipt(null);
    if (topic.id === activeTopic.id) setStageError(null);

    const topicScheduleSlots = schedule.slots.filter(
      (slot) => slot.topicId === topic.id && slot.status !== 'cancelled',
    );
    if (topicScheduleSlots.length > 0) {
      await Promise.allSettled(topicScheduleSlots.map((slot) => schedule.removeSlot(slot.id)));
    }

    let removedFiles = 0;
    let diskCleanupFailed = false;
    if (isAdmin && opts.deleteDiskFiles) {
      try {
        const cleanup = await deleteTopicArtifactsOnServer(topic.topicCode);
        removedFiles = cleanup.removedFiles;
      } catch {
        diskCleanupFailed = true;
      }
    }

    const mediaNote =
      removedFiles > 0
        ? ` and removed ${removedFiles} media ${removedFiles === 1 ? 'file' : 'files'} from disk`
        : '';
    const warnNote = diskCleanupFailed ? ' (disk cleanup failed)' : '';
    pushToast(
      `Deleted Topic #${topic.topicCode} · ${topic.title}${mediaNote}${warnNote}.`,
      diskCleanupFailed ? 'default' : 'success',
    );
  };

  const handleArchiveTopic = (topic: TopicItem) => {
    const check = archiveTaxonomyTopics(workspace, [topic.id]);
    if (!check.ok) {
      pushToast(check.error, 'error');
      return;
    }
    const wasActiveInProductionStage =
      topic.id === activeTopic.id &&
      (workspace.activeStage === 2 ||
        workspace.activeStage === 3 ||
        workspace.activeStage === 4 ||
        workspace.activeStage === 5);
    setWorkspace((prev) => {
      const applied = archiveTaxonomyTopics(prev, [topic.id]);
      if (!applied.ok) return prev;
      return wasActiveInProductionStage
        ? { ...applied.workspace, activeStage: 1 }
        : applied.workspace;
    });
    pushToast(
      `Archived Topic #${topic.topicCode}. Restore it anytime in Admin → Pillars and Topics.`,
      'success',
    );
  };

  const handlePullNextQueued = () => {
    const next = getNextQueuedTopic(queue);
    if (!next) return;
    requestStageFocus();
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
        references: await prepareReferences(references[targetTopic.id]),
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

  const choosePicture = (pictureKind:import('./types/pipeline').PictureKind) => upsertRun(activeTopic.id, (prev) => {
                if (!prev?.stage3) return prev as ProductionRun;
                const stage4 = prev.stage4 ?? buildStage4FromStoryboard(activeTopic.topicCode, prev.stage3);
                const visualSource = pictureKind === 'drawn' ? 'studio' as const : 'clips' as const;
                if (stage4.pictureKind === pictureKind && stage4.visualSource === visualSource) return prev;
                return { ...prev, stage4: { ...stage4, pictureKind, visualSource }, updatedAt: new Date().toISOString() };
              });

  // STAGE 3A: Generate Storyboard
  const runStage3Storyboard = async (
    targetTopic = activeTopic,
    scriptOverride?: Stage2ScriptOutput,
    panelCount?: number,
  ) => {
    const script = scriptOverride ?? workspace.runs[targetTopic.id]?.stage2;
    if (!script) return null;
    setStageError(null);
    setIsGeneratingStoryboard(true);
    try {
      const style = runVideoStyle(workspace.runs[targetTopic.id]) ?? defaultStyleOf(styleLibrary.styles ?? []);
      const storyboard = await generateStage3Storyboard({
        style,
        panelCount,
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
        videoStyle: style,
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
    opts: { autoApply?: boolean; quietFailure?: boolean } = {},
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
        ...(sb.characters ? { characters: sb.characters } : {}),
      });
      const sceneDiffs = computeCriticSceneDiffs(sb.scenes, res.refinedScenes, res.criticFlags);
      if (!opts.autoApply && sceneDiffs.length > 0) {
        setPendingCriticProposal({
          topicId: targetTopic.id,
          originalScenes: sb.scenes,
          refinedScenes: res.refinedScenes,
          criticFlags: res.criticFlags,
          claimFlags: res.claimFlags ?? [],
        });
        setCriticReceipt(null);
        return sb;
      }
      const updatedStoryboard: Stage3StoryboardOutput = {
        ...sb,
        scenes: res.refinedScenes,
        criticFlags: res.criticFlags.map((f) => ({ ...f, resolved: true })),
        claimFlags: res.claimFlags ?? [],
        // Resolving flags is not approval; the editor approves explicitly in Stage 3.
        verificationStatus: 'draft',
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
      if (!opts.autoApply) {
        pushToast('AI Critic Gate completed — no scene text changes needed.', 'success');
      }
      return updatedStoryboard;
    } catch (err) {
      if (opts.quietFailure) pushToast('The critic could not review this board. Run it again from the stage menu.', 'error');
      else setStageError(toErrorNotice(err, 'Critic Gate failed.'));
      throw err;
    } finally {
      setIsRunningCritic(false);
    }
  };

  const applyCriticProposal = (keptSceneNumbers: number[]) => {
    if (!pendingCriticProposal) return;
    const { topicId, originalScenes, refinedScenes, criticFlags, claimFlags } = pendingCriticProposal;
    const topic = workspace.topics.find((t) => t.id === topicId);
    const currentSb = workspace.runs[topicId]?.stage3;
    if (!topic || !currentSb) {
      setPendingCriticProposal(null);
      return;
    }
    const keptSet = new Set(keptSceneNumbers);
    const refinedByNum = new Map(refinedScenes.map((s) => [s.sceneNumber, s]));
    const mergedScenes = originalScenes.map((orig) =>
      keptSet.has(orig.sceneNumber) ? (refinedByNum.get(orig.sceneNumber) ?? orig) : orig,
    );
    const updatedStoryboard: Stage3StoryboardOutput = {
      ...currentSb,
      scenes: mergedScenes,
      criticFlags: criticFlags.map((f) => ({
        ...f,
        resolved: keptSet.has(f.sceneNumber),
      })),
      claimFlags,
      verificationStatus: 'draft',
    };
    upsertRun(topicId, (prev) => ({
      ...(prev ?? {
        topicId,
        format: effectiveFormat,
        updatedAt: new Date().toISOString(),
      }),
      stage3: updatedStoryboard,
      stage4: buildStage4FromStoryboard(topic.topicCode, updatedStoryboard, prev?.stage4),
      updatedAt: new Date().toISOString(),
    }));
    const totalDiffs = computeCriticSceneDiffs(originalScenes, refinedScenes, criticFlags).length;
    setPendingCriticProposal(null);
    if (keptSceneNumbers.length > 0) {
      setCriticReceipt({
        topicId,
        appliedCount: keptSceneNumbers.length,
        totalCount: totalDiffs,
        previousScenes: originalScenes,
      });
    } else {
      pushToast('Kept original scenes; recorded Critic flags.', 'default');
    }
  };

  const undoCriticReceipt = () => {
    if (!criticReceipt) return;
    const { topicId, previousScenes } = criticReceipt;
    const topic = workspace.topics.find((t) => t.id === topicId);
    const currentSb = workspace.runs[topicId]?.stage3;
    if (!topic || !currentSb) {
      setCriticReceipt(null);
      return;
    }
    const restoredStoryboard: Stage3StoryboardOutput = {
      ...currentSb,
      scenes: previousScenes,
      verificationStatus: 'draft',
    };
    upsertRun(topicId, (prev) => ({
      ...(prev ?? {
        topicId,
        format: effectiveFormat,
        updatedAt: new Date().toISOString(),
      }),
      stage3: restoredStoryboard,
      stage4: buildStage4FromStoryboard(topic.topicCode, restoredStoryboard, prev?.stage4),
      updatedAt: new Date().toISOString(),
    }));
    setCriticReceipt(null);
    pushToast('Restored scenes from before Critic refinements.', 'success');
  };

  // STAGE 4: voiceover runs as a durable job; the server works from the stored run, so flush first.
  // `opts.scenes` is the storyboard the caller just produced: autopilot calls this from the same async run that wrote the
  // storyboard, when this render's `workspace` does not have it yet (P3 WR-04). The server checks narration again.
  const submitVoiceoverJob = async (
    voice: AudioDirection['voiceName'],
    targetTopic = activeTopic,
    opts: { force?: boolean; then?: 'render'; scenes?: StoryboardScene[] } = {},
  ) => {
    const scenes = opts.scenes ?? workspace.runs[targetTopic.id]?.stage3?.scenes ?? [];
    const hasText = scenes.some((scene) => scene.voiceover.trim().length > 0);
    if (!hasText) return;

    // One voiceover submission per topic at a time (P3 WR-07): a forced take has a fresh idempotency key, so a
    // repeat click would otherwise pay twice.
    await ttsSubmitLock.run(targetTopic.id, async () => {
      setStageError(null);
      try {
        await sync.flush();
        const response = await submitJobApi(
          { kind: 'tts', topicId: targetTopic.id, voice, force: opts.force, then: opts.then },
          newIdempotencyKey(),
        );
        jobsStore.track(response.job);
        if (response.chained) jobsStore.track(response.chained);
        if (opts.force) pushToast('New take queued.', 'success');
        setTopicStatus(targetTopic.id, 'producing');
      } catch (err) {
        setStageError(toErrorNotice(err, 'Could not start the voiceover.'));
        throw err;
      }
    }, VOICEOVER_IN_FLIGHT);
  };

  useJobTransitions((transition) => {
    const { job, to } = transition;
    const topic = workspace.topics.find((candidate) => candidate.id === job.topicId);
    if (topic === undefined) return;
    if (to === 'succeeded' && job.result?.kind === 'tts') {
      const result = job.result;
      // Same values the server wrote; masterRender is deliberately untouched.
      upsertRun(topic.id, (prev) => {
        const baseStage4 =
          prev?.stage4 ??
          buildStage4FromStoryboard(
            topic.topicCode,
            prev?.stage3 ?? { generatedAt: new Date().toISOString(), verificationStatus: 'approved', scenes: [], criticFlags: [] },
          );
        return {
          ...(prev ?? { topicId: topic.id, format: effectiveFormat, updatedAt: new Date().toISOString() }),
          stage4: recordVoiceoverTake(baseStage4, result),
          updatedAt: new Date().toISOString(),
        };
      });
      // If this fetch fails, playback and downloads use the new take's URL; they never fall back to the old audio.
      void fetchArtifactBase64(result.downloadUrl)
        .then((audioBase64) => {
          patchStage4(topic.id, (stage4) => attachVoiceoverAudio(stage4, result.artifactVersionId, audioBase64));
        })
        .catch(() => {});
      void sync.refresh();
    } else if (to === 'succeeded' && job.result?.kind === 'render') {
      const master = job.result.master;
      patchStage4(topic.id, (stage4) => recordMasterRender(stage4, master));
      void sync.refresh();
    } else if (to === 'succeeded') {
      void sync.refresh();
    }
    if (user.id === job.createdBy.userId && (to === 'succeeded' || to === 'failed' || to === 'interrupted')) {
      pushToast(announcementText(job), to === 'succeeded' ? 'success' : 'error');
    }
  });

  // STAGE 5A: Generate Multi-Platform Publishing Package
  const runStage5Package = async (
    targetTopic = activeTopic,
    scriptOverride?: Stage2ScriptOutput,
  ) => {
    const stored = workspace.runs[targetTopic.id];
    const copy = stored?.stage5?.package.youtubeShorts;
    const script = scriptOverride ?? stored?.stage2 ?? (stored?.origin === 'external' && copy ? {
      format: stored.format, generatedAt: new Date().toISOString(), topicKeyword: copy.title,
      payoffStatement: copy.description || copy.title, sendTriggerLine: '', selectedHookId: 'a' as const,
      hookVariants: [], researchStats: [], researchBullets: [], learningPearls: [], beats: [], targetWpm: 0,
    } : undefined);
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

      upsertRun(targetTopic.id, (prev) => ({
        ...(prev ?? {
          topicId: targetTopic.id,
          format: script.format,
          updatedAt: new Date().toISOString(),
        }),
        stage5: {
          generatedAt: res.generatedAt,
          package: res.package,
          claimFlags: res.claimFlags ?? [],
          telemetry: prev?.stage5?.telemetry ?? emptyTelemetry(),
          feedbackActions: prev?.stage5?.feedbackActions ?? [],
          receipts: prev?.stage5?.receipts,
          // New copy does not undo a publication: the version that went out stays protected.
          ...(prev?.stage5?.publishedAt ? { publishedAt: prev.stage5.publishedAt } : {}),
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

  // Stage 3's button and Stage 4's approval chain both approve the storyboard here (P3 WR-01), so a topic that
  // needs re-approval can be re-approved from wherever the editor is sent.
  const approveStoryboard = (opts?: { thenContinue?: boolean }) => {
    if (!activeRun?.stage3) return;
    // No optimistic "approved" write (P3 CR-01): only the server's approval row approves, and it writes the
    // run's status in the same transaction. The revision sent is the one on screen (P3 WR-02); if the
    // storyboard moved on since, the server answers 409 and the editor reviews the latest version.
    const shown = topicProvenance.provenance?.topicId === activeTopic.id ? topicProvenance.provenance : null;
    const revision = shown?.chain.find((n) => n.stage === 'storyboard')?.currentRevision ?? null;
    if (!revision) {
      pushToast('The approval chain is still loading. Try again in a moment.', 'error');
      topicProvenance.refresh();
      return;
    }
    if (!activeRun.stage4) {
      const storyboard = activeRun.stage3;
      upsertRun(activeTopic.id, (prev) => ({
        ...(prev ?? { topicId: activeTopic.id, format: effectiveFormat, updatedAt: new Date().toISOString() }),
        stage4: prev?.stage4 ?? buildStage4FromStoryboard(activeTopic.topicCode, prev?.stage3 ?? storyboard),
        updatedAt: new Date().toISOString(),
      }));
    }
    setStoryboardApproving(true);
    void (async () => {
      try {
        await sync.flush();
        await approveStageApi(activeTopic.id, { stage: 'storyboard', revision });
        pushToast('Storyboard approved.', 'success');
        // Only if the editor is still where they approved it; they may have moved on while it saved.
        if (opts?.thenContinue) {
          setWorkspace((prev) => prev.activeTopicId === activeTopic.id && prev.activeStage === 3 ? { ...prev, activeStage: 4 } : prev);
        }
      } catch (err) {
        const notice = toErrorNotice(err, 'Please try again.');
        pushToast(`Could not approve. ${notice.message}`, 'error', { correlationId: notice.correlationId });
      } finally {
        setStoryboardApproving(false);
        // Pull the server's status and flags either way, so nothing shows as approved that is not.
        void sync.refresh();
        topicProvenance.refresh();
      }
    })();
  };

  /** Records the optional claims check. Nothing waits for it, so a failure only needs saying. */
  const decideClaims = async (decision: ClaimsDecision, revision: string): Promise<void> => {
    try {
      await sync.flush();
      await decideClaimsApi(activeTopic.id, decision, revision);
      pushToast(decision === 'skipped' ? 'Claims check skipped.' : 'Claim warnings reviewed.', 'success');
    } catch (err) {
      const notice = toErrorNotice(err, 'Please try again.');
      pushToast(`Could not save that. ${notice.message}`, 'error', { correlationId: notice.correlationId });
    } finally {
      topicProvenance.refresh();
    }
  };

  // FULL PIPELINE AUTOPILOT (Stages 2 -> 3A -> 3B -> 4 -> 5A)
  const handleRunFullPipeline = async () => {
    if (isAutopilotRunning) return;
    // Continue with the first real brief if the selected production is already published.
    const targetTopic =
      workspace.activeStage === 1 && activeTopic.status === 'published'
        ? getNextQueuedTopic(queue) ?? activeTopic
        : activeTopic;

    const targetFormat: VideoFormat = workspace.runs[targetTopic.id]?.format ?? selectedFormat;

    requestStageFocus();
    setWorkspace((prev) => ({
      ...prev,
      activeTopicId: targetTopic.id,
      activeStage: 2,
    }));

    const updateStep = (
      stepId: string,
      status: AutopilotStepStatus,
      outcome?: string,
      durationMs?: number,
    ) => {
      setAutopilotRun((prev) =>
        prev
          ? {
              ...prev,
              status: status === 'failed' ? 'failed' : prev.status,
              steps: prev.steps.map((s) =>
                s.id === stepId ? { ...s, status, outcome: outcome ?? s.outcome, durationMs: durationMs ?? s.durationMs } : s,
              ),
            }
          : prev,
      );
    };

    setAutopilotRun({
      topicId: targetTopic.id,
      topicCode: targetTopic.topicCode,
      topicTitle: targetTopic.title,
      status: 'running',
      steps: [
        { id: 'script', stage: 2, label: 'Stage 2 · Research & script', status: 'running' },
        { id: 'storyboard', stage: 3, label: 'Stage 3 · Storyboard', status: 'upcoming' },
        { id: 'critic', stage: 3, label: 'Stage 3 · AI Critic gate', status: 'upcoming' },
        { id: 'voiceover', stage: 4, label: 'Stage 4 · Voiceover job', status: 'upcoming' },
        { id: 'package', stage: 5, label: 'Stage 5 · Cross-platform package', status: 'upcoming' },
      ],
    });

    setIsAutopilotRunning(true);
    setStageError(null);
    let currentStep = 'script';
    let stepStartedAt = Date.now();
    try {
      setAutopilotLabel(`Stage 2/5 · Scripting #${targetTopic.topicCode}`);
      const script = await runStage2(targetTopic, targetFormat);
      updateStep('script', 'done', `${script.beats.length} beats`, Date.now() - stepStartedAt);

      currentStep = 'storyboard';
      stepStartedAt = Date.now();
      updateStep('storyboard', 'running');
      setWorkspace((prev) => ({ ...prev, activeStage: 3 }));
      setAutopilotLabel(`Stage 3/5 · Storyboarding #${targetTopic.topicCode}`);
      const storyboard = await runStage3Storyboard(targetTopic, script);
      if (!storyboard) {
        updateStep('storyboard', 'failed', 'Storyboard unavailable', Date.now() - stepStartedAt);
        return;
      }
      updateStep('storyboard', 'done', `${storyboard.scenes.length} scenes`, Date.now() - stepStartedAt);

      currentStep = 'critic';
      stepStartedAt = Date.now();
      updateStep('critic', 'running');
      setAutopilotLabel(`Stage 3/5 · Critic Verification Gate`);
      const refined = await runStage3Critic(targetTopic, storyboard, { autoApply: true });
      updateStep('critic', 'done', `${(refined?.criticFlags ?? []).length} flags reviewed`, Date.now() - stepStartedAt);

      if (storyboard.scenes.some(s=>s.pictorial)) {
        setAutopilotRun(prev => prev ? {...prev,status:'done',steps:prev.steps.slice(0,3)} : prev);
        setAutopilotLabel('');
        pushToast('Illustrate and approve the storyboard to start video production.', 'success');
        return;
      }

      currentStep = 'voiceover';
      stepStartedAt = Date.now();
      updateStep('voiceover', 'running');
      setWorkspace((prev) => ({ ...prev, activeStage: 4 }));
      setAutopilotLabel(`Stage 4/5 · Synthesizing Voiceover`);
      await submitVoiceoverJob('Kore', targetTopic, { scenes: (refined ?? storyboard).scenes });
      updateStep('voiceover', 'done', 'Queued narration take', Date.now() - stepStartedAt);

      currentStep = 'package';
      stepStartedAt = Date.now();
      updateStep('package', 'running');
      setWorkspace((prev) => ({ ...prev, activeStage: 5 }));
      setAutopilotLabel(`Stage 5/5 · Compiling Cross-Platform Package`);
      await runStage5Package(targetTopic, script);
      updateStep('package', 'done', '4 platforms compiled. Next: approve the storyboard and generate its video in Stage 3', Date.now() - stepStartedAt);

      setAutopilotRun((prev) => (prev ? { ...prev, status: 'done' } : prev));
      setAutopilotLabel('');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Step failed';
      updateStep(currentStep, 'failed', msg, Date.now() - stepStartedAt);
      setAutopilotLabel('');
    } finally {
      setIsAutopilotRunning(false);
    }
  };

  // Desktop Workspace Export & Import
  const handleExportWorkspace = async () => {
    try {
      const exported = await fetchWorkspaceExport({ activeTopicId: workspace.activeTopicId, activeStage: workspace.activeStage });
      const blob = new Blob([JSON.stringify(exported, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `verio-pipeline-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      pushToast('Exported studio workspace JSON.', 'success');
    } catch (err) {
      setImportNotice(toErrorNotice(err, 'Could not export the workspace.'));
    }
  };

  const handleImportWorkspace = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result)) as Partial<PipelineWorkspaceState>;
        if (!parsed || !Array.isArray(parsed.topics) || !parsed.topics.length) {
          setImportNotice({ message: 'Imported file is not a valid Verio project bundle.' });
          return;
        }
        setImportNotice(null);
        setImportError(null);
        setPendingImport({
          fileName: file.name,
          parsed,
          counts: {
            topics: parsed.topics.length,
            pillars: Array.isArray(parsed.pillars) ? parsed.pillars.length : 0,
            runs: parsed.runs && typeof parsed.runs === 'object' ? Object.keys(parsed.runs).length : 0,
          },
        });
      } catch {
        setImportNotice({ message: 'Could not import this file. Check that it is a JSON bundle exported from the studio.' });
      }
    };
    reader.readAsText(file);
  };

  const confirmImport = async () => {
    if (!pendingImport) return;
    setImportBusy(true);
    setImportError(null);
    try {
      const response = await importWorkspaceOnServer(pendingImport.parsed);
      await sync.resetFromSnapshot(response.snapshot, { clearDrafts: true });
      // View state is per browser: only this browser follows the imported bundle's position.
      setView({ activeTopicId: pendingImport.parsed.activeTopicId, activeStage: pendingImport.parsed.activeStage });
      setPendingImport(null);
      setImportNotice(null);
      pushToast('Imported studio workspace bundle. A safety snapshot was saved on the server.', 'success');
    } catch (err) {
      setImportError(toErrorNotice(err, 'Could not import this bundle.'));
    } finally {
      setImportBusy(false);
    }
  };

  const buildManualStage5 = (title: string, publicText: string, brief = '') =>
    draftPosts(title, publicText, brief, (workspace.monetization.fbReelsPosted30d || 0) + 1);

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
      const brief = advertisingBrief(targetTopic);
      const stage5 =
        existingRun?.stage5 ??
        (result.initTelemetry
          ? buildManualStage5(
              targetTopic?.title ?? 'Uploaded video',
              result.editedCopy ?? (brief ? existingRun?.stage2?.payoffStatement ?? '' : targetTopic?.learningPearl ?? ''),
              brief,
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

    if(result.newTopic){
      // A reserved ID has no provenance until the workspace saves its topic.
      setRegisteringUpload(result.topicId);
      void sync.flush();
    }
    const passed = result.masterRender.report.passedAllHardChecks;
    const {label} = qaEvidence(result.masterRender.report.qaChecks);
    pushToast(
      'Uploaded #' + result.topicCode + ' · ' + label + (passed ? '' : '. Open File QA to review.'),
      passed ? 'success' : 'default',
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
    void schedule.refresh();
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
    // The server marks the topic published for a live post; showing it now avoids a flash of the old status.
    if (receipts.some((r) => r.status === 'published')) setTopicStatus(topicId, 'published');
    // The local receipts are optimistic; the server-recorded ones replace them.
    void sync.refresh();
  };

  const hasActiveWork =
    isAutopilotRunning ||
    isGeneratingScript ||
    isGeneratingStoryboard ||
    isRunningCritic ||
    isGeneratingTts ||
    isGeneratingPackage ||
    isGeneratingFeedback;

  if (accessDenied) {
    return <AccessDenied onBack={() => setAccessDenied(false)} />;
  }

  if (accountOpen) {
    return <AccountSettings initialSection={accountSection} onClose={() => setAccountOpen(false)} onSignOut={onSignOut} />;
  }

  if (adminOpen) {
    return (
      <AdminPanel
        mode={isAdmin ? 'admin' : 'editor'}
        pendingReauthReveal={pendingReauthReveal}
        onReauthRevealConsumed={() => setPendingReauthReveal(null)}
        initialSection={adminSection}
        onClose={() => setAdminOpen(false)}
        onSignOut={onSignOut}
        onSettingsUpdated={(next) => setSettings({ routing: next.routing, platformReadiness: next.platformReadiness, publishTransport: next.publishing.transport, publishDefaults: { youtube: next.publishing.youtubeDefaultPrivacy, tiktok: next.publishing.tiktokDefaultMode }, videoProviders: next.videoProviders })}
        workspace={workspace}
        onUpdateWorkspace={setWorkspace}
        syncNotice={syncNotice}
      />
    );
  }

  const production: Production = {
    user,settings,syncNotice,masters:linkedMasters(workspace),
    listBriefs: () => activeTopics.map(topic => ({
      topic, stage: productionProgress(topic, workspace.runs[topic.id], workspace.banList, topicProvenance.provenance).stage,
    })),
    channels:openPublishingSetup,
    admin:isAdmin ? () => openAdmin('overview') : undefined,
    account:() => openAccount(),
    signOut:onSignOut,
    upload:() => setSimpleUpload(true),
    uploadEdit:info => {setReturnEdit(info); setSimpleUpload(true);},
    open:(stage,topic) => {
      if (topic && !workspace.topics.some(item => item.id === topic && !item.archived)) {
        // A new topic may have just been created in this same event.
        const latest = sync.getState().data;
        if (!latest?.topics.some(item => item.id === topic && !item.archived)) {
          pushToast('That production is no longer available. Open the video catalogue to choose another.', 'error');
          return;
        }
      }
      if (topic) handleOpenTopicInStage(topic,stage);
      else handleSelectStage(stage);
      if (!advanced) switchWorkspace(true);
    },
    installBoard:async (topicId, {script,board,postCopy})=>{
      setWorkspace(prev=>{
        if (prev.runs[topicId]) throw new Error('This production already has a draft. Open it from the topic list.');
        const topic=prev.topics.find(t=>t.id===topicId);
        if (!topic) throw new Error('The production brief is no longer available.');
        return {
          ...prev,
          topics:prev.topics.map(t=>t.id===topicId?{...t,status:'storyboard' as const}:t),
          runs:{...prev.runs,[topicId]:{
            topicId,format:script.format,stage2:script,stage3:board,
            stage5:buildManualStage5(topic.title,postCopy,advertisingBrief(topic)),
            videoStyle:{id:'campaign-artwork',name:'Campaign artwork',prompt:'Use the supplied campaign visuals. Keep the product, packaging and advertiser colors consistent'},
            stage4:{...buildStage4FromStoryboard(topic.topicCode,board),visualSource:'studio',pictureKind:'drawn'},
            updatedAt:new Date().toISOString(),
          }},
        };
      });
      setSelectedFormat(script.format);
      await sync.flush();
    },
    produce:async (campaign, files, publicTitle) => {
      const { id } = await reserveWorkspaceId('topic');
      const { learningPearl,notes } = productionBrief(campaign);
      const input = {
        pillarId:activePillar.id, title:publicTitle || campaign.title.trim() || 'Untitled campaign', learningPearl,
        id, placement:'top' as const, makeActive:true,
      };
      setWorkspace(prev => {
        const result = addTaxonomyTopic(prev,input);
        if (!result.ok) throw new Error(result.error);
        return result.workspace;
      });
      setReferences(prev => ({ ...prev,[id]:{notes,files} }));
      setSelectedFormat(campaign.duration >= 45 ? 'crosspost-65s' : 'rapid-30s');
      await sync.flush();
      return id;
    },
    publish:async (doc,file,platforms,signal) => {
      const result = await prepareMaster(doc,file,platforms,signal,activePillar.id);
      handleExternalUploadComplete(result);
      const passed = result.masterRender.report.passedAllHardChecks;
      handleSelectStage(passed ? 5 : 4);
      setDestinations(platforms);
      setSimpleTopic(passed ? result.topicId : null);
      switchWorkspace(true);
      await sync.flush();
    },
  };
  return (
    <div className={advanced ? "verio-production min-h-screen bg-[var(--color-background)] text-[var(--color-on-surface)] flex" : "verio-workspace"}>
      {!advanced ? <CampaignStudio production={production}/> : <>
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>

      <Sidebar
        onCampaigns={() => switchWorkspace(false)}
        onSimple={() => setSimpleUpload(true)}
        activeStage={workspace.activeStage}
        onSelectStage={handleSelectStage}
        activeTopic={activeTopic}
        activeRun={activeRun}
        videoReady={canRecordPublication(activeRun, workspace.banList, {
          masterCurrent: topicProvenance.provenance?.topicId === activeTopic.id ? topicProvenance.provenance.masterCurrent : null,
        })}
        totalTopics={activeTopics.length}
        publishedCount={publishedCount}
        generatedCount={generatedCount}
        scheduledCount={upcomingScheduleCount}
        overdueCount={overdueScheduleCount}
        onExportWorkspace={handleExportWorkspace}
        onImportWorkspace={handleImportWorkspace}
        canTransferWorkspace={isAdmin}
      />

      <div className="flex-1 min-w-0 flex flex-col">
        <TopBar
          production={production}
          goToCampaignPage={(page) => { creativeReturn.current = '#' + page; switchWorkspace(false); }}
          showActiveBrief={activeTopics.some(t => t.id === activeTopic.id)}
          activeStage={workspace.activeStage}
          activeTopic={activeTopic}
          isAutopilotRunning={isAutopilotRunning}
          hasActiveWork={hasActiveWork}
          autopilotLabel={autopilotLabel}
          onOpenAdmin={() => openAdmin('overview')}
          onOpenAccount={() => openAccount()}
          onOpenTopic={(topicId) => handleOpenTopicInStage(topicId, 4)}
          onOpenOnboarding={() => setOnboardingOpen(true)}
          onSignOut={async () => {
            try {
              await onSignOut();
            } catch (error) {
              setImportNotice(toErrorNotice(error, 'Sign out failed. Try again.'));
            }
          }}
        />

        <main id="main-content" ref={mainRef} tabIndex={-1} aria-labelledby={headingId} className="flex-1 w-full px-4 sm:px-6 lg:px-8 xl:px-10 py-8">
          {syncNotice && (
            <div role="status" className="ember-alert ember-alert-warning mb-6">
              <Info className="size-4 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <p className="break-words">{syncNotice}</p>
                <ErrorReference correlationId={syncReference} className="mt-1" />
              </div>
            </div>
          )}
          {syncState.alerts.map((alert) => (
            <div key={alert.id} role="alert" data-testid="sync-alert" className="ember-alert ember-alert-error mb-6 justify-between">
              <div className="flex items-start gap-3 min-w-0">
                <AlertTriangle className="size-4 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <p className="break-words">{alert.message}</p>
                  <ErrorReference correlationId={alert.correlationId} className="mt-1" />
                </div>
              </div>
              <button type="button" onClick={() => sync.dismissAlert(alert.id)} aria-label="Dismiss sync notice" className="btn btn-outline btn-sm shrink-0">
                Dismiss
              </button>
            </div>
          ))}
          <AutopilotPlanPanel
            run={autopilotRun}
            onJumpToStage={(stage) => {
              if (autopilotRun) handleOpenTopicInStage(autopilotRun.topicId, stage);
              else handleSelectStage(stage);
            }}
            onDismiss={() => setAutopilotRun(null)}
          />
          <ConflictDraftsPanel
            drafts={syncState.drafts}
            onReapply={(id) => sync.reapplyDraft(id)}
            onDiscard={(id) => sync.discardDraft(id)}
          />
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
                aria-label="Dismiss import notice"
                className="btn btn-outline btn-sm shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}
          {workspace.activeStage === 'home' && (
            <StudioHomeView
              banList={workspace.banList}
              onStartCampaign={() => { creativeReturn.current = '#create'; switchWorkspace(false); }}
              topics={queue}
              pillars={workspace.pillars}
              runs={workspace.runs}
              activeTopic={activeTopic}
              activeRun={activeRun}
              provenance={topicProvenance.provenance}
              monetization={workspace.monetization}
              platformReadiness={settings?.platformReadiness}
              scheduleSlots={schedule.slots}
              schedulingConfig={schedule.config}
              onSelectStage={handleSelectStage}
              onOpenTopicInStage={handleOpenTopicInStage}
              onPullNextQueued={handlePullNextQueued}
              onOpenAdminPublishing={openPublishingSetup}
            />
          )}

          {workspace.activeStage === 1 && (
            <Stage1TopicList
              topics={queue}
              pillars={workspace.pillars}
              runs={workspace.runs}
              activeTopicId={activeTopic.id}
              onSelectTopic={handleSelectTopic}
              onPromoteTopic={handlePromoteTopic}
              onAddTopic={handleAddTopic}
              onPullNextQueued={handlePullNextQueued}
              onOpenTaxonomyAdmin={isAdmin ? () => openAdmin('pillars-topics') : undefined}
              parserProvider={settings?.routing.parser}
              onTopicsImported={handleTopicsImported}
              onOpenAdminRouting={isAdmin ? () => openAdmin('overview') : undefined}
              onDeleteTopic={setDeleteTarget}
              scheduleByTopic={scheduleByTopic}
              onScheduleTopic={(topicId, slot) => setQuickScheduleTarget({ topicId, slot })}
            />
          )}

          {workspace.activeStage === 2 && (
            <Stage2ScriptWriter
              key={activeTopic.id}
              draft={references[activeTopic.id] ?? { notes: '', files: [], links: [] }}
              onDraftChange={(draft) => setReferences((prev) => ({ ...prev, [activeTopic.id]: draft }))}
              scriptProvider={settings?.routing.script}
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
              isFindingCitations={findingCitationsFor === activeTopic.id}
              onFindCitations={(mode) => void handleFindCitations(activeTopic.id, mode)}
              onEditResearchCitations={(statIndex, expected, edit) => {
                // Citation edits touch only the research stats: the storyboard approval stays.
                // Checked against the latest committed state, then re-applied to `prev` inside the updater so a
                // sync or regeneration that lands in between is merged, never overwritten.
                const topicId = activeTopic.id;
                const check = patchStatCitations(workspace.runs[topicId]?.stage2?.researchStats ?? [], statIndex, expected, edit);
                if (!check.ok) return check.error;
                setWorkspace((prev) => {
                  const run = prev.runs[topicId];
                  if (!run?.stage2) return prev;
                  const patched = patchStatCitations(run.stage2.researchStats, statIndex, expected, edit);
                  if (!patched.ok) return prev;
                  const stage2 = { ...run.stage2, researchStats: patched.stats };
                  return { ...prev, runs: { ...prev.runs, [topicId]: { ...run, stage2, updatedAt: new Date().toISOString() } } };
                });
                return null;
              }}
              styleLibrary={styleLibrary}
              onVideoStyleChange={(videoStyle: VisualStyleSnapshot) => {
                const oldStyle = runVideoStyle(activeRun);
                if (oldStyle?.id===videoStyle.id && oldStyle.prompt===videoStyle.prompt) return;
                if (activeRun?.stage3?.scenes.some(s=>s.panel) && !window.confirm(
                  'Change theme and return this board to draft? Unlocked illustrations will need to be generated again. Locked images and previous exports stay available.'
                )) return;
                upsertRun(activeTopic.id, (prev) => {
                  const base = prev ?? {topicId:activeTopic.id,format:effectiveFormat,updatedAt:new Date().toISOString()};
                  const board=prev?.stage3;
                  const stage3=board?.scenes.some(s=>s.pictorial || s.panel) ? {
                    ...board,verificationStatus:'draft' as const,
                    scenes:board.scenes.map((scene,i)=>({...scene,pictorial:true,
                      panel:scene.locked ? scene.panel : undefined, comicEffect:impactFor(videoStyle,i)}))
                  } : board;
                  return {...base,videoStyle,stage3,
                    ...(base.stage4 ? {stage4:{...base.stage4,videoStyle}} : {}),
                    updatedAt:new Date().toISOString()};
                });
              }}
              scrollToVideoStyle={scrollToStage2Style}
              onScrolledToVideoStyle={() => setScrollToStage2Style(false)}
              onProceedToStage3={() => {
                handleSelectStage(3);
                if (!activeRun?.stage3 && !isGeneratingStoryboard) void runStage3Storyboard(activeTopic)
                  .then(board => board && runStage3Critic(activeTopic,board,{quietFailure:true})).catch(()=>{});
              }}
              onBack={() => handleSelectStage(1)}
              onDeleteTopic={setDeleteTarget}
            />
          )}

          {workspace.activeStage === 3 && (
            <Stage3Animator key={activeTopic.id}
              topic={activeTopic}
              run={activeRun}
              isGeneratingStoryboard={isGeneratingStoryboard}
              isRunningCritic={isRunningCritic}
              error={stageError}
              onGenerateStoryboard={(count) => void runStage3Storyboard(activeTopic, undefined, count)
                // The critic reviews every new board. The board is kept when the review cannot run.
                .then((storyboard) => (storyboard ? runStage3Critic(activeTopic, storyboard, { quietFailure: true }) : null))
                .catch(() => {})}
              onRunCriticGate={() => void runStage3Critic().catch(() => {})}
              pendingCriticProposal={
                pendingCriticProposal?.topicId === activeTopic.id ? pendingCriticProposal : null
              }
              criticReceipt={criticReceipt?.topicId === activeTopic.id ? criticReceipt : null}
              onApplyCriticProposal={applyCriticProposal}
              onDiscardCriticProposal={() => {
                setPendingCriticProposal(null);
                pushToast('Discarded Critic refinements.', 'default');
              }}
              onUndoCriticReceipt={undoCriticReceipt}
              onDismissCriticReceipt={() => setCriticReceipt(null)}
              provenance={topicProvenance.provenance}
              approving={storyboardApproving}
              onPictureChoice={choosePicture}
              onApproveStoryboard={approveStoryboard}
              onDecideClaims={decideClaims}
              onUpdateStoryboard={(storyboard) => {
                upsertRun(activeTopic.id, (prev) => ({
                  ...(prev ?? {
                    topicId: activeTopic.id,
                    format: effectiveFormat,
                    updatedAt: new Date().toISOString(),
                  }),
                  stage3: storyboard,
                  stage4: buildStage4FromStoryboard(activeTopic.topicCode, storyboard, prev?.stage4),
                  updatedAt: new Date().toISOString(),
                }));
              }}
              onProceedToStage4={() => handleSelectStage(4)}
              onBack={() => handleSelectStage(2)}
              onEditTheme={() => {setScrollToStage2Style(true); handleSelectStage(2);}}
              onDeleteTopic={setDeleteTarget}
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
              onBack={() => handleSelectStage(3)}
              isGeneratingTts={isGeneratingTts}
              error={stageError}
              onGenerateVoiceover={(voice, opts) => submitVoiceoverJob(voice, activeTopic, opts)}
              onFlushWorkspace={() => sync.flush()}
              onRefreshWorkspace={() => void sync.refresh()}
              videoProviders={settings?.videoProviders}
              preferredVideoProvider={videoRouteProvider(settings?.routing.sceneClips)}
              styleLibrary={styleLibrary}
              onVideoStyleChange={(videoStyle) => upsertRun(activeTopic.id, (prev) => {
                const base = prev ?? { topicId: activeTopic.id, format: effectiveFormat, updatedAt: new Date().toISOString() };
                const nextStage4 = base.stage4
                  ? { ...base.stage4, videoStyle }
                  : base.stage3
                    ? { ...buildStage4FromStoryboard(activeTopic.topicCode, base.stage3), videoStyle }
                    : undefined;
                return {
                  ...base,
                  videoStyle,
                  ...(nextStage4 ? { stage4: nextStage4 } : {}),
                  updatedAt: new Date().toISOString(),
                };
              })}
              onOpenStage2Style={() => {
                setScrollToStage2Style(true);
                handleSelectStage(2);
              }}
              onFlushBeforePaying={() => saveBeforePaying(sync, activeTopic.id)}
              onPictureChoice={choosePicture}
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
              provenance={topicProvenance.provenance}
              approving={storyboardApproving}
              onApproveStoryboard={approveStoryboard}
              onRefreshProvenance={topicProvenance.refresh}
              provenanceError={topicProvenance.error}
              onDeleteTopic={setDeleteTarget}
            />
          )}

          {workspace.activeStage === 5 && (
            <Stage5PublisherMonitor
              key={activeTopic.id}
              simple={simpleTopic === activeTopic.id}
              initialDestinations={simpleTopic === activeTopic.id ? destinations : undefined}
              onSchedulePlatform={platform => setQuickScheduleTarget({topicId:activeTopic.id,platform})}
              onEditPackage={(pkg) => upsertRun(activeTopic.id, prev => ({
                ...activeRun!, ...prev, stage5: { ...prev!.stage5!, package: pkg }, updatedAt: new Date().toISOString(),
              }))}
              publishDefaults={settings?.publishDefaults}
              viaZernio={settings?.publishTransport === 'zernio'}
              provenance={topicProvenance.provenance}
              onDecideClaims={decideClaims}
              topic={activeTopic}
              run={activeRun}
              platformReadiness={settings?.platformReadiness}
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
                  stage5: prev?.stage5 ?? buildManualStage5(
                    activeTopic.title, advertisingBrief(activeTopic) ? prev?.stage2?.payoffStatement ?? '' : activeTopic.learningPearl,
                    advertisingBrief(activeTopic),
                  ),
                  updatedAt: new Date().toISOString(),
                }));
                pushToast(`Prepared editable captions for #${activeTopic.topicCode}.`, 'success');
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
              onOpenPublishingAdmin={openPublishingSetup}
              onSetYoutubeChecked={(checked) =>
                upsertRun(activeTopic.id, (prev) => {
                  const base = prev ?? activeRun;
                  if (!base?.stage4) return base ?? { topicId: activeTopic.id, format: effectiveFormat, updatedAt: new Date().toISOString() };
                  return {
                    ...base,
                    stage4: {
                      ...base.stage4,
                      youtubeUnlistedVerified: checked,
                      manifest: { ...base.stage4.manifest, youtube_unlisted_verified: checked },
                    },
                    updatedAt: new Date().toISOString(),
                  };
                })
              }
              canMarkPublished={canRecordPublication(activeRun, workspace.banList, { masterCurrent: masterPublishState(activeRun, activeTopic.id, topicProvenance.provenance).masterCurrent })}
              onMarkPublished={() => {
                if (!activeRun?.stage5 || !canRecordPublication(activeRun, workspace.banList, { masterCurrent: masterPublishState(activeRun, activeTopic.id, topicProvenance.provenance).masterCurrent })) return;
                const stage5 = activeRun.stage5;
                const publishedAtIso = new Date().toISOString();
                upsertRun(activeTopic.id, (previous) => ({
                  ...activeRun,
                  ...previous,
                  stage5: { ...(previous?.stage5 ?? stage5), publishedAt: publishedAtIso },
                  updatedAt: publishedAtIso,
                }));
                setTopicStatus(activeTopic.id, 'published');
                void schedule.markTopicPublished(activeTopic.id, publishedAtIso).catch(() => {});
                pushToast(`Marked Topic #${activeTopic.topicCode} as published.`, 'success');
              }}
              topicSchedules={schedule.slots.filter((s) => s.topicId === activeTopic.id && s.status !== 'cancelled')}
              schedulingConfig={schedule.config}
              onOpenScheduleTopic={(topicId, slot) => setQuickScheduleTarget({ topicId, slot })}
              onOpenCalendar={() => handleSelectStage('calendar')}
              onBack={() => handleSelectStage(4)}
              onDeleteTopic={setDeleteTarget}
            />
          )}

          {workspace.activeStage === 'calendar' && (
            <ScheduleCalendarView
              schedule={schedule}
              topics={queue}
              pillars={workspace.pillars}
              runs={workspace.runs}
              platformReadiness={settings?.platformReadiness}
              isAdmin={isAdmin}
              onOpenCalendarAdmin={isAdmin ? () => openAdmin('calendar') : undefined}
              onOpenTopicInStage={(topicId, stage) => handleOpenTopicInStage(topicId, stage)}
            />
          )}

          {workspace.activeStage === 'catalogue' && (
            <VideoCatalogue
              topics={queue}
              pillars={workspace.pillars}
              runs={workspace.runs}
              monetization={workspace.monetization}
              banList={workspace.banList}
              platformReadiness={settings?.platformReadiness}
              onRecordTopicReceipts={handleRecordTopicReceipts}
              onOpenPublishingAdmin={openPublishingSetup}
              onUploadExternalVideo={handleExternalUploadComplete}
              onOpenTopicInStage={(topicId, stage) => handleOpenTopicInStage(topicId, stage)}
              onOpenQueue={() => handleSelectStage(1)}
              onOpenAnalytics={() => handleSelectStage('analytics')}
              onPullNextQueued={handlePullNextQueued}
              scheduleByTopic={scheduleByTopic}
              onScheduleTopic={(topicId, slot) => setQuickScheduleTarget({ topicId, slot })}
              onDeleteTopic={setDeleteTarget}
            />
          )}

          {workspace.activeStage === 'analytics' && (
            <AnalyticsView
              topics={queue}
              pillars={workspace.pillars}
              runs={workspace.runs}
              monetization={workspace.monetization}
              banList={workspace.banList}
              onUpdateMonetization={(monetization) =>
                setWorkspace((prev) => ({ ...prev, monetization }))
              }
              onUpdateTopicTelemetry={handleUpdateTopicTelemetry}
              onOpenTopicInStage={(topicId, stage) => handleOpenTopicInStage(topicId, stage)}
              onOpenCatalogue={() => handleSelectStage('catalogue')}
              onOpenQueue={() => handleSelectStage(1)}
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
              learnedHooks={workspace.learnedHooks}
              onUpdateLearnedHooks={(learnedHooks) =>
                setWorkspace((prev) => ({ ...prev, learnedHooks }))
              }
              learnedTemplates={workspace.learnedTemplates}
              onUpdateLearnedTemplates={(learnedTemplates) =>
                setWorkspace((prev) => ({ ...prev, learnedTemplates }))
              }
            />
          )}
        </main>
      </div>

      </>}

      <ScheduleSlotDialog
        open={quickScheduleTarget !== null}
        onClose={() => setQuickScheduleTarget(null)}
        topics={workspace.topics}
        pillars={workspace.pillars}
        runs={workspace.runs}
        config={schedule.config}
        platformReadiness={settings?.platformReadiness}
        editingSlot={quickScheduleTarget?.slot ?? null}
        initialTopicId={quickScheduleTarget?.topicId}
        initialPlatformId={quickScheduleTarget?.platform}
        onCreateSlot={schedule.createSlot}
        onUpdateSlot={schedule.updateSlot}
        onDeleteSlot={schedule.removeSlot}
        onResolveConflict={schedule.resolveConflict}
      />

      <UploadVideoModal
        simple={simpleUpload}
        returnEdit={returnEdit}
        readiness={settings?.platformReadiness}
        open={simpleUpload || stage4UploadOpen}
        topics={workspace.topics}
        pillars={workspace.pillars}
        defaultMode={simpleUpload ? "new" : "existing"}
        defaultTopicId={activeTopic.id}
        onComplete={(result) => {
          handleExternalUploadComplete(result);
          if (simpleUpload) {
            if (!advanced) switchWorkspace(true);
            // A returned edit gets the full file report before any channels are selected.
            const reviewFile = result.editedCopy !== undefined;
            handleSelectStage(reviewFile ? 4 : 5);
            setDestinations(reviewFile ? [] : result.destinations ?? []);
            setSimpleTopic(reviewFile ? null : result.topicId);
          }
        }}
        onClose={() => { setStage4UploadOpen(false); setSimpleUpload(false); setReturnEdit(undefined); }}
      />

      <DeleteTopicDialog
        topic={deleteTarget}
        pillar={deleteTarget ? workspace.pillars.find((p) => p.id === deleteTarget.pillarId) : undefined}
        run={deleteTarget ? workspace.runs[deleteTarget.id] : undefined}
        scheduledSlots={
          deleteTarget ? schedule.slots.filter((s) => s.topicId === deleteTarget.id) : []
        }
        totalTopicsCount={workspace.topics.length}
        canDeleteArtifacts={isAdmin}
        onDelete={handleConfirmDeleteTopic}
        onArchive={handleArchiveTopic}
        onClose={() => setDeleteTarget(null)}
      />

      <ImportConfirmDialog
        open={pendingImport !== null}
        fileName={pendingImport?.fileName ?? ''}
        counts={pendingImport?.counts ?? { topics: 0, pillars: 0, runs: 0 }}
        busy={importBusy}
        error={importError}
        onConfirm={() => void confirmImport()}
        onCancel={() => {
          setPendingImport(null);
          setImportError(null);
        }}
      />

      <OnboardingModal
        open={advanced && onboardingOpen}
        onClose={closeOnboarding}
        onOpenCampaigns={() => {
          closeOnboarding();
          switchWorkspace(false);
        }}
        onOpenPillarsAdmin={() => {
          closeOnboarding();
          openAdmin('pillars-topics');
        }}
        onOpenTopics={() => {
          closeOnboarding();
          handleSelectStage(1);
        }}
        onOpenPlaybook={() => {
          closeOnboarding();
          handleSelectStage('playbook');
        }}
      />
    </div>
  );
}

export default function App({ onSignOut, focusHeadingOnMount = false }: { onSignOut: () => Promise<void>; focusHeadingOnMount?: boolean }) {
  const user = useSessionUser();
  const { workspace, setWorkspace, syncState, sync, retryLoad, setView } = useWorkspaceSync(user);
  // Send the last edits while the session is still valid; whatever cannot be sent stays stored for the next sign-in.
  const signOut = async () => {
    await sync.flush();
    await onSignOut();
  };

  if (!workspace) {
    if (syncState.status === 'error') {
      return (
        <main className="min-h-screen bg-[var(--color-background)] p-8 text-[var(--color-on-surface)]">
          <div role="alert" data-testid="workspace-load-error" className="ember-alert ember-alert-error max-w-xl">
            <AlertTriangle className="size-4 shrink-0 mt-0.5" />
            <div className="min-w-0">
              <p className="break-words">{syncState.lastError?.message ?? 'The studio could not load the workspace from the server.'}</p>
              {syncState.lastError?.correlationId && (
                <p className="mt-1 text-xs">Correlation id: {syncState.lastError.correlationId}</p>
              )}
              <button type="button" className="mt-3 underline" onClick={retryLoad}>Retry</button>
            </div>
          </div>
        </main>
      );
    }
    return (
      <main
        data-testid="workspace-loading"
        className="min-h-screen bg-[var(--color-background)] p-8 text-[var(--color-on-surface)]"
      >
        Loading the studio workspace…
      </main>
    );
  }

  return (
    <StudioWorkspace
      workspace={workspace}
      setWorkspace={setWorkspace}
      syncState={syncState}
      sync={sync}
      setView={setView}
      onSignOut={signOut}
      focusHeadingOnMount={focusHeadingOnMount}
    />
  );
}
