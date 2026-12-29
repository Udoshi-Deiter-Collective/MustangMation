import { useState } from 'react';
import { CopyPlus, Languages } from 'lucide-react';
import { applyVariant, urlAllowed } from './model';
import { ErrorLine, Modal, Note, Options, Spinner, TextField, Toggle, useTask } from './common';
import { localDraft, sameOffers, sourceCopy } from './localization';
import { type Controls } from './inspector';
import { Thumbnail } from './Preview';
import { useCreative } from './studio';

export function Localization({ controls, close }: { controls: Controls; close: () => void }) {
  const { edit, variant } = controls;
  const { client, create, capabilities, confirm, toast } = useCreative();
  const { run, busy, error, setError } = useTask();
  const [source] = useState(() =>
    applyVariant(
      edit.c,
      edit.c.variants.find((row) => row.key === variant),
    ),
  );
  const [copy, setCopy] = useState(() => sourceCopy(source));
  const [market, setMarket] = useState('');
  const [index, setIndex] = useState(0);
  const [url, setUrl] = useState(source.url);
  const [disclosure, setDisclosure] = useState(source.brand.disclosure);
  const [keepSoundtrack, setKeep] = useState(false);
  const [generatedFor, setGenerated] = useState('');
  const [tab, setTab] = useState('Scene copy');
  const options = { url, disclosure, keepSoundtrack };
  const original = sourceCopy(source);
  const shot = source.shots[index];
  const updateScene = (patch: { headline?: string; body?: string }) => {
    setCopy({ ...copy, scenes: copy.scenes.map((scene, i) => (index === i ? { ...scene, ...patch } : scene)) });
  };
  const draft = localDraft(source, market.trim() || 'Preview', copy, options);
  const changedAmounts = !sameOffers(original, copy);
  const linkIssue = url.trim() && !urlAllowed(url.trim()) ? 'Use a full http or https destination URL.' : '';
  const translate = () =>
    run(async () => {
      if (
        !(await confirm({
          title: 'Translate all scenes?',
          body: 'This sends the original scene text, action, narration, alt text, brand, product and market to your text provider. It can use paid credits and replaces the translated fields here. The URL and required wording stay as entered.',
          yes: 'Translate draft',
        }))
      )
        return;
      const answer = await client.translate(source, market);
      setCopy(answer);
      setGenerated(market.trim());
    });
  const save = () =>
    run(async () => {
      if (!market.trim() || linkIssue) return;
      if (
        changedAmounts &&
        !(await confirm({
          title: 'Confirm the local offer',
          body: 'A number, price or percentage differs from the source. Check it against the approved offer for this market.',
          yes: 'Use these values',
        }))
      )
        return;
      await edit.save();
      await create(draft);
      toast('New draft created. Check the language, audio and local requirements before approval.');
    });
  const closeDraft = async () => {
    if (busy) return;
    if (
      (JSON.stringify(copy) !== JSON.stringify(original) ||
        url !== source.url ||
        source.brand.disclosure !== disclosure) &&
      !(await confirm({
        title: 'Discard this local draft?',
        body: 'Only edits in this window will be discarded. The original campaign stays in your library.',
        yes: 'Discard draft',
        danger: true,
      }))
    )
      return;
    close();
  };
  return (
    <Modal title="Adapt for a market" wide locked={busy} onClose={() => void closeDraft()}>
      <div className="vc-stack">
        <p>Start from {variant || source.title}. Save a separate draft with its own copy, captions and approval.</p>
        <div className="vc-market-target">
          <TextField
            autoFocus
            label="Target language and market"
            max={60}
            value={market}
            disabled={busy}
            onChange={(v) => {
              setMarket(v);
              setError('');
            }}
            placeholder="French, Canada"
          />
          {capabilities.copy && (
            <button type="button" className="vc-btn" disabled={busy || !market.trim()} onClick={() => void translate()}>
              <Languages size={16} /> Translate with AI
            </button>
          )}
        </div>
        {generatedFor && (
          <Note>
            Drafted for {generatedFor}.{' '}
            {market.trim() !== generatedFor ? 'Changing the market name leaves the translation as written. ' : ''}Check
            every scene before use.
          </Note>
        )}
        <div className="vc-group">
          {['Scene copy', 'Voiceover & alt text', 'Link & wording'].map((name) => (
            <button key={name} type="button" disabled={busy} aria-pressed={tab === name} onClick={() => setTab(name)}>
              {name}
            </button>
          ))}
        </div>
        {tab === 'Scene copy' ? (
          <>
            {source.shots.length > 1 && (
              <Options
                label="Scene to adapt"
                value={String(index)}
                onChange={(key) => setIndex(Number(key))}
                options={source.shots.map((s, i) => ({
                  id: String(i),
                  name: 'Scene ' + (i + 1) + ' · ' + (s.headline || 'No headline'),
                }))}
              />
            )}
            <div className="vc-two vc-translation">
              <div className="vc-stack">
                <h3>Original</h3>
                <Thumbnail campaign={{ ...source, shots: [shot] }} />
                <p dir="auto">
                  <b>{shot.headline}</b>
                </p>
                <p dir="auto">{shot.body}</p>
                <p dir="auto">{source.cta}</p>
              </div>
              <div className="vc-stack">
                <h3>{market.trim() || 'Local draft'}</h3>
                <Thumbnail campaign={{ ...draft, shots: [draft.shots[index]] }} />
                <TextField
                  label="Local headline"
                  value={copy.scenes[index].headline}
                  onChange={(headline) => updateScene({ headline })}
                  disabled={busy}
                />
                <TextField
                  label="Local supporting text"
                  max={280}
                  lines={2}
                  value={copy.scenes[index].body}
                  onChange={(body) => updateScene({ body })}
                  disabled={busy}
                />
                <TextField
                  label="Local call to action"
                  max={38}
                  value={copy.cta}
                  onChange={(cta) => setCopy({ ...copy, cta })}
                  disabled={busy}
                />
              </div>
            </div>
          </>
        ) : tab === 'Voiceover & alt text' ? (
          <>
            <div className="vc-two vc-translation">
              <div className="vc-stack">
                <h3>Original narration</h3>
                <p dir="auto">{source.narration || 'No narration'}</p>
                <h3>Original alt text</h3>
                <p dir="auto">{source.alt || 'No alt text'}</p>
              </div>
              <div className="vc-stack">
                <TextField
                  label="Local narration"
                  max={2000}
                  value={copy.narration}
                  lines={6}
                  onChange={(narration) => setCopy({ ...copy, narration })}
                  disabled={busy}
                />
                <TextField
                  label="Local alt text"
                  max={400}
                  lines={3}
                  value={copy.alt}
                  onChange={(alt) => setCopy({ ...copy, alt })}
                  disabled={busy}
                />
              </div>
            </div>
            {source.soundtrack && (
              <Toggle label="Keep original soundtrack" disabled={busy} checked={keepSoundtrack} onChange={setKeep} />
            )}
          </>
        ) : (
          <>
            <TextField
              label="Local destination URL"
              value={url}
              max={2048}
              onChange={setUrl}
              type="url"
              disabled={busy}
            />
            <TextField
              label="Required wording"
              value={disclosure}
              max={220}
              lines={3}
              onChange={setDisclosure}
              disabled={busy || source.brand.locked}
            />
            <Note>
              {source.brand.locked
                ? 'The locked brand kit keeps its exact wording. Apply a different approved kit in Design if required.'
                : 'Required wording stays in its original language until you enter an approved local version.'}
            </Note>
          </>
        )}
        {source.kind !== 'still' && (
          <small>
            Captions use the new script. Voiceover is removed and clips start muted. Use Audio in the new draft for a
            local recording.
          </small>
        )}
        {changedAmounts && <Note>Check changes to numbers, prices and percentages in this version.</Note>}
        <ErrorLine text={error || linkIssue} />
        <div className="vc-row vc-handoff-action">
          <button
            type="button"
            className="vc-btn vc-primary"
            disabled={busy || !market.trim() || !!linkIssue}
            onClick={() => void save()}
          >
            {busy ? <Spinner /> : <CopyPlus size={16} />}Create local campaign
          </button>
        </div>
      </div>
    </Modal>
  );
}
