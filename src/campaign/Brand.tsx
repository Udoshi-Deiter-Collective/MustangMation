import { useEffect, useState } from 'react';
import { BriefcaseBusiness, ImagePlus, LockKeyhole, Palette, Plus, Save, Trash2, X } from 'lucide-react';
import { AssetPreview, Empty, ErrorLine, FileButton, IconButton, Modal, Note, Options, Spinner, TextField, Toggle, useTask } from './common';
import { useCreative } from './studio';
import { type BrandKit, type Kit, defaultKit, FACES, readableInk } from './model';
import { logoAccept } from './client';

function Swatch({ label, value, onChange, disabled }: { label: string; value: string; onChange: (hex: string) => void; disabled?: boolean }) {
  const [hex, setHex] = useState(value);
  useEffect(() => setHex(value), [value]);
  return <div className="vc-field"><span>{label}</span>
    <div className="vc-swatch">
      <input aria-label={'Pick ' + label} type="color" value={value} onChange={e => onChange(e.target.value)} disabled={disabled}/>
      <input aria-label={label + ' hex'} type="text" value={hex} onBlur={() => setHex(value)} maxLength={7} disabled={disabled}
        onChange={e => { const s = e.target.value; setHex(s); if (/^#?[a-f0-9]{6}$/i.test(s)) onChange('#' + s.replace('#','')); }}/>
    </div>
  </div>;
}

export function BrandFields({ value: kit, onChange: change, locked = false }: {
  value: BrandKit; onChange: (kit: BrandKit) => void; locked?: boolean;
}) {
  const { library, upload } = useCreative();
  const { busy, error, run } = useTask();
  const logo = library.assets.find(a => a.id === kit.logo);
  return <div className="vc-stack">
    <TextField label="Brand name" value={kit.name} onChange={name => change({...kit, name})} max={55} disabled={locked}/>
    <div className="vc-inline">
      {logo && <div className="vc-logo"><AssetPreview key={logo.id} asset={logo}/></div>}
      <FileButton label="Upload logo" accept={logoAccept} disabled={busy || locked} onFiles={([file]) => run(async () => {
        const [item] = await upload([file]); change({...kit, logo:item.id});
      })}>{busy ? <Spinner/> : <ImagePlus size={16}/>}{logo ? 'Replace logo' : 'Upload logo'}</FileButton>
      {logo && <IconButton icon={X} label="Remove logo" disabled={locked} onClick={() => change({...kit, logo:null})}/>}
    </div>
    <ErrorLine text={error}/>
    <div className="vc-colors">
      <Swatch label="Accent" value={kit.accent} onChange={accent => change({...kit, accent})} disabled={locked}/>
      <Swatch label="Base" value={kit.base} onChange={base => change({...kit, base})} disabled={locked}/>
      <Swatch label="Text" value={kit.ink} onChange={ink => change({...kit, ink})} disabled={locked}/>
    </div>
    {readableInk(kit.base) === readableInk(kit.ink) && <Note>Check contrast against your image. <button type="button" className="vc-link" disabled={locked}
      onClick={() => change({...kit, ink:readableInk(kit.base)})}>Use contrasting text</button></Note>}
    <Options label="Typeface" options={FACES} value={kit.face} onChange={face => change({...kit, face})} disabled={locked}/>
    <TextField label="Voice and tone" value={kit.tone} onChange={tone => change({...kit,tone})} max={180} disabled={locked}/>
    <TextField label="Required disclosure" value={kit.disclosure} onChange={disclosure => change({...kit,disclosure})} max={220} lines={2}
      disabled={locked} placeholder="Shown on every frame"/>
    <TextField label="Restricted words" value={kit.avoid} onChange={avoid => change({...kit,avoid})} max={300} disabled={locked}
      placeholder="Separate terms with commas"/>
  </div>;
}

export function KitDialog({ initial, existing, onClose, applied }: {
  initial?: BrandKit; existing?: Kit; onClose: () => void; applied?: (kit: BrandKit) => void;
}) {
  const [kit,setKit] = useState(existing?.content ?? initial ?? defaultKit());
  const { saveKit } = useCreative();
  const { busy, error, run } = useTask();
  return <Modal title={existing ? 'Edit brand kit' : 'New brand kit'} onClose={onClose} locked={busy}>
    <form className="vc-stack" onSubmit={e => {
      e.preventDefault();
      void run(async () => {
        if (!kit.name.trim()) throw new Error('Give this kit a brand name.');
        await saveKit(kit,existing); applied?.(kit); onClose();
      });
    }}>
      <BrandFields value={kit} onChange={setKit}/>
      <Toggle label="Lock styling and disclosure in the editor" checked={kit.locked} onChange={locked => setKit({...kit,locked})}/>
      <Note>Applying a kit copies its current settings into a campaign. Saved campaigns keep their original styling when you edit a kit.</Note>
      <ErrorLine text={error}/>
      <button className="vc-btn vc-primary" disabled={busy}>{busy ? <Spinner/> : <Save size={16}/>}Save brand kit</button>
    </form>
  </Modal>;
}

export function Brands() {
  const { library, remove } = useCreative();
  const [current, setCurrent] = useState<Kit | 'new'>();
  const { error, run } = useTask();
  const create = <button type="button" className="vc-btn vc-primary" onClick={() => setCurrent('new')}><Plus size={17}/> New brand kit</button>;
  return <section className="vc-page">
    <div className="vc-row"><h1>Brand kits</h1>{!!library.brands.length && create}</div>
    <p>Reuse logos, colors, typography and messaging rules across campaigns.</p>
    <ErrorLine text={error}/>
    {!library.brands.length ? <Empty icon={Palette} title="Set up your first brand" body="Set your brand once and apply it to any template or new brief.">{create}</Empty> :
      <div className="vc-grid">{library.brands.map(doc => {
        const kit = doc.content;
        const asset = library.assets.find(a => kit.logo === a.id);
        return <div key={doc.id} className="vc-card">
          <button type="button" className="vc-brand-sample" style={{color:kit.ink,background:kit.base}} onClick={() => setCurrent(doc)} aria-label={'Edit ' + kit.name}>
            {asset ? <AssetPreview asset={asset}/> : <strong>{kit.name}</strong>}
            <span>{[kit.base,kit.ink,kit.accent].map((color,i) => <i key={i} style={{background:color}}/>)}</span>
          </button>
          <div className="vc-row"><button type="button" className="vc-link" onClick={() => setCurrent(doc)}>{kit.locked && <LockKeyhole size={14}/>}{kit.name}</button>
            <IconButton icon={Trash2} label={'Delete ' + kit.name} onClick={() => void run(() => remove(doc))}/></div>
        </div>;
      })}</div>}
    {current && <KitDialog existing={current === 'new' ? undefined : current} onClose={() => setCurrent(undefined)}/>}
  </section>;
}
