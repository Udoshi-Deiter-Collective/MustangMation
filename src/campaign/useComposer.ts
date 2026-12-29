import { useState } from 'react';
import { creativeIntent } from './brief';
import { fromBrief, fromDirection, type Direction } from './catalog';
import { emptyCampaign, type Campaign, type Kind, type Format, type Library } from './model';

interface BriefDraft {
  brief: string;
  manualKind?: Kind;
  manualFormat?: Format;
  kitId: string;
  media: string[];
  industry: string;
  product: string;
  audience: string;
  advertiser: string;
  headline: string;
  offer: string;
  action: string;
  goal: Campaign['goal'] | '';
  url: string;
}

const initial: BriefDraft = {
  brief: '',
  kitId: '',
  media: [],
  industry: '',
  product: '',
  audience: '',
  advertiser: '',
  headline: '',
  offer: '',
  action: '',
  goal: '',
  url: '',
};
const defaultSize = (kind: Kind): Format => (kind === 'video' ? 'story' : 'square');

// Keep work in progress with this workspace, including when the user browses other
// pages for a kit or a template. No draft, link or media is shared between accounts.
export function useComposer(library: Library, create: (c: Campaign) => Promise<void>) {
  const [draft, setDraft] = useState(initial);
  const patch = (fields: Partial<BriefDraft>) => setDraft((prev) => ({ ...prev, ...fields }));
  const {
    manualKind,
    manualFormat,
    brief,
    media,
    kitId,
    product,
    industry,
    advertiser,
    audience,
    headline,
    offer,
    action,
    url,
    goal,
  } = draft;
  const attached = media.flatMap((id) => library.assets.find((a) => a.id === id) ?? []);
  const kit = library.brands.find((b) => b.id === kitId)?.content;
  const intent = creativeIntent(brief);
  const inferredKind =
    manualKind ?? intent.kind ?? (attached.length > 1 || attached[0]?.mime.startsWith('video/') ? 'video' : undefined);
  const kind = inferredKind ?? 'still';
  const format = manualFormat ?? intent.format ?? defaultSize(kind);
  const fields = [product, advertiser, audience, headline, offer, action].filter((v) => v.trim());
  const hasContent = Boolean(brief.trim() || attached.length || fields.length || kit || url || industry || goal);
  const active = Boolean(hasContent || manualKind || manualFormat);
  const reset = () => setDraft(initial);
  const selectKind = (item: Direction, filter: Kind | 'all') =>
    filter === 'all' ? (inferredKind ?? item.kind) : filter;
  const launch = async (option?: 'blank' | Direction) => {
    const look = typeof option === 'object' ? option : undefined;
    const mode = look?.kind ?? kind;
    const size = manualFormat ?? intent.format ?? defaultSize(mode);
    if (option === 'blank') {
      await create({ ...emptyCampaign(), format, kind, ...(kit ? { brand: kit } : {}) });
      // A separate blank canvas leaves any pending brief intact.
      return;
    }
    if (!hasContent && !look) {
      document.getElementById('vc-brief')?.focus();
      throw new Error('Describe your ad, attach a product or start with a blank canvas.');
    }
    if (mode === 'still' && attached.length > 1)
      throw new Error('Choose one visual for a still or switch to video for multiple scenes.');
    if (media.length !== attached.length) throw new Error('A visual was removed. Choose another visual on Create.');
    if (kitId && !kit) throw new Error('The selected brand kit was removed. Choose another kit on Create.');
    const c =
      !hasContent && look
        ? fromDirection(look, mode, size)
        : fromBrief({
            brief,
            kind: mode,
            format: size,
            media,
            kit,
            goal: goal || undefined,
            url,
            audience,
            industry,
            advertiser,
            headline,
            offer,
            action,
            look,
            product: product || (!brief.trim() && attached.length ? attached[0].name.replace(/\.\w+$/, '') : ''),
          });
    await create(c);
    // An upload or edit that arrived during the save belongs to the next draft.
    setDraft((current) => (current === draft ? initial : current));
  };
  return { draft, patch, kind, format, attached, kit, fields, active, hasContent, selectKind, launch, reset };
}

export type Composer = ReturnType<typeof useComposer>;
