import { useState, type DragEvent } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  BriefcaseBusiness,
  Check,
  Film,
  Globe2,
  ImagePlus,
  Link2,
  ListFilter,
  Plus,
  Search,
  SlidersHorizontal,
  SquareDashed,
  X,
} from 'lucide-react';
import {
  AssetPreview,
  Choice,
  Empty,
  ErrorLine,
  FileButton,
  FormatSelect,
  IconButton,
  KindIcon,
  KindSelect,
  Modal,
  Note,
  Options,
  Spinner,
  TextField,
  Toggle,
  useTask,
} from './common';
import { GOALS, type Kind, KINDS, kindName, mediaUrl, urlAllowed } from './model';
import { catalog, industries, briefDirection, type Direction } from './catalog';
import { readBrief } from './brief';
import { visualAccept } from './client';
import { useCreative } from './studio';
import { TemplateGrid } from './TemplateLibrary';
import { ProjectGrid } from './Library';

export function Create() {
  const { client, production, go, composer, library, upload, addAsset, signIn, confirm } = useCreative();
  const { draft, patch, kind, format, attached, kit, fields, active, launch, reset } = composer;
  const { brief, kitId, industry, product, audience, advertiser, headline, offer, action, goal, url } = draft;
  const [target, setTarget] = useState('');
  const [useImage, setUseImage] = useState(true);
  const [modal, setModal] = useState<'brief' | 'link' | 'attach' | ''>('');
  const [drag, setDrag] = useState(false);
  const { busy, run, error, setError } = useTask();
  const attach = (files: File[]) =>
    run(async () => {
      if (attached.length + files.length > 12) throw new Error('Choose up to 12 photos or clips.');
      if (files.some((file) => !visualAccept.split(',').includes(file.type)))
        throw new Error('Choose JPEG, PNG, WebP, MP4 or WebM files.');
      const assets = await upload(files);
      patch({ media: [...draft.media, ...assets.map((a) => a.id)] });
      setModal('');
    });
  const clearDraft = async () => {
    if (
      !composer.hasContent ||
      (await confirm({
        title: 'Clear brief?',
        body: 'Remove the words, link and settings on Create. Uploaded files stay in your library.',
        yes: 'Clear brief',
      }))
    ) {
      reset();
      setError('');
    }
  };
  const importUrl = () =>
    run(async () => {
      if (!urlAllowed(target)) throw new Error('Enter a complete product link starting with https:// or http://.');
      const item = await client.product(target, useImage);
      if (item.asset) addAsset(item.asset);
      const imported = library.brands.find((b) => b.content.name.toLowerCase() === item.brand.toLowerCase());
      patch({
        url: item.url,
        product: item.title.slice(0, 130),
        advertiser: item.brand.slice(0, 55),
        brief: [item.title, item.description].filter(Boolean).join('\n').slice(0, 4000),
        ...(item.asset ? { media: [item.asset.id] } : {}),
        ...(!kitId && imported ? { kitId: imported.id } : {}),
      });
      setModal('');
    });
  const drop = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    setDrag(false);
    if (e.dataTransfer.files.length) void attach([...e.dataTransfer.files]);
  };
  const close = () => {
    setModal('');
    setError('');
  };
  const parsed = readBrief(brief);
  const suggested = briefDirection(parsed, product, headline, offer);
  return (
    <div className="vc-create">
      <section
        className={'vc-hero' + (drag ? ' vc-drag' : '')}
        onDrop={drop}
        onDragOver={(e) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrag(false);
        }}
      >
        <div className="vc-hero-inner">
          <h1>What are you advertising?</h1>
          <div className="vc-composer">
            {active && (
              <div className="vc-row vc-brief-status">
                <span>Brief in progress</span>
                <button type="button" disabled={busy} onClick={() => void clearDraft()}>
                  <X size={14} /> Clear brief
                </button>
              </div>
            )}
            {(attached.length > 0 || url || industry || goal || fields.length > 0) && (
              <div className="vc-attached">
                {attached.map((asset) => (
                  <button
                    type="button"
                    key={asset.id}
                    onClick={() => patch({ media: draft.media.filter((id) => id !== asset.id) })}
                    aria-label={'Remove ' + asset.name}
                    title={'Remove ' + asset.name}
                  >
                    <AssetPreview asset={asset} />
                    <X size={13} />
                  </button>
                ))}
                {url && (
                  <button type="button" onClick={() => patch({ url: '' })} title="Remove link">
                    <Link2 size={14} />
                    {new URL(url).hostname}
                    <X size={14} />
                  </button>
                )}
                {(industry || goal || fields.length > 0) && (
                  <button type="button" onClick={() => setModal('brief')}>
                    {[industry, goal].filter(Boolean).join(' · ') || 'Brief details · ' + fields.length}
                    <SlidersHorizontal size={14} />
                  </button>
                )}
              </div>
            )}
            <textarea
              id="vc-brief"
              aria-label="Campaign brief"
              maxLength={4000}
              dir="auto"
              rows={2}
              value={brief}
              onChange={(e) => {
                patch({ brief: e.target.value });
                setError('');
              }}
              placeholder="Describe your product, audience, and offer…"
              onPaste={(e) => {
                if (e.clipboardData.files.length) {
                  e.preventDefault();
                  void attach([...e.clipboardData.files]);
                }
              }}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') void run(() => launch());
              }}
            />
            <div className="vc-tools">
              <div className="vc-attachments">
                {library.assets.some((a) => !a.mime.startsWith('audio')) ? (
                  <IconButton label="Attach media" icon={ImagePlus} onClick={() => setModal('attach')} />
                ) : (
                  <FileButton
                    accept={visualAccept}
                    className="vc-icon"
                    onFiles={attach}
                    multiple
                    label="Attach media"
                    disabled={busy}
                  >
                    <ImagePlus size={18} />
                  </FileButton>
                )}
                <IconButton
                  label="Use product link"
                  icon={Link2}
                  onClick={() => {
                    setError('');
                    setTarget(url);
                    setModal('link');
                  }}
                />
                <IconButton
                  label="Brief details"
                  icon={SlidersHorizontal}
                  onClick={() => {
                    setError('');
                    setModal('brief');
                  }}
                />
              </div>
              <span className="vc-divide" />
              <KindSelect value={kind} onChange={(manualKind) => patch({ manualKind })} />
              <FormatSelect value={format} onChange={(manualFormat) => patch({ manualFormat })} />
              {library.brands.length > 0 && (
                <Choice
                  label="Brand kit"
                  icon={BriefcaseBusiness}
                  value={kitId}
                  display={kit?.name || 'Brand'}
                  onChange={(kitId) => patch({ kitId })}
                  options={[
                    { id: '', name: 'No brand kit' },
                    ...library.brands.map((b) => ({ id: b.id, name: b.content.name })),
                  ]}
                />
              )}
              <button
                type="button"
                className="vc-btn vc-primary vc-launch"
                onClick={() => void run(() => launch())}
                disabled={busy}
              >
                {busy ? (
                  <Spinner />
                ) : (
                  <>
                    Create ad <ArrowRight size={17} />
                  </>
                )}
              </button>
            </div>
          </div>
          {error && !modal && <ErrorLine text={error} />}
          <div className="vc-hero-links">
            <button type="button" onClick={() => void run(() => launch('blank'))} disabled={busy}>
              <SquareDashed size={15} />
              Start from scratch
            </button>
            <span aria-hidden="true">·</span>
            <button type="button" onClick={() => (production ? production.upload() : go('publish'))}>
              <Film size={15} />
              Upload a finished video
            </button>
          </div>
        </div>
        {drag && (
          <div className="vc-drop">
            <ImagePlus /> Drop your photos and clips here
          </div>
        )}
      </section>
      {!!library.campaigns.length && (
        <section className="vc-section">
          <div className="vc-row">
            <h2>Recent campaigns</h2>
            <button type="button" className="vc-link" onClick={() => go('campaigns')}>
              View all <ArrowRight size={16} />
            </button>
          </div>
          <ProjectGrid projects={library.campaigns.slice(0, 4)} />
        </section>
      )}
      <Templates home disabled={busy} />
      {modal === 'brief' && (
        <Modal title="Brief details" wide onClose={close}>
          <div className="vc-stack">
            <p>Fill in what matters. These fields take priority over the text in your brief.</p>
            <div className="vc-two">
              <div className="vc-stack">
                <h3>Audience and direction</h3>
                <TextField
                  autoFocus
                  label="Product or service"
                  value={product}
                  onChange={(product) => patch({ product })}
                  max={130}
                  placeholder={parsed.product || 'What are you promoting?'}
                />
                <TextField
                  label="Audience"
                  value={audience}
                  onChange={(audience) => patch({ audience })}
                  max={200}
                  placeholder={parsed.audience || 'Who should see this ad?'}
                />
                <Options
                  label="Industry"
                  value={industry}
                  onChange={(industry) => patch({ industry })}
                  options={[
                    {
                      id: '',
                      name: suggested.industry === 'Other' ? 'Match to my brief' : 'Suggested · ' + suggested.industry,
                    },
                    ...industries,
                  ]}
                />
                <Options
                  label="Campaign goal"
                  value={goal}
                  onChange={(goal) => patch({ goal })}
                  options={[{ id: '', name: parsed.goal || 'Use industry default' }, ...GOALS]}
                />
                <Options
                  label="Brand kit"
                  value={kitId}
                  onChange={(kitId) => patch({ kitId })}
                  options={[
                    { id: '', name: 'Use template styling' },
                    ...library.brands.map((b) => ({ id: b.id, name: b.content.name })),
                  ]}
                />
              </div>
              <div className="vc-stack">
                <h3>Words on the ad</h3>
                <TextField
                  label="Brand name"
                  disabled={!!kit}
                  value={kit?.name ?? advertiser}
                  onChange={(advertiser) => patch({ advertiser })}
                  max={55}
                  placeholder={parsed.advertiser || 'Advertiser name'}
                />
                <TextField
                  label="Headline"
                  value={headline}
                  onChange={(headline) => patch({ headline })}
                  placeholder={parsed.headline || 'Main message'}
                />
                <TextField
                  label="Offer or supporting text"
                  value={offer}
                  onChange={(offer) => patch({ offer })}
                  max={280}
                  lines={3}
                  placeholder={parsed.offer || 'Price, dates and conditions'}
                />
                <TextField
                  label="Call to action"
                  value={action}
                  onChange={(action) => patch({ action })}
                  max={38}
                  placeholder={parsed.action || 'What should people do?'}
                />
              </div>
            </div>
            <div className="vc-row">
              <button
                type="button"
                className="vc-link"
                onClick={() => {
                  patch({
                    industry: '',
                    goal: '',
                    kitId: '',
                    product: '',
                    advertiser: '',
                    headline: '',
                    audience: '',
                    action: '',
                    offer: '',
                  });
                }}
              >
                Clear details
              </button>
              <button type="button" className="vc-btn vc-primary" onClick={close}>
                <Check size={16} /> Done
              </button>
            </div>
          </div>
        </Modal>
      )}
      {modal === 'link' && (
        <Modal title="Use a product link" onClose={close} locked={busy}>
          <form
            className="vc-stack"
            onSubmit={(e) => {
              e.preventDefault();
              void importUrl();
            }}
          >
            <TextField
              autoFocus
              type="url"
              label="Product page"
              value={target}
              onChange={setTarget}
              placeholder="https://shop.example/product"
              max={2048}
            />
            <p>
              Import the public page title, description and featured image into this brief. Only use content you have
              permission to advertise.
            </p>
            {client.signedIn ? (
              <>
                <Toggle label="Include the featured image if available" checked={useImage} onChange={setUseImage} />
                <button className="vc-btn vc-primary" disabled={busy || !target.trim()}>
                  {busy ? (
                    <Spinner label="Reading page…" />
                  ) : (
                    <>
                      <Globe2 size={16} /> Import brief
                    </>
                  )}
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="vc-btn vc-primary"
                  onClick={() => {
                    if (urlAllowed(target)) {
                      patch({ url: target });
                      close();
                    } else setError('Enter a complete URL.');
                  }}
                >
                  Use as destination link
                </button>
                <button type="button" className="vc-link" onClick={signIn}>
                  Sign in to import the page <ArrowUpRight size={14} />
                </button>
              </>
            )}
            <ErrorLine text={error} />
          </form>
        </Modal>
      )}
      {modal === 'attach' && (
        <Modal title="Attach visuals" onClose={close} locked={busy}>
          <div className="vc-stack">
            <FileButton label="Upload photos or clips" accept={visualAccept} onFiles={attach} multiple disabled={busy}>
              {busy ? <Spinner /> : <Plus size={16} />}Upload photos or clips
            </FileButton>
            <div className="vc-picks">
              {library.assets
                .filter((a) => !a.mime.startsWith('audio'))
                .map((asset) => {
                  const selected = attached.includes(asset);
                  return (
                    <button
                      type="button"
                      key={asset.id}
                      aria-pressed={selected}
                      title={asset.name}
                      aria-label={asset.name}
                      disabled={!selected && attached.length >= 12}
                      onClick={() => {
                        patch({
                          media: selected ? draft.media.filter((id) => id !== asset.id) : [...draft.media, asset.id],
                        });
                      }}
                    >
                      <AssetPreview asset={asset} />
                    </button>
                  );
                })}
            </div>
            <ErrorLine text={error} />
            <button type="button" className="vc-btn vc-primary" onClick={close}>
              Done
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

export function TemplateTile({
  item,
  onSelect,
  disabled,
}: {
  item: Direction;
  onSelect: () => void;
  disabled?: boolean;
}) {
  const Icon = KindIcon[item.kind];
  const src = mediaUrl(item.image);
  return (
    <button
      type="button"
      className="vc-tile"
      disabled={disabled}
      title={'Use ' + item.name + ' template'}
      onClick={onSelect}
    >
      <span className="vc-tile-art" style={{ background: item.base }}>
        {src ? (
          <img src={src} alt="" loading="lazy" />
        ) : (
          <span
            className="vc-tile-graphic"
            style={{
              color: item.accent,
              background: 'radial-gradient(ellipse at 80% 0%, ' + item.accent + '99,transparent 66%)',
            }}
          >
            {item.brand}
          </span>
        )}
        <span className="vc-kind">
          <Icon size={13} />
          {item.kind === 'video' ? '0:15' : kindName[item.kind]}
        </span>
        <span className="vc-hover">
          <ArrowUpRight size={18} />
        </span>
      </span>
      <span className="vc-tile-name">{item.name}</span>
      <span className="vc-tile-sub">{item.industry}</span>
    </button>
  );
}

export function Templates({ home = false, disabled }: { home?: boolean; disabled?: boolean }) {
  const { go, composer, library } = useCreative();
  const [filter, setFilter] = useState<Kind | 'all'>('all');
  const [industry, setIndustry] = useState('');
  const [query, setQuery] = useState('');
  const { busy, error, run } = useTask();
  const [expanded, setExpanded] = useState(false);
  const short = home && !expanded;
  const order = [0, 6, 3, 1, 2, 5, 4, 7, 8, 10, 9];
  const items = [...order.map((index) => catalog[index]), ...catalog.slice(order.length)]
    .filter(
      (item) =>
        (!industry || item.industry === industry) &&
        [item.name, item.industry, item.search, item.brand, item.layout, item.headline]
          .join(' ')
          .toLowerCase()
          .includes(query.trim().toLowerCase()),
    )
    .map((item) => ({ ...item, kind: composer.selectKind(item, filter) }));
  const mine = library.templates.filter(
    ({ content: c }) =>
      (!industry || c.industry === industry) &&
      (filter === 'all' || c.kind === filter) &&
      [c.title, c.industry, c.brand.name, c.product, c.layout]
        .join(' ')
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  const reset = () => {
    setIndustry('');
    setFilter('all');
    setQuery('');
  };
  return (
    <section className={home ? 'vc-section' : 'vc-page'}>
      <div className="vc-row">
        {home ? (
          <h2>{composer.hasContent ? 'Choose a look for your brief' : 'Explore templates'}</h2>
        ) : (
          <h1>Templates</h1>
        )}
        {home ? (
          <button
            type="button"
            className="vc-link"
            onClick={() =>
              composer.active || filter !== 'all' || industry || expanded ? setExpanded(!expanded) : go('templates')
            }
          >
            {expanded ? 'Show fewer' : 'View all'} <ArrowRight size={16} />
          </button>
        ) : (
          <button type="button" className="vc-btn" onClick={() => go('create')}>
            <Plus size={16} /> {composer.active ? 'Return to brief' : 'New brief'}
          </button>
        )}
      </div>
      {composer.hasContent && (
        <p>
          Choose a Verio Forge template to use its layout with your brief, brand and media.
          {mine.length ? ' Saved templates open separately.' : ''}
        </p>
      )}
      <div className="vc-filters">
        <div className="vc-group" role="group" aria-label="Template type">
          <button type="button" onClick={() => setFilter('all')} aria-pressed={filter === 'all'}>
            All
          </button>
          {KINDS.map((kind) => {
            const Icon = KindIcon[kind];
            return (
              <button type="button" key={kind} onClick={() => setFilter(kind)} aria-pressed={filter === kind}>
                <Icon size={15} />
                {kind === 'still' ? 'Stills' : kind === 'video' ? 'Videos' : 'Animations'}
              </button>
            );
          })}
        </div>
        {!short && (
          <label className="vc-search">
            <Search size={16} />
            <input
              type="search"
              value={query}
              aria-label="Search templates"
              placeholder="Search templates"
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
        )}
        <Choice
          icon={ListFilter}
          label="Filter by industry"
          value={industry}
          display={industry || 'All industries'}
          onChange={setIndustry}
          options={[{ id: '', name: 'All industries' }, ...industries]}
        />
      </div>
      <ErrorLine text={error} />
      {mine.length > 0 && (
        <div className="vc-stack">
          <h2>My templates</h2>
          <TemplateGrid items={short ? mine.slice(0, 4) : mine} />
          {!!items.length && <h2>Verio Forge templates</h2>}
        </div>
      )}
      {!mine.length && !items.length ? (
        <Empty icon={Search} title="No matching templates" body="Try a different industry, type or search term.">
          <button type="button" className="vc-btn" onClick={reset}>
            Clear filters
          </button>
        </Empty>
      ) : (
        <div className="vc-grid">
          {items.slice(0, short ? 8 : items.length).map((item) => (
            <TemplateTile
              item={item}
              key={item.name}
              disabled={busy || disabled}
              onSelect={() => void run(() => composer.launch(item))}
            />
          ))}
        </div>
      )}
    </section>
  );
}
