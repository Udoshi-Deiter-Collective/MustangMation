import type { Campaign, Shot, Variant, VariantSequence } from './model';

export function rowNarration(row: Variant) {
  return [...new Set([row.headline.trim(), row.body.trim(), row.cta.trim()].filter(Boolean))]
    .map((s) => (/[.!?。！？؟]$/u.test(s) ? s : s + '.'))
    .join(' ');
}

// Only exact repetitions follow the opening automatically. Never perform a
// substring replacement inside an editor's independently written claim.
export function sequenceVersion(c: Campaign, row: Variant, data: VariantSequence): Campaign {
  const first = c.shots[0];
  const product = data.product?.trim() || row.headline;
  const substitute = (value: string, body = false) => {
    if (!value) return value;
    if (body && value === first.body) return row.body;
    if (value === first.headline) return row.headline;
    if (value === c.product) return product;
    if (value === first.body) return row.body;
    if (value === c.cta) return row.cta;
    return value;
  };
  const shots = c.shots.map((s, i): Shot => {
    const override = data.scenes?.find((o) => o.number === i + 1);
    const media = override?.media || (s.media === first.media && row.media) || s.media;
    const headline = i === 0 ? row.headline : override?.headline || substitute(s.headline) || row.headline;
    const asBody = headline.length > 120;
    const body = i === 0 ? row.body : (override?.body ?? (asBody ? headline : substitute(s.body, true)));
    const productLayer = data.productImage
      ? { ...(s.productLayer ?? { motion: 'Still' as const, shadow: 0.35 }), asset: data.productImage }
      : s.productLayer;
    return {
      ...s,
      headline: asBody ? row.headline : headline,
      body,
      media,
      clipVolume: undefined,
      ...(s.media !== media && { clipEnd: undefined, start: 0 }),
      ...(productLayer && { productLayer }),
    };
  });
  const narration = data.narration?.trim() || rowNarration(row);
  const brief = [product, ...shots.flatMap((shot) => [shot.headline, shot.body]), row.cta]
    .filter(Boolean)
    .join('\n')
    .slice(0, 4000);
  return {
    ...c,
    brief,
    product,
    shots,
    cta: row.cta,
    url: row.url?.trim() || c.url,
    voice: null,
    captionTrack: undefined,
    narration,
    alt: row.alt?.trim() || [product, row.body].filter(Boolean).join(' — ').slice(0, 400),
    ...(row.locale.trim() && { market: row.locale.trim() }),
  };
}
