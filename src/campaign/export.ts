import {
  FORMATS, campaignCopy, urlAllowed, timeline, atTime, applyVariant, type Asset, type Campaign, type Format, type Variant,
} from './model';
import { compactFrames, isDisplay, rasterTarget, sizeTarget } from './display';
import { fileName, writeCsv } from './batch';
import { finishVideo, type CampaignClient } from './client';
import { SceneMedia } from './media';
import { paint, captionsFor } from './paint';

export const outputs = { jpg: 'JPEG', png: 'PNG', webp: 'WebP', photo: 'Clean photo', movie: 'Video', gif: 'Animated GIF', html: 'HTML5 ad' };
export type Output = keyof typeof outputs;
export type Progress = (pct: number, label: string) => void;
export type RenderOpts = {
  compact?: boolean;
  master?: { id:string;revision:number };
  campaign: Campaign; client: CampaignClient; assets: Asset[]; output: Output; signal: AbortSignal; report: Progress; time: number;
};

export function saveFile(file: Blob, name: string) {
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.download = name;
  link.href = url;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

function blob(canvas: HTMLCanvasElement, mime: string, quality?: number) {
  return new Promise<Blob>((resolve, reject) => canvas.toBlob(out => out && out.type === mime ?
    resolve(out) : reject(new Error('This browser could not encode ' + mime + '.')), mime, quality));
}

async function picture(canvas: HTMLCanvasElement, output: Output) {
  if (output === 'png') return blob(canvas, 'image/png');
  if (output === 'webp') return blob(canvas, 'image/webp', .94);
  let jpg = await blob(canvas, 'image/jpeg', .94);
  if (canvas.width < 1000) {
    for (const q of [.87,.78,.69,.54,.4]) {
      if (jpg.size <= rasterTarget) break;
      jpg = await blob(canvas, 'image/jpeg', q);
    }
    if (jpg.size > rasterTarget) throw new Error('Display image exceeds 150 KB. Use less detailed artwork.');
  }
  return jpg;
}

export function subtitleFile(c: Campaign) {
  const stamp = (t: number) => new Date(Math.round(t * 1000)).toISOString().slice(11,23).replace('.',',');
  return captionsFor(c).map((cue, i) => `${i+1}\n${stamp(cue.start)} --> ${stamp(cue.end)}\n${cue.text}\n`).join('\n');
}

type Draw = (time: number, hold?: boolean) => Promise<void>;

async function video(canvas: HTMLCanvasElement, media: SceneMedia, draw: Draw, options: RenderOpts) {
  const { campaign: c, client, signal, report } = options;
  const { Output, BufferTarget, CanvasSource, AudioBufferSource, Mp4OutputFormat, WebMOutputFormat, canEncodeVideo, canEncodeAudio } = await import('mediabunny');
  const width = canvas.width, height = canvas.height, fps = 30;
  const bitrate = width > 2000 ? 18000000 : width < 1000 ? 2000000 : 8000000;
  const mix = await media.mix(c);
  const h264 = await canEncodeVideo('avc', { width, height, bitrate, frameRate:fps });
  const aac = !!mix && await canEncodeAudio('aac', { numberOfChannels: 2, sampleRate:48000, bitrate: 192000 });
  const mp4 = h264 && (!mix || aac || client.signedIn);
  if (!mp4 && !await canEncodeVideo('vp9', { width, height, bitrate, frameRate:fps })) {
    throw new Error('This browser cannot encode the selected size. Try a smaller placement or a current Chrome browser on HTTPS.');
  }
  const output = new Output({ target: new BufferTarget(), format: mp4 ? new Mp4OutputFormat({ fastStart: 'in-memory' }) : new WebMOutputFormat() });
  const visual = new CanvasSource(canvas, { codec: mp4 ? 'avc' : 'vp9', bitrate, keyFrameInterval: 1, latencyMode: 'quality' });
  output.addVideoTrack(visual, { frameRate: fps });
  const sound = mix ? new AudioBufferSource({ codec: aac && mp4 ? 'aac' : 'opus', bitrate: 192000 }) : null;
  if (sound) output.addAudioTrack(sound);
  await output.start();
  try {
    if (sound && mix) { await sound.add(mix); sound.close(); }
    for (let frame = 0; frame < c.duration * fps; frame++) {
      signal.throwIfAborted();
      await draw(frame / fps);
      await visual.add(frame / fps, 1 / fps);
      if (frame % 5 === 0) report(frame / (fps * c.duration) * (client.signedIn ? .82 : .99), 'Rendering video');
    }
    visual.close();
    await output.finalize();
    const file = new Blob([output.target.buffer!], { type: mp4 ? 'video/mp4' : 'video/webm' });
    if (!client.signedIn) return file;
    report(.85, 'Finishing MP4 on the server');
    return await finishVideo(file, signal, options.master);
  } catch (err) {
    if (output.state === 'started') await output.cancel().catch(() => {});
    throw err;
  }
}

async function gif(ctx: CanvasRenderingContext2D, draw: Draw, opt: RenderOpts) {
  const { GIFEncoder, quantize, applyPalette } = await import('gifenc');
  const { width, height } = ctx.canvas;
  if (opt.campaign.duration > 30) throw new Error('GIF duration is limited to 30 seconds. Shorten the animation.');
  if (opt.compact && isDisplay(opt.campaign.format)) {
    const { campaign, signal, report } = opt;
    const plans = campaign.shots.length === 1 ? [4, 2] : [1];
    for (const [step,samples] of plans.entries()) {
      const frames = compactFrames(campaign, samples);
      const images = [];
      for (const frame of frames) {
        signal.throwIfAborted();
        await draw(frame.time, frame.hold);
        images.push(ctx.getImageData(0,0,width,height).data);
      }
      const colors = [128,64,32,16];
      for (const [n,count] of colors.entries()) {
        const encoded = GIFEncoder();
        report((step+n/colors.length)/plans.length, 'Optimizing display GIF');
        for (const [i,data] of images.entries()) {
          signal.throwIfAborted();
          const palette = quantize(data,count,{format:'rgb444'});
          encoded.writeFrame(applyPalette(data,palette,'rgb444'),width,height,{palette,repeat:-1,delay:frames[i].delay});
          await new Promise(resolve => setTimeout(resolve,0));
        }
        encoded.finish();
        const bytes = encoded.bytes();
        if (bytes.length <= rasterTarget) return new Blob([bytes],{type:'image/gif'});
      }
    }
    throw new Error('This GIF needs more than 150 KB. Try fewer scenes, simpler imagery or an HTML5 ad.');
  }
  const output = GIFEncoder();
  const fps = 4;
  const total = opt.campaign.duration * fps;
  for (let frame = 0; frame < total; frame++) {
    opt.signal.throwIfAborted();
    await draw(frame / fps);
    const { data } = ctx.getImageData(0,0,width,height);
    const palette = quantize(data, 128, {format:'rgb444'});
    output.writeFrame(applyPalette(data,palette,'rgb444'),width,height,{palette, repeat:-1, delay: 250});
    opt.report((frame + 1) / total, 'Building animation');
    await new Promise(r => setTimeout(r,0));
  }
  output.finish();
  return new Blob([output.bytes()], {type:'image/gif'});
}

// A self-contained, finite HTML display unit. Photo text and brand elements are
// rendered into each frame, so it needs no fonts, scripts, trackers or CDN.
async function html(canvas: HTMLCanvasElement, draw: Draw, opt: RenderOpts) {
  const { campaign: c, signal } = opt;
  if (!urlAllowed(c.url)) throw new Error('Add the destination URL in Copy for a clickable display ad.');
  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  const url = new URL(c.url).href.replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;');
  const label = (c.alt || c.title).replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;');
  const tags: string[] = [];
  const slides = timeline(c);
  for (const { start, index, length } of slides) {
    signal.throwIfAborted();
    await draw(start + length / 2, true);
    zip.file('art-' + index + '.jpg', await picture(canvas, 'jpg'));
    const motion = c.kind !== 'still' && slides.length === 1 && c.shots[0].motion !== 'None' ? 'pan' : 'appear';
    const duration = motion === 'pan' ? Math.min(30,c.duration) : index ? .38 : 0;
    const delay = start * Math.min(30,c.duration) / c.duration;
    tags.push(`<img alt="" src="art-${index}.jpg" style="animation:${motion} ${duration}s ${delay}s both">`);
  }
  zip.file('index.html', `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="ad.size" content="width=${canvas.width},height=${canvas.height}"><title>Display</title>
<style>*{margin:0}a{display:block;position:relative;width:${canvas.width}px;height:${canvas.height}px;overflow:hidden}img{position:absolute;inset:0;width:100%;height:100%}@keyframes appear{from{opacity:0}to{opacity:1}}@keyframes pan{from{transform:scale(1.035)}to{transform:scale(1)}}@media(prefers-reduced-motion:reduce){img{animation:none!important}}</style></head>
<body><a href="${url}" aria-label="${label}" target="_blank" rel="noopener noreferrer">${tags.join('')}</a></body></html>`);
  return zip.generateAsync({ type:'blob', compression:'DEFLATE' });
}

export async function renderOne(opts: RenderOpts) {
  const { campaign: c, output, assets, client, signal } = opts;
  const canvas = document.createElement('canvas');
  const { w, h } = FORMATS[c.format];
  if (output === 'gif' && Math.max(w,h) > 1920) throw new Error('Choose a GIF placement up to 1920 pixels.');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: output === 'gif' });
  if (!ctx) throw new Error('Canvas rendering is unavailable.');
  const media = await SceneMedia.load(c, assets, client.source, output === 'movie', signal);
  const draw: Draw = async (t, hold = false) => {
    signal.throwIfAborted();
    await media.seek(c, t);
    const errors = paint(ctx, c, media.layers, t, { hold, clean:output === 'photo' });
    if (errors.length) throw new Error(FORMATS[c.format].name + ' · ' + errors.join(' '));
  };
  try {
    if (output === 'movie') return await video(canvas, media, draw, opts);
    if (output === 'gif') return await gif(ctx, draw, opts);
    if (output === 'html') return await html(canvas, draw, opts);
    await draw(Math.max(0, Math.min(c.duration - .001, opts.time)), true);
    return await picture(canvas, output);
  } finally {
    media.dispose();
    canvas.width = canvas.height = 1;
  }
}

const suffix = (output: Output, blob: Blob) => output === 'movie' ? (blob.type === 'video/webm' ? 'webm' : 'mp4')
  : output === 'photo' ? 'jpg' : output === 'html' ? 'zip' : output;

export async function exportSet(opts: RenderOpts, sizes: Format[], rows: (Variant | undefined)[], includeCopy: boolean) {
  const { campaign: c, output, signal, report } = opts;
  const count = sizes.length * rows.length;
  if (!count) throw new Error('Choose at least one size and creative.');
  const zip = count > 1 || includeCopy ? new (await import('jszip')).default() : null;
  let n = 0, bytes = 0, oversized = 0;
  const manifest: (string | number)[][] = [];
  // The same creative must keep its filename when only a subset is downloaded.
  const positions = new Map(c.variants.map((row,i)=>[row.key,i+2]));
  for (const row of rows) {
    const version = applyVariant(c, row);
    const key = row?.key ?? 'Original';
    for (const format of sizes) {
      signal.throwIfAborted();
      const { w, h } = FORMATS[format];
      const base = [fileName(c.title), String(positions.get(key) ?? 1).padStart(3,'0'), fileName(key), w + 'x' + h].join('-');
      const update: Progress = (amount, label) => report((n + amount) / count, `${label} · ${n + 1} of ${count}`);
      update(0, 'Preparing');
      const file = await renderOne({ ...opts, campaign: { ...version, format }, report:update });
      signal.throwIfAborted();
      bytes += file.size;
      if (bytes > 400 * 1024 * 1024) throw new Error('This ZIP exceeds 400 MiB. Export fewer sizes or variants at once.');
      const name = base + (output === 'gif' && opts.compact && isDisplay(format) ? '-compact' : '') + '.' + suffix(output,file);
      const target = sizeTarget(format,output);
      if (target && file.size > target) oversized++;
      if (!zip) return { file, name, oversized };
      zip.file(name, file);
      if (output === 'movie' && version.narration && includeCopy) zip.file(base + '.srt', subtitleFile(version));
      const moving=['movie','gif','html'].includes(output);
      const selected=atTime(version,moving?0:opts.time);
      const copy=moving?campaignCopy(version):campaignCopy({...version,shots:[selected.shot]});
      manifest.push([key, row?.locale || c.market || '', name, w, h, file.size, selected.shot.headline, selected.shot.body,
        version.cta, version.url, version.brand.disclosure, version.alt, copy,target || '',target ? (file.size > target ? 'over' : 'within') : '',moving?'':selected.index+1,moving?'':opts.time]);
      n++;
    }
  }
  report(.98, 'Packaging files');
  zip!.file('manifest.csv', writeCsv(['key','locale','filename','width','height','bytes','headline','body','cta','url','disclosure','alt','social_copy','target_bytes','size_check','scene','frame_seconds'], manifest));
  const bundle = await zip!.generateAsync({ type:'blob' });
  signal.throwIfAborted();
  return { file:bundle, name:fileName(c.title) + '-campaign.zip', oversized };
}
