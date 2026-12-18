/**
 * One-time adoption of media rendered before Phase 4 (D-16, D-13).
 *
 * Existing masters, voiceovers and ready clips become legacy version 1 under their existing file names. Their
 * baseline revisions are taken from the CURRENT run, so a run that matched its files yesterday is current today
 * (D-16 adoption decision); anything already out of date before the upgrade cannot be detected and is documented in
 * HANDOFF (04-20). Pending clips become resume-only jobs.
 *
 * Migrated approvals (P2 CR-01): a storyboard whose run says "approved" gets a migrated approval row ONLY from genuine
 * pre-Phase-4 data: the one-time boot adoption (every run that existed before approvals were tracked) and an admin
 * workspace import (a file whose approvals were never in this ledger). The per-topic adoption that runs on every
 * provenance read and render never mints one: by then `verificationStatus` is just a workspace field any editor can
 * write, and turning it into an approval would fabricate history in an append-only ledger.
 *
 * Adoption only reads the filesystem: no file is ever renamed, rewritten or deleted.
 *
 * Account workspaces: the one-time boot adoption covers the original library (LEGACY_WORKSPACE_ID) only, which holds
 * every pre-Phase-4 render and approval. The per-topic adoption runs in the caller's workspace and reads only that
 * workspace's data directory, so a new account's starter Topic 013 never inherits the original library's versions,
 * clips or approvals, while an account created before the upgrade still gets its own earlier files adopted.
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import type { ProductionRun, TopicItem } from '../../src/types/pipeline';
import type { WorkspaceData } from '../../src/types/storage';
import { getProductionSettings } from '../adminSettings';
import { toStorageError } from '../db/errors';
import { PROVENANCE_ADOPTION_LOCK } from '../db/locks';
import { withWriterLock, type Sql, type TxSql } from '../db/pool';
import { json } from '../db/runRows';
import { readItem, readSnapshotIn } from '../db/workspaceRepository';
import { LEGACY_WORKSPACE_ID, workspaceId } from '../db/workspaceScope';
import { getLogger } from '../logger';
import { getRequestContext, newCorrelationId, runWithContext } from '../requestContext';
import { assertSafeFilename, assertSafeTopicCode, getRendersRootDir, resolveConfinedPath } from '../storage';
import {
  jobFingerprint, masterInputRevision, runRevisions, sceneNarrationHashes, storyboardApprovalRevision, voiceoverFingerprint,
  type MasterVoiceoverInput,
} from './revisions';

export interface AdoptionReport { topics: number; versions: number; resumeJobs: number; approvals: number; skipped?: 'locked' | 'done' }

const ADOPTION_LABEL = 'Studio upgrade';
const MIGRATED_APPROVAL_LABEL = 'Approved before approvals were tracked';
const IMPORTED_APPROVAL_LABEL = 'Approved in an imported workspace';
const TASK_ID_RE = /^[0-9a-f-]{36}$/i;
const META_KEY = 'provenance_adopted_at';

const empty = (): AdoptionReport => ({ topics: 0, versions: 0, resumeJobs: 0, approvals: 0 });

function topicDir(code: string, dataDir?: string): string {
  return resolveConfinedPath(getRendersRootDir(dataDir), `topic_${code}`);
}

function routedVoiceoverProvider(): 'studio' | 'gemini' | 'elevenlabs' {
  try {
    return getProductionSettings().routing.voiceover;
  } catch {
    // Admin settings not loaded (tests, early boot): the local synthesiser, as currentVoiceoverSettings does.
    return 'studio';
  }
}

function fileExists(dir: string, filename: string): boolean {
  try {
    return fs.statSync(resolveConfinedPath(dir, assertSafeFilename(filename))).isFile();
  } catch {
    return false;
  }
}

interface LegacyClip { taskId?: unknown; sceneNumber?: unknown; provider?: unknown; status?: unknown; filename?: unknown }

function readLegacyClips(dir: string, code: string): Array<{ scene: number; clip: LegacyClip }> {
  const clipsDir = resolveConfinedPath(dir, '.clips');
  let names: string[];
  try {
    names = fs.readdirSync(clipsDir);
  } catch {
    return [];
  }
  const out: Array<{ scene: number; clip: LegacyClip }> = [];
  for (const name of names.sort()) {
    const match = /^scene-(\d{1,2})\.json$/.exec(name);
    if (!match) continue;
    const scene = Number(match[1]);
    try {
      const clip = JSON.parse(fs.readFileSync(resolveConfinedPath(clipsDir, name), 'utf8')) as LegacyClip;
      if (scene < 1 || scene > 32 || typeof clip !== 'object' || clip === null) throw new Error('invalid clip metadata');
      out.push({ scene, clip });
    } catch (err) {
      getLogger().warn({ topicCode: code, file: name, err: (err as Error).message }, 'legacy clip metadata skipped');
    }
  }
  return out;
}

interface AdoptOptions { dataDir?: string; migrateApproval: boolean }

async function adoptTopic(tx: TxSql, topic: TopicItem, run: ProductionRun, opts: AdoptOptions): Promise<AdoptionReport> {
  const { dataDir } = opts;
  const report = empty();
  const code = assertSafeTopicCode(topic.topicCode);
  const scope = workspaceId();
  const [{ n }] = await tx<{ n: number }[]>`select count(*)::int as n from studio.artifact_versions
    where workspace_id = ${scope} and topic_code = ${code}`;
  if (n > 0) return report;

  const dir = topicDir(code, dataDir);
  const scenes = run.stage3?.scenes ?? [];
  const revisions = runRevisions(run, topic.title);
  const [{ published }] = await tx<{ published: boolean }[]>`select exists(
    select 1 from studio.publish_receipts where workspace_id = ${scope} and topic_id = ${topic.id} and deleted_at is null and status is distinct from 'failed') as published`;

  const insert = async (row: {
    kind: 'master' | 'voiceover' | 'clip'; scene: number | null; filename: string; status: 'active' | 'failed';
    fingerprint?: string | null; storyboard?: string | null; voiceover?: string | null; captions?: string | null;
    visuals?: string | null; input?: string | null; provider?: string | null; details: Record<string, unknown>; published?: boolean;
  }): Promise<number> => {
    const [{ id }] = await tx<{ id: string }[]>`insert into studio.artifact_versions
      (workspace_id, topic_code, kind, scene_number, version, filename, status, legacy, fingerprint, storyboard_revision, voiceover_revision,
       caption_revision, visual_revision, input_revision, provider, created_by, created_by_label, details, published_at)
      values (${scope}, ${code}, ${row.kind}, ${row.scene}, 1, ${row.filename}, ${row.status}, true, ${row.fingerprint ?? null},
        ${row.storyboard ?? null}, ${row.voiceover ?? null}, ${row.captions ?? null}, ${row.visuals ?? null}, ${row.input ?? null},
        ${row.provider ?? null}, null, ${ADOPTION_LABEL}, ${json(tx, { adoptedFrom: 'legacy-file', ...row.details })},
        ${row.published ? new Date() : null})
      returning id`;
    report.versions += 1;
    return Number(id);
  };

  // Voiceover.
  let voiceover: MasterVoiceoverInput | null = null;
  const voFile = `VID_${code}_voiceover.wav`;
  if (run.stage4?.ttsGeneratedAt && fileExists(dir, voFile)) {
    const fingerprint = voiceoverFingerprint(scenes, {
      provider: run.stage4.ttsProvider ?? 'studio',
      voice: run.stage4.audioDirection?.voiceName ?? 'Kore',
      style: run.stage4.audioDirection?.voicePersona ?? '',
      model: null,
      elevenLabsVoiceId: null,
    });
    const id = await insert({
      kind: 'voiceover', scene: null, filename: voFile, status: 'active', fingerprint, provider: run.stage4.ttsProvider ?? 'studio',
      voiceover: revisions?.narration ?? null, details: { sceneNarration: sceneNarrationHashes(scenes) },
    });
    voiceover = { versionId: id, fingerprint };
  }

  // Master.
  const render = run.stage4?.masterRender;
  if (render && fileExists(dir, render.filename)) {
    const passed = render.report?.passedAllHardChecks === true;
    const input = revisions
      ? masterInputRevision({
          storyboard: revisions.storyboard, captions: revisions.captions, visuals: revisions.visuals, narration: revisions.narration,
          // Same derivation as currentMasterInputs: the routed provider, so an adopted master is current after the upgrade.
          voiceover: voiceover ?? { local: { provider: routedVoiceoverProvider() } },
          captionProvider: render.captionProvider ?? 'studio',
        })
      : null;
    await insert({
      kind: 'master', scene: null, filename: render.filename, status: passed ? 'active' : 'failed', provider: render.source ?? 'studio-render',
      storyboard: revisions?.storyboard, voiceover: revisions?.narration, captions: revisions?.captions, visuals: revisions?.visuals, input,
      details: { passedAllHardChecks: passed, narration: render.narration }, published,
    });
  }

  // Clips.
  for (const { scene, clip } of readLegacyClips(dir, code)) {
    const provider = clip.provider === 'runway' || clip.provider === 'veo' ? clip.provider : null;
    if (clip.status === 'ready' && typeof clip.filename === 'string' && provider) {
      let safe: string;
      try { safe = assertSafeFilename(clip.filename); } catch { getLogger().warn({ topicCode: code, scene }, 'legacy clip filename skipped'); continue; }
      if (!fileExists(dir, safe)) continue;
      await insert({ kind: 'clip', scene, filename: safe, status: 'active', provider, details: {} });
    } else if (clip.status === 'pending' && provider && typeof clip.taskId === 'string' && TASK_ID_RE.test(clip.taskId)) {
      await tx`insert into studio.jobs
        (id, workspace_id, kind, topic_id, topic_code, scene_number, state, fingerprint, serial_key, paid, provider, params, step, provider_task_id,
         spent_at, created_by_label, created_via)
        values (${randomUUID()}, ${scope}, 'scene_clip', ${topic.id}, ${code}, ${scene}, 'queued',
          ${jobFingerprint('scene_clip', code, { scene, taskId: clip.taskId })}, ${`clip:${code}:${scene}`}, true, ${provider},
          ${json(tx, { resumeOnly: true })}, 'processing', ${clip.taskId}, now(), ${ADOPTION_LABEL}, 'adoption')
        on conflict do nothing`;
      report.resumeJobs += 1;
    }
  }

  // Migrated storyboard approval (D-13): boot adoption only, see the header.
  if (opts.migrateApproval && run.stage3?.verificationStatus === 'approved' && scenes.length > 0) {
    // Topics without media have no version rows to mark them adopted, so guard against re-inserting on every call.
    const inserted = await tx`insert into studio.approvals (workspace_id, topic_id, stage, revision, approved_by, approved_by_label, source, details)
      select ${scope}, ${topic.id}, 'storyboard', ${storyboardApprovalRevision(run.format, scenes)}, null, ${MIGRATED_APPROVAL_LABEL}, 'migrated',
        ${json(tx, { adoptedFrom: 'legacy-approval' })}
      where not exists (select 1 from studio.approvals where workspace_id = ${scope} and topic_id = ${topic.id})
      returning id`;
    report.approvals += inserted.length;
  }

  if (report.versions + report.resumeJobs + report.approvals > 0) report.topics = 1;
  return report;
}

function add(a: AdoptionReport, b: AdoptionReport): AdoptionReport {
  return { topics: a.topics + b.topics, versions: a.versions + b.versions, resumeJobs: a.resumeJobs + b.resumeJobs, approvals: a.approvals + b.approvals };
}

export async function adoptLegacyArtifacts(sql: Sql, opts: { dataDir?: string } = {}): Promise<AdoptionReport> {
  // The original library only, whatever context the caller runs in: its snapshot, its data directory, its rows.
  const context = { ...(getRequestContext() ?? { correlationId: newCorrelationId(), user: null }), workspaceId: LEGACY_WORKSPACE_ID };
  return runWithContext(context, () => adoptLegacyLibrary(sql, opts));
}

async function adoptLegacyLibrary(sql: Sql, opts: { dataDir?: string }): Promise<AdoptionReport> {
  try {
    return await sql.begin(async (tx) => {
      const [{ locked }] = await tx<{ locked: boolean }[]>`select pg_try_advisory_xact_lock(${PROVENANCE_ADOPTION_LOCK}) as locked`;
      if (!locked) return { ...empty(), skipped: 'locked' as const };
      const [marker] = await tx<{ key: string }[]>`select key from studio.studio_meta where key = ${META_KEY}`;
      if (marker) return { ...empty(), skipped: 'done' as const };
      // The writer lock makes the snapshot consistent with every change-feed writer.
      await withWriterLock(tx);
      const snap = await readSnapshotIn(tx);
      const runs = snap.workspace.runs as unknown as Record<number, ProductionRun>;
      let total = empty();
      for (const topic of snap.workspace.topics) {
        const run = runs[topic.id];
        if (run) total = add(total, await adoptTopic(tx, topic, run, { dataDir: opts.dataDir, migrateApproval: true }));
      }
      await tx`insert into studio.studio_meta (key, value) values (${META_KEY}, ${json(tx, { at: new Date().toISOString(), ...total })})
        on conflict (key) do update set value = excluded.value, updated_at = now()`;
      return total;
    });
  } catch (err) {
    throw toStorageError(err);
  }
}

/**
 * Adopts the media of one topic that has no version rows yet, e.g. a workspace imported after boot. It never mints an
 * approval (P2 CR-01): approvals for imported runs are written by the import itself (adoptImportedApprovals).
 */
export async function adoptTopicIfNeeded(sql: Sql, topicId: number, opts: { dataDir?: string } = {}): Promise<AdoptionReport> {
  try {
    return await sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(${PROVENANCE_ADOPTION_LOCK})`;
      const topicItem = await readItem(tx, 'topic', topicId);
      const runItem = await readItem(tx, 'run', topicId);
      if (!topicItem?.value || !runItem?.value) return empty();
      return adoptTopic(tx, topicItem.value as TopicItem, runItem.value as ProductionRun, { dataDir: opts.dataDir, migrateApproval: false });
    });
  } catch (err) {
    throw toStorageError(err);
  }
}

/**
 * Carries the storyboard approvals of an admin workspace import into the ledger (compatibility: an older
 * workspace.json restored with db:import or the import dialog must not lose its approvals). Runs inside the import
 * transaction, so the rows commit or roll back with the import. A topic whose latest storyboard approval already
 * covers the imported revision gets nothing new, so re-importing an export of this studio adds no rows.
 */
export async function adoptImportedApprovals(tx: TxSql, data: WorkspaceData, opts: { source: 'import' | 'cli' }): Promise<number> {
  const runs = data.runs as unknown as Record<number, ProductionRun | undefined>;
  let inserted = 0;
  for (const topic of data.topics) {
    const run = runs[topic.id];
    const scenes = run?.stage3?.scenes ?? [];
    if (!run || run.stage3?.verificationStatus !== 'approved' || scenes.length === 0) continue;
    const revision = storyboardApprovalRevision(run.format, scenes);
    const rows = await tx`insert into studio.approvals (workspace_id, topic_id, stage, revision, approved_by, approved_by_label, source, details)
      select ${workspaceId()}, ${topic.id}, 'storyboard', ${revision}, null, ${IMPORTED_APPROVAL_LABEL}, 'migrated',
        ${json(tx, { adoptedFrom: 'workspace-import', importSource: opts.source })}
      where (select revision from studio.approvals where workspace_id = ${workspaceId()} and topic_id = ${topic.id} and stage = 'storyboard'
             order by approved_at desc, id desc limit 1) is distinct from ${revision}
      returning id`;
    inserted += rows.length;
  }
  return inserted;
}
