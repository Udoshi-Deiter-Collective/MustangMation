import type { TextProviderId } from './admin';

export type TopicTemplateFormat = 'doc' | 'xls' | 'md';

export const ALLOWED_TOPIC_UPLOAD_EXTENSIONS = [
  '.pdf',
  '.md',
  '.markdown',
  '.xls',
  '.xlsx',
  '.doc',
  '.docx',
] as const;

export type TopicUploadExtension = (typeof ALLOWED_TOPIC_UPLOAD_EXTENSIONS)[number];

export interface ParsedPillarDraft {
  name: string;
  suggestedCode?: string;
  matchedPillarId?: number;
  matchedPillarCode?: string;
  matchedPillarName?: string;
}

export interface ParsedTopicDraft {
  id: string;
  pillarName: string;
  title: string;
  learningPearl: string;
  duplicateOfTopicCode?: string;
}

export type TopicImportSourceKind = 'pdf-text' | 'pdf-vision' | 'markdown' | 'spreadsheet' | 'word';

export interface TopicParseResult {
  filename: string;
  sourceKind: TopicImportSourceKind;
  pageCount?: number;
  provider: TextProviderId;
  providerLabel: string;
  model: string;
  pillars: ParsedPillarDraft[];
  topics: ParsedTopicDraft[];
  warnings: string[];
}

export type TopicParseProgressPhase =
  | 'uploading'
  | 'extracting'
  | 'rendering'
  | 'parsing'
  | 'finalizing';

export interface TopicParseProgressEvent {
  type: 'progress';
  phase: TopicParseProgressPhase;
  percent: number;
  message: string;
  provider: TextProviderId;
  providerLabel: string;
  model: string;
  currentBatch?: number;
  totalBatches?: number;
}

export type TopicParseStreamEvent =
  | TopicParseProgressEvent
  | { type: 'result'; data: TopicParseResult }
  | {
      type: 'error';
      error: string;
      category?: string;
      retryable?: boolean;
      correlationId?: string;
    };

export interface CommitTopicImportItem {
  pillarName: string;
  title: string;
  learningPearl: string;
}

export interface CommitTopicImportRequest {
  placement: 'top' | 'bottom';
  items: CommitTopicImportItem[];
}

export interface CommitTopicImportResponse {
  createdPillars: Array<{ id: number; code: string; name: string }>;
  matchedPillars: Array<{ id: number; code: string; name: string }>;
  createdTopics: Array<{ id: number; topicCode: string; pillarId: number; title: string }>;
  firstTopicId?: number;
}
