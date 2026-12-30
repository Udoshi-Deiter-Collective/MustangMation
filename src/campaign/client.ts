import { translationInput, type LocalCopy } from './localization';
import { canonicalMediaType, detectMediaType, wavTypes } from './mediaType';
import { studioRequest, studioUserHeaders, notifySessionEvents, newIdempotencyKey } from '../utils/studioRequest';
import {
  emptyLibrary, mediaUrl, type Asset, type BrandKit, type Campaign, type Capabilities, type DocumentRecord,
  type Library, type Project, type Kit, projectAssets,
} from './model';

export type LinkedProduct = { title: string; description: string; brand: string; url: string; asset?: Asset };
export type WriterOutput = { headline: string; body: string; cta: string; narration: string };
export type Review = {
  id: string; documentId: string; revision: number; requested: string;
  decision: 'approve' | 'changes' | null; feedback: string; outgoing: boolean; title: string;
  person: string; outdated: boolean;
};
export type ReviewDoc = { content: Campaign; assets: Asset[]; revision: number };
export type Source = (id: string) => string;

// Keep guest files in this tab. Neither guest files nor authenticated audio
// have to be fetched back from an object URL for trimming or mixing.
const guestFiles = new WeakMap<Asset, File>();
export async function fetchFile(asset:Asset, url:string, signal?:AbortSignal) {
  signal?.throwIfAborted();
  const local = guestFiles.get(asset);
  if (local) return local;
  if (!url.startsWith('/api/campaigns/')) throw new Error('Choose this file again from the media library.');
  const response = await fetch(url, { headers: studioUserHeaders(url), signal, cache:'no-store' });
  if (!response.ok) throw new Error('Unable to load ' + asset.name + '. Refresh your library.');
  return new File([await response.blob()],asset.name,{type:asset.mime});
}

export const visualAccept = 'image/jpeg,image/png,image/webp,video/mp4,video/webm';
export const audioAccept = [...wavTypes, 'audio/mpeg', 'audio/mp4', 'audio/webm', 'audio/ogg'].join(',');
export const logoAccept = 'image/jpeg,image/png,image/webp';
export const noProviders: Capabilities = { copy: false, voice: false, image: false, localVoice: false };
export const messageOf = (error: unknown) => error instanceof Error ? error.message : 'Please retry this operation.';
const prefix = '/api/campaigns';
export const docPath = (id: string) => prefix + '/documents/' + id;

async function binary(url: string, body: Blob, type: string, extra: Record<string,string> = {}, signal?: AbortSignal) {
  const response = await fetch(url, {
    method: 'POST', headers: { 'Content-Type': type, 'X-Studio-Request': '1', ...studioUserHeaders(url), ...extra },
    body, signal, cache: 'no-store',
  });
  if (response.ok) return response;
  const info = await response.json().catch(() => ({}));
  notifySessionEvents(url, response.status, info.code, response.headers.get('X-Correlation-Id'));
  throw new Error(info.error || 'Could not transfer media. Check the file size and try again.');
}

export async function finishVideo(body: Blob, signal: AbortSignal, master?: Pick<Project,'id'|'revision'>) {
  const suffix = master ? '?' + new URLSearchParams({campaign:master.id,revision:String(master.revision)}) : '';
  const response = await binary(prefix + '/encode' + suffix, body, body.type, {}, signal);
  return response.blob();
}

// A public visitor can use templates and local files without a credential or
// server write. The scratch library and object URLs expire when the tab closes.
export class CampaignClient {
  private scratch = emptyLibrary();
  private blobs = new Map<string, string>();
  private past = new Map<string, Project[]>();
  readonly signedIn: boolean;
  constructor(signedIn: boolean) { this.signedIn = signedIn; }
  source: Source = id => this.blobs.get(id) ?? mediaUrl(id);
  dispose() {
    this.blobs.forEach(url => URL.revokeObjectURL(url));
    this.blobs.clear();
  }
  async load(): Promise<Library & { capabilities: Capabilities }> {
    if (!this.signedIn) return { ...this.scratch, capabilities: noProviders };
    return studioRequest(prefix);
  }
  async save<T extends Campaign | BrandKit>(id: string, content: T, revision: number): Promise<DocumentRecord<T>> {
    const kind = 'shots' in content ? 'campaign' : 'brand';
    if (this.signedIn) return studioRequest(docPath(id), 'PUT', { content, revision, kind });
    const doc = { id, content, revision: revision + 1, updated: new Date().toISOString(), approved: null };
    if (kind === 'campaign') {
      const old = this.scratch.campaigns.find(p => p.id === id);
      if (old) this.past.set(id, [old, ...(this.past.get(id) ?? [])].slice(0, 20));
      this.scratch.campaigns = [doc as Project, ...this.scratch.campaigns.filter(p => p.id !== id)];
    } else {
      this.scratch.brands = [doc as Kit, ...this.scratch.brands.filter(p => p.id !== id)];
    }
    return doc;
  }
  async saveTemplate(content: Campaign): Promise<Project> {
    const id=crypto.randomUUID();
    if (this.signedIn) return studioRequest(docPath(id),'PUT',{kind:'template',content,revision:0});
    const doc={id,content,revision:1,approved:null,updated:new Date().toISOString()};
    this.scratch.templates=[doc,...this.scratch.templates];
    return doc;
  }
  async versions(id: string): Promise<Project[]> {
    return this.signedIn ? studioRequest(docPath(id) + '/versions') : this.past.get(id) ?? [];
  }
  async remove(doc: Project | Kit) {
    if (this.signedIn) return studioRequest<void>(docPath(doc.id), 'DELETE', { revision: doc.revision });
    this.scratch.campaigns = this.scratch.campaigns.filter(p => p.id !== doc.id);
    this.scratch.templates = this.scratch.templates.filter(p=>p.id!==doc.id);
    this.scratch.brands = this.scratch.brands.filter(p => p.id !== doc.id);
    this.past.delete(doc.id);
  }
  async upload(file: File): Promise<Asset> {
    if (!file.size || file.size > 64 * 1024 * 1024) throw new Error('Choose a non-empty file up to 64 MiB.');
    if (![...visualAccept.split(','), ...audioAccept.split(',')].includes(file.type)) throw new Error('Choose a supported photo, video or audio file.');
    const type = canonicalMediaType(file.type);
    if (type === 'audio/wav') {
      const header = new Uint8Array(await file.slice(0, 12).arrayBuffer());
      if (detectMediaType(header, file.type) !== type) throw new Error('Choose a valid WAV recording.');
      if (type !== file.type) file = new File([file], file.name, { type, lastModified: file.lastModified });
    }
    if (this.signedIn) {
      const url = prefix + '/assets?name=' + encodeURIComponent(file.name);
      const response = await binary(url, file, 'application/octet-stream', { 'X-Asset-Type': file.type });
      return response.json();
    }
    const asset: Asset = {
      name: file.name, id: crypto.randomUUID(), mime: file.type, created: new Date().toISOString(), bytes: file.size, origin: 'Local file',
    };
    guestFiles.set(asset,file);
    this.blobs.set(asset.id, URL.createObjectURL(file));
    this.scratch.assets = [asset, ...this.scratch.assets];
    return asset;
  }
  async removeAsset(id: string) {
    if (this.signedIn) return studioRequest<void>(prefix + '/assets/' + id, 'DELETE');
    const docs = [...this.scratch.brands, ...this.scratch.campaigns, ...this.scratch.templates, ...Array.from(this.past.values()).flat()];
    if (docs.some(d => projectAssets(d.content).includes(id))) throw new Error('This asset is used in a design or a saved version.');
    this.scratch.assets = this.scratch.assets.filter(a => a.id !== id);
    URL.revokeObjectURL(this.blobs.get(id) || '');
    this.blobs.delete(id);
  }
  async approve(doc: Project): Promise<Project> {
    if (this.signedIn) return studioRequest(docPath(doc.id) + '/approve', 'POST', { revision: doc.revision });
    const approved = { ...doc, approved: new Date().toISOString() };
    this.scratch.campaigns = this.scratch.campaigns.map(d => d.id === doc.id ? approved : d);
    return approved;
  }
  async reviews(): Promise<Review[]> {
    return this.signedIn ? studioRequest(prefix + '/reviews') : [];
  }
  review(id: string): Promise<ReviewDoc> { return studioRequest(prefix + '/reviews/' + id); }
  requestReview(doc: Project, email: string) {
    return studioRequest(docPath(doc.id) + '/review', 'POST', { revision: doc.revision, email: email.trim() });
  }
  revokeReview(id: string) { return studioRequest<void>(prefix + '/reviews/' + id, 'DELETE'); }
  respond(id: string, decision: 'approve' | 'changes', feedback: string) {
    return studioRequest<void>(prefix + '/reviews/' + id, 'POST', { decision, feedback });
  }
  product(url: string, includeImage: boolean) { return studioRequest<LinkedProduct>(prefix + '/product', 'POST', { url, includeImage }); }
  private generate<T>(input: object) {
    return studioRequest<T>(prefix + '/generate', 'POST', input, { idempotencyKey: newIdempotencyKey(), networkRetries: 0 });
  }
  async generateImage(instruction: string, format: Campaign['format'], reference: string | null) {
    return (await this.generate<{asset: Asset}>({ task: 'image', instruction, format, reference, confirmed: true })).asset;
  }
  async previewSpeech(text: string, signal: AbortSignal) {
    if (!this.signedIn) throw new Error('Sign in to preview the local voice.');
    const body = new Blob([JSON.stringify({ text })], {type:'application/json'});
    const result = await binary(prefix + '/readthrough', body, body.type, {}, signal);
    return result.blob();
  }
  async generateVoice(text: string, local: boolean, voice: string) {
    return (await this.generate<{asset: Asset}>({ task: 'voice', text, local, voice, confirmed: !local })).asset;
  }
  async translate(c:Campaign, market:string) {
    return (await this.generate<{translation:LocalCopy}>({
      task:'translate',confirmed:true,input:translationInput(c,market),
    })).translation;
  }
  async generateCopy(c: Campaign, locale = c.market || '') {
    const { product, industry, audience, brief, duration, goal, cta } = c;
    const { headline, body } = c.shots[0];
    const { name, tone, avoid } = c.brand;
    return (await this.generate<{copy: WriterOutput}>({
      task: 'copy', confirmed: true, input: {
        product, brand: name, industry, audience, brief, duration, goal, headline, body, tone, avoid, cta, locale,
      },
    })).copy;
  }
}

export const reviewSource = (id: string): Source => key => mediaUrl(key).replace('/api/campaigns/assets/', prefix + '/reviews/' + id + '/assets/');
