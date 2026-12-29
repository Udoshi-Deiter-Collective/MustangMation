import { useState } from 'react';
import { LayoutTemplate, Trash2 } from 'lucide-react';
import { type Campaign, FORMATS, type Project, kindName, templateContent } from './model';
import { useCreative } from './studio';
import { ErrorLine, IconButton, KindIcon, Modal, Note, Spinner, TextField, Toggle, useTask } from './common';
import { Thumbnail } from './Preview';

export function SaveTemplate({ campaign, close }: { campaign: Campaign; close: () => void }) {
  const { saveTemplate, client } = useCreative();
  const [title, setTitle] = useState(campaign.title);
  const [keepAudio, setKeepAudio] = useState(true);
  const [keepVariants, setKeepVariants] = useState(true);
  const { run, busy, error } = useTask();
  const snapshot = () =>
    run(async () => {
      await saveTemplate({
        ...campaign,
        title,
        ...(!keepAudio
          ? {
              voice: null,
              soundtrack: null,
              narration: '',
              captions: false,
              captionTrack: undefined,
              shots: campaign.shots.map((shot) => ({ ...shot, clipVolume: undefined })),
            }
          : {}),
        variants: keepVariants ? campaign.variants : [],
      });
      close();
    });
  return (
    <Modal title="Save as template" onClose={close} locked={busy}>
      <form
        className="vc-stack"
        onSubmit={(e) => {
          e.preventDefault();
          void snapshot();
        }}
      >
        <TextField label="Template name" value={title} onChange={setTitle} autoFocus required />
        <p>
          Save the current design, brand and media in My templates. Each use creates a fresh draft. Notes, results,
          reviews and production links stay with this campaign.
        </p>
        {Boolean(
          campaign.voice || campaign.soundtrack || campaign.narration || campaign.shots.some((shot) => shot.clipVolume),
        ) && <Toggle label="Include narration and audio" checked={keepAudio} onChange={setKeepAudio} />}
        {!!campaign.variants.length && (
          <Toggle label="Include variants" checked={keepVariants} onChange={setKeepVariants} />
        )}
        {!client.signedIn && <Note>Guest templates are available in this tab until you refresh or leave.</Note>}
        <ErrorLine text={error} />
        <button type="submit" disabled={busy || !title.trim()} className="vc-btn vc-primary">
          {busy ? <Spinner /> : <LayoutTemplate size={16} />}Save template
        </button>
      </form>
    </Modal>
  );
}

export function TemplateGrid({ items }: { items: Project[] }) {
  const { create, remove } = useCreative();
  const { run, busy, error } = useTask();
  return (
    <div className="vc-stack">
      <ErrorLine text={error} />
      <div className="vc-grid">
        {items.map((doc) => {
          const c = doc.content;
          const spec = FORMATS[c.format];
          const Icon = KindIcon[c.kind];
          return (
            <article key={doc.id} className="vc-project">
              <button
                type="button"
                className="vc-tile"
                title={'Use ' + c.title + ' template'}
                disabled={busy}
                onClick={() => void run(() => create(templateContent(c)))}
              >
                <span className="vc-tile-art" style={{ backgroundColor: c.brand.base }}>
                  <Thumbnail campaign={c} />
                  <span className="vc-kind">
                    <Icon size={13} />
                    {kindName[c.kind]}
                  </span>
                </span>
                <span className="vc-tile-name">{c.title}</span>
                <span className="vc-tile-sub">
                  {c.brand.name || c.industry} · {spec.ratio}
                </span>
              </button>
              <div className="vc-project-actions">
                <IconButton
                  label={'Delete template ' + c.title}
                  icon={Trash2}
                  disabled={busy}
                  onClick={() => void run(() => remove(doc))}
                />
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}
