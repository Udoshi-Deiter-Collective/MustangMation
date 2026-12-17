import type { PipelineStage, PipelineWorkspaceState } from './pipeline';

export const SECTION_NAMES = ['banList', 'learnedHooks', 'learnedTemplates', 'abHypotheses', 'monetization'] as const;
export type SectionName = (typeof SECTION_NAMES)[number];
export type ItemKind = 'topic' | 'pillar' | 'run' | 'section';
export type ItemId = number | SectionName;
export type ItemKey = { kind: 'topic' | 'pillar' | 'run'; id: number } | { kind: 'section'; id: SectionName };
export type WorkspaceData = Omit<PipelineWorkspaceState, 'activeTopicId' | 'activeStage'>;
export interface ViewState { activeTopicId: number | null; activeStage: PipelineStage | null }
/** `base`/`next` omitted = the field is absent. `after` positions a new list member (null = at the start). */
export interface FieldChange { field: string; base?: unknown; next?: unknown; after?: string | null }
export interface FieldExpectation { field: string; base?: unknown }
export type ItemWrite =
  | { op: 'create'; kind: 'topic' | 'pillar' | 'run'; id: number; value: Record<string, unknown>; placement?: 'start' | 'end' }
  | { op: 'update'; kind: ItemKind; id: ItemId; baseVersion: number; changes: FieldChange[]; expect?: FieldExpectation[] }
  | { op: 'delete'; kind: 'topic' | 'pillar' | 'run'; id: number; baseVersion: number };
export interface FieldConflict { field: string; yours?: unknown; theirs?: unknown; base?: unknown }
export type ItemWriteResult =
  | { status: 'applied' | 'unchanged'; kind: ItemKind; id: ItemId; version: number; deleted: boolean; value: unknown | null }
  | { status: 'conflict'; kind: ItemKind; id: ItemId; version: number; deleted: boolean; value: unknown | null; conflicts: FieldConflict[] }
  | { status: 'rejected'; kind: ItemKind; id: ItemId; error: string };
export interface ItemVersions { topic: Record<number, number>; pillar: Record<number, number>; run: Record<number, number>; section: Partial<Record<SectionName, number>> }
export interface WorkspaceSnapshot { workspace: WorkspaceData; versions: ItemVersions; cursor: string }
export interface ItemChange { kind: ItemKind; id: ItemId; version: number; deleted: boolean; value: unknown | null }
export interface ChangeFeed { cursor: string; changes: ItemChange[]; hasMore: boolean }
export interface BatchResponse { results: ItemWriteResult[]; cursor: string; correlationId?: string }
export interface ImportResponse { snapshot: WorkspaceSnapshot; preImportBackup: string }
export interface IdReservation { kind: 'topic' | 'pillar'; id: number; topicCode?: string }
export const IDEMPOTENCY_HEADER = 'Idempotency-Key';
