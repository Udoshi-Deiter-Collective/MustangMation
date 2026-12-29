import { createContext, useContext } from 'react';
import type { SessionUser, SettingsSummary } from '../types/auth';
import type { PublishPlatformId } from '../types/admin';
import type { PipelineStage } from '../types/pipeline';
import type { CampaignClient, Review } from './client';
import type { Asset, BrandKit, Campaign, Capabilities, Library, Project, Kit } from './model';

// The handoff never persists credentials or drafts in browser storage. It lives
// for one sign-in and is cleared before switching to another account.
export const DraftTransfer = createContext<{
  file?:File;
  continueWith:(file:File)=>void;
  clear:()=>void;
} | null>(null);

export type Page = 'create' | 'campaigns' | 'templates' | 'brands' | 'media' | 'reviews' | 'publish' | 'help';
export interface Production {
  user: SessionUser;
  settings?: SettingsSummary | null;
  syncNotice?: string | null;
  open: (stage: PipelineStage, topic?: number) => void;
  upload: () => void;
  uploadEdit: (info:import('../utils/editReturn').EditReturn) => void;
  channels?: () => void;
  account: () => void;
  admin?: () => void;
  signOut: () => Promise<void>;
  installBoard: (topic: number, draft:import('./storyPlan').StoryPlan)=>Promise<void>;
  produce: (campaign: Campaign, media: File[], publicTitle?: string) => Promise<number>;
  listBriefs: () => ReturnType<typeof import('./productionQueue').briefSearchTarget>[];
  masters: Record<string,{ topic:number; revision:number; passed:boolean }>;
  publish: (campaign: Project, file: File, platforms: PublishPlatformId[], signal:AbortSignal) => Promise<void>;
}
export interface Creative {
  composer:import('./useComposer').Composer;
  client: CampaignClient;
  production?: Production;
  page: Page;
  library: Library;
  reviews: Review[];
  capabilities: Capabilities;
  go: (page: Page) => void;
  open: (project: Project) => void;
  create: (content: Campaign) => Promise<void>;
  saved: (project: Project) => void;
  saveTemplate: (content: Campaign) => Promise<void>;
  saveKit: (content: BrandKit, previous?: Kit) => Promise<void>;
  remove: (doc: Kit | Project) => Promise<void>;
  addAsset: (asset: Asset) => void;
  upload: (files: File[]) => Promise<Asset[]>;
  removeAsset: (asset: Asset) => Promise<void>;
  refreshReviews: () => Promise<void>;
  toast: (message: string, error?: boolean) => void;
  signIn: () => void;
  confirm: (options: { title: string; body: string; yes: string; danger?: boolean }) => Promise<boolean>;
}

export const Studio = createContext<Creative | null>(null);
export function useCreative() {
  const ctx = useContext(Studio);
  if (!ctx) throw new Error('Open the creative workspace first.');
  return ctx;
}
