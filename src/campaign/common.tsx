import { useEffect, useId, useRef, useState, useSyncExternalStore, type ComponentType, type ReactNode } from 'react';
import {
  Check, ChevronDown, CircleAlert, Film, Image as ImageIcon, LoaderCircle, Moon, Music2, Shapes, Sun, X, type LucideIcon,
} from 'lucide-react';
import { useTheme } from '../utils/theme';
import { type Asset, FORMATS, formats, type Format, KINDS, kindName, type Kind, mediaType } from './model';
import { useCreative } from './studio';
import { messageOf } from './client';
import { studioUserHeaders } from '../utils/studioRequest';

export function Verio() {
  return <span className="vc-brand"><svg viewBox="0 0 40 34" width="36" height="31" aria-hidden="true">
    <path fill="currentColor" d="M1 2h10.7l8.2 17.1L28.2 2H39L24.7 31.3c-.3.6-.9.9-1.6.9h-6.5c-.7 0-1.2-.3-1.5-.9z" />
    <path fill="currentColor" d="M15.6 2h8.6l-4.3 8.8z" opacity=".65" />
  </svg>Verio</span>;
}

export function IconButton({ icon: Icon, label, onClick, className = '', active, disabled, children }: {
  icon: LucideIcon; label: string; onClick: () => void; className?: string; active?: boolean; disabled?: boolean; children?: ReactNode;
}) {
  return <button type="button" className={'vc-icon ' + className} onClick={onClick} disabled={disabled}
    title={label} aria-label={label} aria-pressed={active}><Icon size={18} />{children}</button>;
}

function watchTheme(listener: () => void) {
  const observer = new MutationObserver(listener);
  observer.observe(document.documentElement,{ attributes:true,attributeFilter:['data-theme'] });
  return () => observer.disconnect();
}
export function useStudioTheme() {
  const { theme, setTheme } = useTheme();
  // Keep the user's explicit Studio choice. The creative canvas defaults to dark.
  const explicit = useSyncExternalStore(watchTheme, () => document.documentElement.dataset.theme);
  const dark = !explicit || theme === 'dark';
  const switcher = <IconButton icon={dark ? Sun : Moon} label={dark ? 'Switch to light theme' : 'Switch to dark theme'}
    onClick={() => setTheme(dark ? 'light' : 'dark')} />;
  return { dark, switcher };
}

export function Modal({ title, onClose, children, wide, locked, compact }: {
  title: string; onClose: () => void; children: ReactNode; wide?: boolean; compact?: boolean; locked?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return <dialog ref={ref} className={'vc-modal' + (wide ? ' vc-wide' : compact ? ' vc-compact' : '')}
    aria-labelledby={id} onCancel={e => { e.preventDefault(); if (!locked) onClose(); }}
    onClick={e => { if (!locked && e.target === ref.current) onClose(); }}>
    <div>
      <div className="vc-modal-heading"><h2 id={id}>{title}</h2><IconButton disabled={locked} icon={X} label="Close dialog" onClick={onClose}/></div>
      {children}
    </div>
  </dialog>;
}

export function Empty({ icon: Icon, title, body, children }: { icon: LucideIcon; title: string; body: string; children?: ReactNode }) {
  return <div className="vc-empty"><Icon size={30}/><h3>{title}</h3><p>{body}</p>{children}</div>;
}

export const KindIcon = { still: ImageIcon, video: Film, animation: Shapes };

export function Spinner({ label }: { label?: string }) {
  return <span className="vc-spin" role="status"><LoaderCircle aria-hidden="true" size={17}/>{label ?? <span className="sr-only">Working</span>}</span>;
}
export function ErrorLine({ text }: { text?: string }) {
  return text ? <p className="vc-error" role="alert"><CircleAlert size={16}/>{text}</p> : null;
}
export function Note({ children }: { children: ReactNode }) {
  return <div className="vc-note">{children}</div>;
}
export function Choice<T extends string>({ label, value, onChange, options, icon: Icon, display, disabled, className = '' }: {
  label: string; value: T; onChange: (val: T) => void;
  options: readonly (T | { id: T; name: string })[]; icon?: ComponentType<{size: number}>; display?: ReactNode; disabled?: boolean; className?: string;
}) {
  return <label className={'vc-choice ' + className}>
    {Icon && <Icon size={16}/>}
    <span>{display ?? value}</span><ChevronDown size={14}/>
    <select value={value} aria-label={label} onChange={e => onChange(e.target.value as T)} disabled={disabled}>
      {options.map(item => typeof item === 'string' ? <option key={item} value={item}>{item}</option> :
        <option key={item.id} value={item.id}>{item.name}</option>)}
    </select>
  </label>;
}

export function KindSelect({ value, onChange }: { value: Kind; onChange: (next: Kind) => void }) {
  return <Choice label="Creative type" display={kindName[value]} icon={KindIcon[value]}
    value={value} onChange={onChange} options={KINDS.map(id => ({ id, name:kindName[id] }))} />;
}

export function FormatSelect({ value, onChange, full }: { value: Format; onChange: (next: Format) => void; full?: boolean }) {
  const { w, h, ratio, name } = FORMATS[value];
  return <Choice label="Canvas size" value={value} onChange={onChange} display={<>
    <i className="vc-ratio" style={{ width:Math.max(6, 14 * Math.min(1,w/h)), height: Math.max(5, 14 * Math.min(1,h/w)) }} />
    {full ? name + ' · ' : ''}{ratio}
  </>} options={formats.map(id => {
    const spec = FORMATS[id];
    return { id, name:spec.name + ' · ' + spec.w + ' × ' + spec.h + ' · ' + spec.use };
  })} />;
}

export function TextField({ label, value, onChange, max = 120, lines, placeholder, disabled, type = 'text', required, autoFocus }: {
  label: string; value: string; onChange: (s: string) => void; max?: number; lines?: number; placeholder?: string;
  disabled?: boolean; type?: 'text'|'email'|'url'|'search'; required?: boolean; autoFocus?: boolean;
}) {
  const props = { value, maxLength: max, placeholder, disabled, autoFocus, required, dir:'auto' };
  return <label className="vc-field"><span>{label}{value.length > max * .8 && <small>{value.length}/{max}</small>}</span>
    {lines ? <textarea {...props} rows={lines} onChange={e => onChange(e.target.value)}/> :
      <input {...props} type={type} onChange={e => onChange(e.target.value)}/>}
  </label>;
}

export function Options<T extends string>({ label, value, options, onChange, disabled }: {
  label: string; value: T; options: readonly (T | {id: T; name: string})[]; onChange: (value: T) => void; disabled?: boolean;
}) {
  return <label className="vc-field"><span>{label}</span><select value={value} onChange={e => onChange(e.target.value as T)} disabled={disabled}>
    {options.map(item => typeof item === 'string' ? <option key={item} value={item}>{item}</option> :
      <option key={item.id} value={item.id}>{item.name}</option>)}
  </select></label>;
}

export function Slider({ label, value, onChange, min = 0, max = 1, step = .01, display }: {
  label: string; value: number; onChange: (v: number) => void; min?: number; max?: number; step?: number; display?: string;
}) {
  return <label className="vc-field vc-slider"><span>{label}<b>{display || Math.round(value * 100) + '%'}</b></span>
    <input type="range" min={min} max={max} step={step} aria-label={label} value={value} onChange={e => onChange(Number(e.target.value))}/></label>;
}

export function Toggle({ label, checked, onChange, disabled }: { label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return <label className="vc-toggle"><input type="checkbox" checked={checked} disabled={disabled} onChange={e => onChange(e.target.checked)}/>
    <span aria-hidden="true">{checked && <Check size={13}/>}</span>{label}</label>;
}

export function FileButton({ accept, onFiles, children, multiple, label, disabled, className = 'vc-btn' }: {
  accept: string; onFiles: (files: File[]) => unknown; children: ReactNode; multiple?: boolean; label: string; disabled?: boolean; className?: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  return <>
    <input type="file" ref={ref} tabIndex={-1} hidden aria-label={label} accept={accept} multiple={multiple} disabled={disabled}
      onChange={e => { const list = Array.from(e.target.files ?? []); e.target.value = ''; if (list.length) void onFiles(list); }}/>
    <button type="button" className={className} disabled={disabled} title={label} aria-label={label} onClick={() => ref.current?.click()}>{children}</button>
  </>;
}

export function useTask() {
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [error, setError] = useState('');
  const run = async (task: () => Promise<unknown>) => {
    if (lock.current) return;
    lock.current = true;
    setError(''); setBusy(true);
    try { await task(); }
    catch (e) { setError(messageOf(e)); }
    finally { lock.current = false; setBusy(false); }
  };
  return { busy, error, setError, run };
}

export function useInView<T extends Element>() {
  const ref = useRef<T>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const obs = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) { setVisible(true); obs.disconnect(); }
    }, { rootMargin: '120px' });
    if (ref.current) obs.observe(ref.current);
    return () => obs.disconnect();
  }, []);
  return { ref, visible };
}

export function AssetPreview({ asset, controls }: { asset: Asset; controls?: boolean }) {
  const { client } = useCreative();
  const { ref, visible } = useInView<HTMLSpanElement>();
  const [src, setSrc] = useState('');
  const type = mediaType(asset.mime);
  useEffect(() => {
    if (!visible || type === 'audio' && !controls) return;
    const controller = new AbortController();
    let owned = '';
    const url = client.source(asset.id);
    if (!url.startsWith('/api/')) setSrc(url);
    else void fetch(url, { headers: studioUserHeaders(url), signal:controller.signal, cache:'no-store' })
      .then(res => res.ok ? res.blob() : Promise.reject())
      .then(blob => { if (!controller.signal.aborted) setSrc(owned = URL.createObjectURL(blob)); })
      .catch(() => {});
    return () => { controller.abort(); if (owned) URL.revokeObjectURL(owned); };
  }, [asset.id, client, visible, type, controls]);
  return <span ref={ref} className="vc-asset">
    {type === 'audio' && (!controls || !src) ? <Music2 size={22}/> :
      !src ? <Spinner/> : type === 'image' ? <img src={src} alt=""/> : type === 'audio' ? <audio controls src={src}/> :
      <video playsInline muted={!controls} controls={controls} src={src} preload="metadata"/>}
  </span>;
}

export const dateLabel = (date: string) => new Intl.DateTimeFormat(undefined, {month:'short',day:'numeric', hour:'numeric',minute:'2-digit'}).format(new Date(date));
export const assetSize = (asset: Asset) => asset.bytes > 1024 ** 2 ? (asset.bytes / (1024 ** 2)).toFixed(1) + ' MB' : Math.ceil(asset.bytes / 1024) + ' KB';
export const timeLabel = (time: number) => Math.floor(time/60) + ':' + (time % 60).toFixed(1).padStart(4, '0');
