import { applyVariant, type Campaign, type Variant, type VariantScene, type VariantSequence, timeline } from './model';
import { useCreative } from './studio';
import { Options, TextField, Toggle, Note } from './common';
import { rowNarration } from './sequence';
import type { Controls } from './inspector';

export function VariantScenes({
  controls,
  selected,
  update,
}: {
  controls: Controls;
  selected: Variant;
  update: (patch: Partial<Variant>) => void;
}) {
  const { confirm } = useCreative();
  const {
    edit: { c },
    clock,
    index,
  } = controls;
  const sequence = selected.sequence;
  const enable = async (yes: boolean) => {
    if (
      !yes &&
      sequence &&
      Object.keys(sequence).some((k) => !!sequence[k as keyof VariantSequence]) &&
      !(await confirm({
        title: 'Switch to an opening test?',
        body: 'This removes this variant’s product settings, transcript and later scene edits. It restores the original voice and clip audio.',
        yes: 'Use opening only',
      }))
    )
      return;
    clock.seek(0);
    update({ sequence: yes ? {} : undefined });
  };
  return (
    <>
      <Toggle label="Adapt the full ad" checked={!!sequence} onChange={(yes) => void enable(yes)} />
      {sequence && (
        <FullAd
          campaign={c}
          selected={selected}
          sequence={sequence}
          set={(patch) => update({ sequence: { ...sequence, ...patch } })}
          number={index + 1}
          select={(n) => clock.seek(timeline(c)[n - 1].start + 0.001)}
        />
      )}
    </>
  );
}

function FullAd({
  campaign: c,
  number,
  select,
  selected,
  sequence,
  set,
}: {
  campaign: Campaign;
  number: number;
  select: (number: number) => void;
  selected: Variant;
  sequence: VariantSequence;
  set: (patch: Partial<VariantSequence>) => void;
}) {
  const { library } = useCreative();
  const visuals = library.assets.filter((a) => !a.mime.startsWith('audio/'));
  const productImages = visuals.filter((a) => a.mime.startsWith('image/'));
  const scene = sequence.scenes?.find((s) => s.number === number);
  const remaining = sequence.scenes?.filter((s) => s.number !== number) ?? [];
  const unrelated = sequence.scenes?.some((s) => s.number > c.shots.length);
  const setScene = (patch: Partial<VariantScene>) => {
    const next = { number, ...scene, ...patch };
    const scenes = next.headline || next.body !== undefined || next.media ? [...remaining, next] : remaining;
    set({ scenes: scenes.sort((a, b) => a.number - b.number) });
  };
  const base = applyVariant(c, { ...selected, sequence: { ...sequence, scenes: remaining } }).shots[number - 1];
  const spans = timeline(c);
  return (
    <div className="vc-stack">
      <Note>
        Matching words and background media change throughout. The original voice and clip audio are muted. The
        soundtrack stays. Review any unique scenes separately.
      </Note>
      <TextField
        label="Variant product"
        value={sequence.product ?? ''}
        placeholder={selected.headline}
        onChange={(product) => set({ product: product || undefined })}
      />
      <Options
        label="Product image for all scenes"
        value={sequence.productImage ?? ''}
        onChange={(value) => set({ productImage: value || undefined })}
        options={[
          { id: '', name: 'Keep existing product layers' },
          ...productImages.map((a) => ({ id: a.id, name: a.name })),
        ]}
      />
      {!productImages.length && <small>Add product photos in Media or Product to use them here.</small>}
      {c.kind !== 'still' && (
        <TextField
          label="Variant transcript"
          lines={3}
          value={sequence.narration ?? ''}
          max={2000}
          placeholder={rowNarration(selected)}
          onChange={(narration) => set({ narration: narration || undefined })}
        />
      )}
      {spans.length > 1 && (
        <>
          <Options
            label="Scene to customize"
            value={String(number)}
            onChange={(v) => select(Number(v))}
            options={spans.map((s, i) => ({
              id: String(i + 1),
              name:
                'Scene ' +
                (i + 1) +
                (i === 0 ? ' · Opening' : sequence.scenes?.some((o) => o.number === i + 1) ? ' · Custom' : ' · Linked'),
            }))}
          />
          {number === 1 ? (
            <small>
              Use the fields above for the opening. Choose a later scene to give it different words or media.
            </small>
          ) : (
            <>
              <TextField
                label="Scene headline override"
                placeholder={base.headline}
                value={scene?.headline ?? ''}
                onChange={(headline) => setScene({ headline: headline || undefined })}
              />
              <TextField
                label="Scene body override"
                max={280}
                lines={2}
                placeholder={base.body}
                value={scene?.body ?? ''}
                onChange={(body) => setScene({ body: body || undefined })}
              />
              <Options
                label="Scene background override"
                value={scene?.media ?? ''}
                options={[
                  { id: '', name: 'Use linked background' },
                  ...visuals.map((a) => ({ id: a.id, name: a.name })),
                ]}
                onChange={(value) => setScene({ media: value || undefined })}
              />
              <small>Overrides follow the scene number. Check the order after moving scenes.</small>
              {scene && (
                <button className="vc-link" type="button" onClick={() => set({ scenes: remaining })}>
                  Restore linked scene
                </button>
              )}
            </>
          )}
        </>
      )}
      {unrelated && (
        <button
          type="button"
          className="vc-link"
          onClick={() => set({ scenes: sequence.scenes?.filter((s) => s.number <= c.shots.length) })}
        >
          Clear overrides for removed scenes
        </button>
      )}
    </div>
  );
}
