import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Clapperboard, Download, ShieldCheck, Volume2 } from 'lucide-react';
import { type PublishPlatformId } from '../types/admin';
import { PLATFORM_LABELS } from '../components/PublishDestinations';
import { referenceBytes, referenceCount } from '../utils/scriptReferences';
import { useCreative } from './studio';
import { campaignChecks, campaignCopy, type Variant, variantDraft, verticalDraft } from './model';
import { Thumbnail } from './Preview';
import { useTask, Modal, ErrorLine, Note, Spinner, Toggle } from './common';
import { type Controls } from './inspector';
import { fetchFile } from './client';
import { fileName } from './batch';
import { renderOne } from './export';
import { Options, TextField } from './common';
import { campaignRead, narrationLines, panelCount, planFrames, planStory, productionFormat } from './storyPlan';
import { Readthrough } from './Readthrough';
import { preparePictures, uploadPictures } from './storyArtwork';
import type { VideoFormat } from '../types/pipeline';

export function ProductionDialog({ edit, close }: { edit: Controls['edit']; close: () => void }) {
  const { client, library, production } = useCreative();
  const { c, save, change } = edit;
  const [include, setInclude] = useState(true);
  const { busy, error, run } = useTask();
  const ids = new Set([c.brand.logo, ...c.shots.map(s=>s.productLayer?.asset), ...c.shots.map(s=>s.media)]);
  const files = [...ids].flatMap(id=>library.assets.find(a=>a.id===id)??[]);
  const available = files.filter((a) => a.bytes <= referenceBytes).slice(0,referenceCount);
  const [local, setLocal] = useState(false);
  const [format, setFormat] = useState<VideoFormat>(productionFormat(c));
  const [count, setCount] = useState(panelCount(c));
  const [read, setRead] = useState(campaignRead(c));
  const [progress, setProgress] = useState('');
  const created = useRef<number | null>(null);
  const lines = narrationLines(read, count);
  const frames = planFrames(c, count);
  const start = () =>
    run(async () => {
      await save();
      const refs = [];
      if (!local && include) for (const asset of available) refs.push(await fetchFile(asset, client.source(asset.id)));
      const draft = local ? planStory(c, lines, format, frames) : undefined;
      const images = draft ? await preparePictures(c, library.assets, client.source, frames, setProgress) : [];
      setProgress('Saving the production brief');
      // Keep the same new topic for retries in this dialog. Never replace an earlier linked production.
      const topic =
        created.current ??
        (await production!.produce(
          draft ? { ...c, narration: read } : c,
          refs,
          draft ? c.shots[0].headline.trim() || c.brand.name.trim() : undefined,
        ));
      created.current = topic;
      if (c.stageTopic !== topic) change({ stageTopic: topic });
      await save();
      if (draft) {
        const panels = await uploadPictures(topic, images, setProgress);
        draft.board.scenes = draft.board.scenes.map((scene, i) => ({ ...scene, panel: panels[i] }));
        await production!.installBoard(topic, draft);
      }
      production!.open(draft ? 3 : 2, topic);
    });
  const heading = local ? 'Build a storyboard' : 'Send to video studio';
  return (
    <Modal title={heading} onClose={close} locked={busy} wide={local}>
      <div className="vc-stack">
        <div className="vc-group">
          <button
            type="button"
            disabled={busy || !!created.current}
            aria-pressed={!local}
            onClick={() => setLocal(false)}
          >
            Write from brief
          </button>
          <button
            type="button"
            disabled={busy || !!created.current}
            aria-pressed={local}
            onClick={() => setLocal(true)}
          >
            Use my script and visuals
          </button>
        </div>
        {local ? (
          <>
            <p>
              Prepare a draft with your own words and vertical pictures from the timeline. This step uses no paid
              services. Approval, voice and video come later.
            </p>
            <div className="vc-two">
              <Options
                label="Production length"
                value={format}
                disabled={busy}
                onChange={setFormat}
                options={[
                  { id: 'rapid-30s', name: '30 seconds' },
                  { id: 'crosspost-65s', name: '65 seconds' },
                ]}
              />
              <Options
                label="Storyboard panels"
                value={String(count)}
                disabled={busy}
                onChange={(s) => setCount(Number(s))}
                options={['6', '7', '8']}
              />
            </div>
            <TextField label="Spoken script" value={read} onChange={setRead} lines={5} max={2200} disabled={busy} />
            <Readthrough
              key={read}
              text={lines.length ? lines.join(' ') : read.trim()}
              format={format}
              disabled={busy}
            />
            <small>Use one line per panel to set the breaks yourself, or let Verio Forge divide the script.</small>
            {lines.length ? (
              <ol className="vc-board-read">
                {lines.map((line, i) => (
                  <li key={i}>
                    <b>{i + 1}</b>
                    <span dir="auto">{line}</span>
                    <small>Scene {frames[i].scene + 1}</small>
                  </li>
                ))}
              </ol>
            ) : (
              <Note>Enter at least one word per panel, or use one line per panel.</Note>
            )}
            <small>
              The final panel includes your brand, action and required wording. Clips become stills. Original audio
              stays in the campaign. Review the timing, artwork and disclosures before approval.
            </small>
          </>
        ) : (
          <>
            <p>
              Create a production brief from the current copy, audience, brand and direction. Write a script and
              storyboard, generate footage or animate panels, then mix and check the master.
            </p>
            {files.length > 0 && (
              <Toggle
                checked={include}
                disabled={busy}
                onChange={setInclude}
                label={'Attach ' + available.length + ' uploaded visual references'}
              />
            )}
            {files.length !== available.length && (
              <Note>Attach up to {referenceCount} references of 20 MiB each. The brand and product images come first. Extra files stay in the media library.</Note>
            )}
            <Note>
              Opening the script writer does not run a paid provider. Reference files are available for this session.
            </Note>
          </>
        )}
        <ErrorLine text={error} />
        {c.stageTopic && !busy && (
          <button type="button" className="vc-btn" onClick={() => production?.open(2, c.stageTopic!)}>
            Open linked production
          </button>
        )}
        {c.stageTopic && !created.current && (
          <small>Creating a new production changes this link. The previous project stays in The List.</small>
        )}
        <div className="vc-handoff-action">
          <button
            type="button"
            className="vc-btn vc-primary"
            onClick={() => void start()}
            disabled={busy || (local && !lines.length)}
          >
            {busy ? <Spinner /> : <Clapperboard size={16} />}
            {busy ? progress || 'Preparing…' : local ? 'Create storyboard draft' : 'Create production brief'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

export function VariantHandoff({
  controls,
  row,
  publishing,
  close,
}: {
  controls: Controls;
  row: Variant;
  publishing: boolean;
  close: () => void;
}) {
  const { edit, selectVariant } = controls;
  const { create, toast } = useCreative();
  const { run, busy, error } = useTask();
  const draft = variantDraft(edit.c, row);
  const resize = publishing && (draft.kind === 'still' || draft.format !== 'story');
  const next = resize ? verticalDraft(draft) : draft;
  const prepare = () =>
    run(async () => {
      await edit.save();
      await create(next);
      toast(
        publishing
          ? 'Check the framing and audio, then review this draft before publishing.'
          : 'Variant saved. Open Script & storyboard to plan the production.',
      );
    });
  return (
    <Modal title={publishing ? 'Publish this variant' : 'Produce this variant'} locked={busy} onClose={close}>
      <div className="vc-stack">
        <div className="vc-variant-proof">
          <Thumbnail campaign={next} />
        </div>
        <h3>{row.key}</h3>
        <p className="vc-lines" dir="auto">
          {campaignCopy(next)}
        </p>
        <p>
          Open this version as a separate {resize ? '9:16 video ' : ''}draft with its own approval. The original stays
          in Campaigns. Check the other scenes and audio before release.
        </p>
        <ErrorLine text={error} />
        <button type="button" className="vc-btn vc-primary" disabled={busy} onClick={() => void prepare()}>
          {busy ? <Spinner /> : <ArrowRight size={16} />}
          {publishing ? 'Create publishing draft' : 'Create production draft'}
        </button>
        <button type="button" className="vc-btn" disabled={busy} onClick={() => selectVariant('')}>
          Use original instead
        </button>
      </div>
    </Modal>
  );
}

export function PublishDialog({ controls, close }: { controls: Controls; close: () => void }) {
  const { edit, select, openExport } = controls;
  const { c, change } = edit;
  const { client, library, production, signIn, create, toast } = useCreative();
  const [destinations, setDestinations] = useState<PublishPlatformId[]>([]);
  const [progress, setProgress] = useState<{ n: number; label: string }>();
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const { busy, error, run } = useTask();
  const hasSound = c.shots.some((s) => s.clipVolume) || (c.voice?.volume ?? 0) > 0 || (c.soundtrack?.volume ?? 0) > 0;
  const readiness = production?.settings?.platformReadiness;
  const current = production?.masters[edit.id];
  const selected = destinations.filter((id) => readiness?.[id]);
  const warnings = campaignChecks(c);
  const next = (part: Parameters<Controls['select']>[0]) => {
    close();
    select(part);
  };
  const send = () =>
    run(async () => {
      if (!production) return;
      const doc = await edit.save();
      if (!doc.approved) throw new Error('Approve the current version before preparing this master.');
      const task = new AbortController();
      controller.current = task;
      try {
        setProgress({ n: 0, label: 'Preparing your master' });
        const blob = await renderOne({
          campaign: doc.content,
          master: doc,
          client,
          assets: library.assets,
          time: 0,
          output: 'movie',
          signal: task.signal,
          report: (pct, label) => setProgress({ n: pct * 0.92, label }),
        });
        if (task.signal.aborted) return;
        setProgress({ n: 0.95, label: 'Measuring video and audio' });
        const file = new File([blob], fileName(c.title) + '.mp4', { type: 'video/mp4' });
        await production.publish(doc, file, selected, task.signal);
        close();
      } catch (e) {
        if (!task.signal.aborted) throw e;
      } finally {
        controller.current = null;
        setProgress(undefined);
      }
    });
  return (
    <Modal title="Prepare for publishing" onClose={close} locked={busy}>
      <div className="vc-stack">
        {progress ? (
          <>
            <p role="status">{progress.label}</p>
            <progress className="vc-progress" max={1} value={progress.n} />
            <button type="button" className="vc-btn" onClick={() => controller.current?.abort()}>
              Cancel
            </button>
          </>
        ) : (
          <>
            {current && current.revision === edit.revision && edit.approved && (
              <Note>
                Version {current.revision} already has a master.{' '}
                <button
                  type="button"
                  className="vc-link"
                  onClick={() => production?.open(current.passed ? 5 : 4, current.topic)}
                >
                  {current.passed ? 'Open publisher' : 'Review file checks'}
                </button>
              </Note>
            )}
            <p>
              Prepare the original creative for Shorts, TikTok and Reels. File checks run before you review channel copy
              and confirm each release in the Publisher.
            </p>
            {c.kind === 'still' || c.format !== 'story' ? (
              <>
                <Note>Use a 9:16 video or animation for short-form publishing. Check your crop after resizing.</Note>
                <button
                  type="button"
                  className="vc-btn vc-primary"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await edit.save();
                      await create(verticalDraft(c));
                      toast(
                        'Your original is in Campaigns. Check the vertical crop and audio, then review this draft.',
                      );
                    })
                  }
                >
                  {busy ? <Spinner /> : <Clapperboard size={16} />} Make a vertical copy
                </button>
                <button
                  type="button"
                  disabled={busy}
                  className="vc-btn"
                  onClick={() => {
                    change({ format: 'story', kind: c.kind === 'still' ? 'video' : c.kind });
                    close();
                  }}
                >
                  Adapt this campaign in place
                </button>
              </>
            ) : !hasSound ? (
              <>
                <Note>
                  Publishing requires an audio track. Turn on original clip audio in Media, or add a voiceover or
                  soundtrack you have permission to use. Silent video is available through Export.
                </Note>
                <button type="button" className="vc-btn" onClick={() => next('Audio')}>
                  <Volume2 size={16} />
                  Add audio
                </button>
              </>
            ) : !production ? (
              <>
                <Note>Connect your channels and publish from an account. Download your guest work before leaving.</Note>
                <button type="button" className="vc-btn" onClick={signIn}>
                  Sign in for publishing
                </button>
              </>
            ) : !edit.approved || warnings.length > 0 ? (
              <>
                <ErrorLine text={warnings.join(' ')} />
                <button type="button" className="vc-btn vc-primary" onClick={() => next('Review')}>
                  <ShieldCheck size={16} />
                  Review and approve
                </button>
              </>
            ) : (
              <>
                <div className="vc-row">
                  <h3>Destinations</h3>
                  <small>1080 × 1920 · {c.duration}s</small>
                </div>
                {(Object.keys(PLATFORM_LABELS) as PublishPlatformId[]).map((id) => (
                  <div key={id} className="vc-row">
                    <Toggle
                      label={PLATFORM_LABELS[id]}
                      checked={selected.includes(id)}
                      disabled={!readiness?.[id]}
                      onChange={(check) =>
                        setDestinations(check ? [...selected, id] : selected.filter((key) => key !== id))
                      }
                    />
                    <small>{readiness?.[id] ? 'Connected' : 'Connect account'}</small>
                  </div>
                ))}
                {production.channels && (
                  <button type="button" className="vc-link" onClick={production.channels}>
                    Manage connections
                  </button>
                )}
                <h3>Post copy</h3>
                <p className="vc-lines">{campaignCopy(c)}</p>
                <Note>
                  {!selected.length && 'You can run file checks before connecting channels. '}No social posts are sent
                  in this step.
                </Note>
                <button type="button" className="vc-btn vc-primary" disabled={busy} onClick={() => void send()}>
                  {busy ? <Spinner /> : <ArrowRight size={16} />}
                  {selected.length
                    ? 'Prepare for ' + selected.length + ' channel' + (selected.length === 1 ? '' : 's')
                    : 'Prepare and check master'}
                </button>
              </>
            )}
            <button
              type="button"
              className="vc-link"
              onClick={() => {
                close();
                openExport();
              }}
            >
              <Download size={15} />
              Export a file
            </button>
          </>
        )}
        <ErrorLine text={error} />
      </div>
    </Modal>
  );
}
