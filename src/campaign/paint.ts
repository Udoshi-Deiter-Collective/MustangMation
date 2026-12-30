import { captionsFor } from './captions';
export { captionsFor } from './captions';
import { activeCaption, textPose } from './motion';
import {drawProduct,photoArea} from './product';
import {allowsInternalBreaks, breakRun, textDirection} from './typography';
import { atTime, cropFor, FORMATS, readableInk, type Campaign, type Shot } from './model';

type Context = CanvasRenderingContext2D;
export type Visual = HTMLImageElement | HTMLVideoElement | HTMLCanvasElement | OffscreenCanvas;
export type Layers = Map<string, Visual>;
type Rect = { x: number; y: number; w: number; h: number };
type Align = 'left' | 'center' | 'right';
const faces = {
  Modern: '"DM Sans", sans-serif',
  Classic: 'Georgia, "Times New Roman", serif',
  Display: '"Bricolage Grotesque", sans-serif',
  Mono: '"JetBrains Mono", monospace',
};
const sans = faces.Modern;
const clamp = (n: number) => Math.max(0, Math.min(1, n));
const smooth = (n: number) => clamp(n) ** 2 * (3 - 2 * clamp(n));
const pos = (align: Align) => align === 'left' ? 0 : align === 'right' ? 1 : .5;

export async function loadFonts() {
  await Promise.all([document.fonts.load('700 60px "DM Sans"'), document.fonts.load('500 42px "DM Sans"'),
    document.fonts.load('700 60px "Bricolage Grotesque"'), document.fonts.load('700 44px "JetBrains Mono"')]);
}

function setFont(ctx: Context, size: number, family: string, weight: number, spacing = 0) {
  ctx.font = weight + ' ' + size + 'px ' + family;
  ctx.letterSpacing = (spacing * size) + 'px';
  ctx.textBaseline = 'middle';
}

function wrap(ctx: Context, text: string, width: number) {
  const lines: string[] = [];
  const measure = (s: string) => ctx.measureText(s).width;
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const word of paragraph.trim().split(/\s+/)) {
      if (!word) continue;
      const candidate = line ? line + ' ' + word : word;
      if (measure(candidate) <= width) { line = candidate; continue; }
      if (line) lines.push(line);
      line = '';
      // Split oversized unbroken words or scripts without spaces by grapheme.
      if (measure(word) > width) {
        const parts=breakRun(word,width,measure);
        line=parts.pop() ?? '';
        lines.push(...parts);
      } else line = word;
    }
    if (line) lines.push(line);
  }
  return lines;
}

function fit(ctx: Context, text: string, width: number, height: number, start: number, min: number,
  font = sans, weight = 700, spacing = 0, leading = 1.08) {
  const direction=textDirection(text);
  ctx.direction=direction;
  if(direction==='rtl'){
    // Negative tracking can break joining scripts and clip marks above the line.
    spacing=0;
    leading=Math.max(leading,1.18);
  }
  let size = start;
  while (true) {
    setFont(ctx, size, font, weight, spacing);
    const lines = wrap(ctx, text, width);
    const h = lines.length * leading * size;
    if (size <= min || h <= height && text.split(/\s+/).every(word => allowsInternalBreaks(word) || ctx.measureText(word).width <= width)) {
      return { lines, size, height: h, lineHeight: size * leading, overflow: h > height || lines.some(line => ctx.measureText(line).width > width + 1),
        font, weight, spacing, direction };
    }
    size = Math.max(min, size * .934);
  }
}

function drawText(ctx: Context, block: ReturnType<typeof fit>, x: number, top: number, width: number,
  color: string, align: Align, reveal = 1) {
  ctx.save();
  setFont(ctx, block.size, block.font, block.weight, block.spacing);
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.direction=block.direction;
  if (reveal < 1) {
    ctx.beginPath();
    const start=block.direction==='rtl'?x+width+2-(width+4)*reveal:x-2;
    ctx.rect(start, top - block.size * .14, (width + 4) * reveal, block.height + block.size * .28);
    ctx.clip();
  }
  block.lines.forEach((line, i) => ctx.fillText(line, x + width * pos(align), top + (i + .5) * block.lineHeight, width));
  ctx.restore();
}

function rounded(ctx: Context, rect: Rect, radius: number, color: string) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(rect.x, rect.y, rect.w, rect.h, radius);
  ctx.fill();
}

export function imageBox(art: Visual, r: Rect, shot: Pick<Shot, 'x' | 'y' | 'zoom' | 'fit'>, magnify = 1) {
  const w = 'videoWidth' in art ? art.videoWidth : 'naturalWidth' in art ? art.naturalWidth : art.width;
  const h = 'videoHeight' in art ? art.videoHeight : 'naturalHeight' in art ? art.naturalHeight : art.height;
  if (!w || !h) return null;
  const size = (shot.fit === 'contain' ? Math.min : Math.max)(r.w / w, r.h / h) * magnify * shot.zoom;
  return { x: r.x + (r.w - w * size) * shot.x, y: r.y + (r.h - h * size) * shot.y, w: w * size, h: h * size };
}

function photo(ctx: Context, rect: Rect, shot: Shot, layers: Layers, c: Campaign, p: number) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(rect.x, rect.y, rect.w, rect.h);
  ctx.clip();
  const art = layers.get(shot.media);
  const { x, y, w, h } = rect;
  if (art) {
    const crop = cropFor(shot,c.format);
    const zoom = shot.motion === 'Glide' && crop.fit === 'fill' ? 1 + .11 * p : 1;
    const box = imageBox(art, rect, crop, zoom);
    if (box) {
      if (shot.exposure || c.monochrome) ctx.filter = `brightness(${1 + shot.exposure}) grayscale(${c.monochrome ? 1 : 0})`;
      ctx.drawImage(art, box.x, box.y, box.w, box.h);
    }
  } else if (shot.media === 'abstract') {
    const max = Math.max(w, h);
    for (let i = 0; i < 3; i++) {
      const t = p * Math.PI * 2 + i * 2.2;
      const a = x + w * (.72 + .28 * Math.cos(t)), b = y + h * (.3 + .26 * Math.sin(t));
      const grad = ctx.createRadialGradient(a, b, 0, a, b, max * .58);
      grad.addColorStop(0, c.brand.accent + ['fa','95','66'][i]);
      grad.addColorStop(1, c.brand.accent + '00');
      ctx.fillStyle = grad;
      ctx.fillRect(x, y, w, h);
    }
    ctx.strokeStyle = c.brand.ink + '62';
    ctx.lineWidth = Math.max(1, max * .001);
    for (let i = 0; i < 24; i++) {
      ctx.beginPath();
      ctx.ellipse(x + w * .75, y + h * .28, max * (.27 + i * .009), max * (.13 + i * .012), .5 * p + i * .035, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
  ctx.restore();
}

function brand(ctx: Context, c: Campaign, layers: Layers, box: Rect, align: Align) {
  const logo = c.brand.logo && layers.get(c.brand.logo);
  if (logo) {
    const target = imageBox(logo, { ...box, x: box.x + pos(align) * box.w * .25, w: box.w * .75 }, { x: pos(align), y:.5, zoom:1, fit:'contain' });
    if (target) ctx.drawImage(logo, target.x, target.y, target.w, target.h);
  } else {
    const word = c.brand.name;
    const font = fit(ctx, word, box.w, box.h, box.h * .71, box.h * .3, faces[c.brand.face], 700, -.035);
    drawText(ctx, font, box.x, box.y + (box.h - font.height) / 2, box.w, c.brand.ink, align);
    if (font.overflow) return false;
  }
  return true;
}

function action(ctx: Context, label: string, box: Rect, accent: string, align: Align, radius: number) {
  if (!label.trim()) return true;
  const font = fit(ctx, label, box.w - box.h * .6, box.h * .77, box.h * .395, box.h * .26, sans, 700, -.015);
  const width = Math.min(box.w, Math.max(...font.lines.map(l => ctx.measureText(l).width)) + box.h * 1.1);
  const x = box.x + (box.w - width) * pos(align);
  rounded(ctx, { ...box, x, w: width }, radius, accent);
  drawText(ctx, font, x, box.y + (box.h - font.height) / 2, width, readableInk(accent), 'center');
  return !font.overflow;
}

export const framing = (w: number, h: number) => h / w >= 1.7 && w >= 720
  ? { x: w * .09, y: h * .146, w: w * .82, h: h * .50 }
  : { x: w * .065, y: h * .065, w: w * .87, h: h * .87 };

function drawGuide(ctx: Context, w: number, h: number) {
  // Banners reserve space relative to their short edge. A percentage of
  // their full width would put the line through the call to action.
  const r = w / h > 3
    ? { x: h * .14, y: h * .04, w: w - h * .28, h: h * .92 }
    : framing(w, h);
  const unit = Math.min(w, h);
  // A dark edge keeps the guide distinct on pale product photography.
  const weight = Math.max(1, unit * .003);
  ctx.strokeStyle = 'rgba(0,0,0,.65)';
  ctx.lineWidth = weight * 2;
  ctx.setLineDash([Math.max(3, unit * .01), Math.max(2, unit * .007)]);
  ctx.strokeRect(r.x, r.y, r.w, r.h);
  ctx.strokeStyle = '#4affd7';
  ctx.lineWidth = weight;
  ctx.strokeRect(r.x, r.y, r.w, r.h);
}

type MotionTime = { motion:NonNullable<Shot['textMotion']>; elapsed:number; length:number };
type TextBox = ReturnType<typeof fit>;

/** Transform the fitted copy in its own space. A key can never move the brand,
 * call to action, product or required disclosure. */
function motionCopy(ctx:Context, timing:MotionTime, blocks:{block:TextBox;top:number}[], x:number, width:number, color:string, align:Align){
  const {motion,elapsed,length}=timing;
  const count=blocks.reduce((n,b)=>n+b.block.lines.length,0);
  const pivot=x+width*pos(align);
  const top=blocks[0].top;
  const last=blocks[blocks.length-1];
  const height=last.top+last.block.height-top;
  const middle=top+height/2;
  const pose=textPose(motion,elapsed,length);
  const cascade=motion.mode==='Cascade';
  ctx.save();
  if(!cascade){
    // Reserve room for translation inside the safe area, including rotated or tall scripts.
    const maxDistance=height*(1-pose.scale)/2 + Math.min(8,height*.035);
    ctx.globalAlpha*=pose.opacity;
    ctx.translate(pivot,middle+pose.y*maxDistance);
    ctx.scale(pose.scale,pose.scale);
    ctx.translate(-pivot,-middle);
  }
  let line=0;
  for(const item of blocks){
    const b=item.block;
    if(!cascade){
      drawText(ctx,b,x,item.top,width,color,align,pose.reveal);
      continue;
    }
    for(const [i,text] of b.lines.entries()){
      const unit=textPose(motion,elapsed,length,line++,count);
      ctx.save();
      ctx.globalAlpha*=unit.opacity;
      drawText(ctx,{...b,lines:[text],height:b.lineHeight},x,item.top+i*b.lineHeight+unit.y*b.size*.23,width,color,align);
      ctx.restore();
    }
  }
  ctx.restore();
}

function drawCaption(ctx:Context, block:TextBox, box:Rect, style:Campaign['captionStyle'], fraction:number){
  const top=box.y+(box.h-block.height)*.5;
  drawText(ctx,block,box.x,top,box.w,'#fff','center');
  const mode=style??'Plain';
  const active=activeCaption(block.lines,fraction,mode);
  if(!active) return;
  ctx.save();
  setFont(ctx,block.size,block.font,block.weight,block.spacing);
  ctx.direction=block.direction;
  ctx.textAlign='center';
  ctx.fillStyle='#ffe271';
  const mid=box.x+box.w*.5;
  for(let i=0;i<=active.line;i++){
    if(mode==='Highlight word' && i!==active.line) continue;
    const line=block.lines[i];
    const y=top+(i+.5)*block.lineHeight;
    if(i<active.line){ctx.fillText(line,mid,y,box.w);continue;}
    const width=ctx.measureText(line).width;
    const start=ctx.measureText(line.slice(0,active.from)).width;
    const end=ctx.measureText(line.slice(0,active.to)).width;
    const a=mode==='Karaoke'?0:start, b=start+(end-start)*active.fraction;
    const left=block.direction==='rtl' ? mid+width/2-b : mid-width/2+a;
    // Clip another draw of the entire line, preserving text shaping and measured spacing.
    ctx.save();
    ctx.beginPath();
    ctx.rect(left,y-block.lineHeight*.62,b-a,block.lineHeight*1.24);
    ctx.clip();
    ctx.fillText(line,mid,y,box.w);
    if(mode==='Highlight word') ctx.fillRect(left,y+block.lineHeight*.43,b-a,Math.max(1,block.size*.06));
    ctx.restore();
  }
  ctx.restore();
}

// A separate title card has the same coordinates as the designed picture.
// Keep the space planned for subtitles free, even when the SRT is external.
type EditLayer = 'picture' | 'titles';

function drawBanner(ctx: Context, c: Campaign, layers: Layers, shot: Shot, w: number, fullHeight: number, p: number, enter: number, productTime:number, time:number, timing?:MotionTime, layer?:EditLayer) {
  const errors: string[] = [];
  const long = w / fullHeight > 5;
  // Draw the caption below the copy and action, keeping the product area
  // at exactly the same coordinates as in the editor's drag controls.
  const captionH = c.captions && c.kind !== 'still' && c.narration.trim()
    ? Math.round(fullHeight * .26) : 0;
  const h = fullHeight - captionH;
  const areaBox=photoArea(c,shot);
  const rtl=textDirection(shot.headline+' '+shot.body)==='rtl';
  const align=c.align==='auto'?(rtl?'right':'left'):c.align;
  if (layer !== 'titles') {
    photo(ctx, areaBox, shot, layers, c, p);
    drawProduct(ctx,c,shot,layers,productTime);
  }
  if (layer === 'picture') return errors;
  const margin = areaBox.w + h * .14;
  const actionWidth = w * (long ? .235 : .30);
  const area = w - margin - actionWidth - h * .14;
  const x=rtl?w-margin-area:margin;
  const { accent, ink, face } = c.brand;
  if (!brand(ctx, c, layers, { x, y: .05 * h, w:area, h:.23 * h }, align)) errors.push('Shorten the display name.');
  const head = fit(ctx, shot.headline, area, h * .39, h * .3 * c.textScale, 10, faces[face], 700, -.025);
  if (timing) motionCopy(ctx,timing,[{block:head,top:h*.30}],x,area,ink,align);
  else drawText(ctx, head, x, h * .30, area, ink, align, enter);
  if (head.overflow) errors.push('Shorten the banner headline.');
  const line = c.brand.disclosure || shot.body;
  const small = fit(ctx, line, area, h * .24, h * .137, 8, sans, 500);
  drawText(ctx, small, x, h * .72, area, ink, align);
  if (small.overflow) errors.push('Shorten the banner copy or choose a larger placement.');
  if (!action(ctx, c.cta, {x:rtl?h*.14:w - actionWidth, y:h * .335, w:actionWidth - h * .14, h:h * .33}, accent, rtl?'right':'left', h * .15))
    errors.push('Shorten the call to action.');
  if (captionH && layer !== 'titles') {
    const cue = captionsFor(c).find(cue => time >= cue.start && time < cue.end);
    if (cue) {
      const left = rtl ? 0 : areaBox.w;
      const inset = Math.ceil(captionH * .29);
      const width = w - areaBox.w - 2 * inset;
      const text = fit(ctx,cue.text,width,captionH*.9,captionH*.63,9,sans,700,0,1.1);
      ctx.fillStyle='#09090c';
      ctx.fillRect(left,h,w-areaBox.w,captionH);
      drawCaption(ctx,text,{x:left+inset,y:h,w:width,h:captionH},c.captionStyle,(time-cue.start)/(cue.end-cue.start));
      if(text.overflow) errors.push('Shorten the captions or use a larger display size.');
    }
  }
  return errors;
}

/** The same painter drives the editor, proof sheets, animation, video and still exports. */
export function paint(ctx: Context, c: Campaign, layers: Layers, time: number, opts: { guide?: boolean; clean?: boolean; endCard?: boolean; hold?: boolean; layer?: EditLayer } = {}) {
  const { w, h } = FORMATS[c.format];
  const { shot, progress, start, length } = atTime(c, time);
  const titles = opts.layer === 'titles';
  const animate = !titles && !opts.hold && c.kind !== 'still' && shot.motion !== 'None';
  // A still from a moving ad keeps the exact crop, subject pose and clip
  // position. Hold suppresses the text entrance and full-screen wipe only.
  const productTime=c.kind==='still'?0:progress;
  const p = shot.motion==='None'?0:productTime;
  const timing = !titles && shot.textMotion && c.kind !== 'still' && (!opts.hold || shot.textMotion.mode==='Keyframes')
    ? {motion:shot.textMotion, length, elapsed:Math.max(0,time-start)} : undefined;
  const enter = animate ? smooth((time - start + .08) / Math.min(.7, .38 * length)) : 1;
  const { base, accent, ink, face, disclosure } = c.brand;
  const errors: string[] = [];
  ctx.save();
  ctx.setTransform(ctx.canvas.width / w, 0, 0, ctx.canvas.height / h, 0, 0);
  ctx.imageSmoothingQuality = 'high';
  if (titles) {
    ctx.clearRect(0,0,w,h);
  } else {
    ctx.fillStyle = base;
    ctx.fillRect(0,0,w,h);
  }
  if (opts.clean) {
    photo(ctx, { x: 0, y: 0, w, h }, shot, layers, c, p);
    drawProduct(ctx,c,shot,layers,productTime);
    if(opts.endCard) {
      // The advanced renderer adds its own title and caption tracks. Keep the
      // advertiser's sign-off between those bands in the 1080 x 1920 portrait.
      const note=fit(ctx,disclosure,760,125,30,23,sans,500,0,1.15);
      const extra=disclosure ? note.height+16 : 0;
      const y=908-212-extra;
      rounded(ctx,{x:128,y,w:824,h:212+extra},28,base);
      if(!brand(ctx,c,layers,{x:175,y:y+21,w:730,h:60},'center')) errors.push('Shorten the brand name for the final panel.');
      if(!action(ctx,c.cta,{x:166,y:y+100,w:748,h:80},accent,'center',40)) errors.push('Shorten the final action.');
      if(note.overflow) errors.push('The required wording needs more room on the final panel.');
      if(disclosure) drawText(ctx,note,160,y+196,760,ink,'center');
    }
    ctx.restore();
    return errors;
  }
  if (w / h > 3) {
    const messages = drawBanner(ctx, c, layers, shot, w, h, p, enter,productTime,time,timing,opts.layer);
    if (opts.guide) drawGuide(ctx, w, h);
    ctx.restore();
    return messages;
  }
  const u = Math.min(w, h);
  const horizontal = w >= h * 1.3;
  const vertical = h / w >= 1.7 && w >= 720;
  const split = c.layout === 'Split' || c.layout === 'Editorial';
  const column = split && w >= h;
  const stacked = split && !column;
  const poster = c.layout === 'Poster';
  const frame = c.layout === 'Frame';
  const rtl=textDirection(shot.headline+' '+shot.body)==='rtl';
  const align: Align = c.align !== 'auto' ? c.align : c.layout === 'Center' || frame || c.layout === 'Editorial' ? 'center' : rtl?'right':'left';
  let safe = framing(w, h);
  const gap = u * .025;
  const image=photoArea(c,shot);
  if (!titles) photo(ctx, image, shot, layers, c, p);
  if (!titles && !split) {
    const side=horizontal && align!=='center';
    const fromRight=side && align==='right';
    const shade=ctx.createLinearGradient(fromRight?w:0,0,side&&!fromRight?w:0,side?0:h);
    const tint = (a: number) => base + Math.round(255 * clamp(a * c.overlay)).toString(16).padStart(2, '0');
    if (side) {
      shade.addColorStop(0, tint(1.28)); shade.addColorStop(.46, tint(.75)); shade.addColorStop(1, tint(.03));
    } else {
      shade.addColorStop(0, tint(.82)); shade.addColorStop(vertical ? .27 : .32, tint(.08));
      shade.addColorStop(vertical ? .59 : .88, tint(1.15)); shade.addColorStop(1, tint(vertical ? .46 : 1.19));
    }
    ctx.fillStyle = shade;
    ctx.fillRect(0,0,w,h);
  }
  if (!titles && frame) {
    ctx.strokeStyle = accent;
    ctx.lineWidth = u * .005;
    ctx.strokeRect(.032 * u, .032 * u, w - .064 * u, h - .064 * u);
  }
  if (!titles && c.kind!=='still' && shot.motion === 'Pulse') {
    const cycle = (p * 2) % 1;
    ctx.save();
    ctx.globalAlpha = .65 * (1 - cycle);
    ctx.lineWidth = .036 * u * (1 - cycle);
    ctx.strokeStyle = accent;
    ctx.beginPath();
    ctx.arc(image.x + image.w * .6, image.y + image.h * .45, (.13 + cycle * .7) * u, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }
  // Tint, exposure, crop and monochrome affect the setting only. Preserve
  // the customer's original product pixels over it and keep text above both.
  if (!titles) drawProduct(ctx,c,shot,layers,productTime);
  if (opts.layer === 'picture') {
    ctx.restore();
    return errors;
  }
  if (column) safe.w = w * .5 - safe.x - .03 * u;
  else if (horizontal && align !== 'center') safe.w *= .72;
  if(column?rtl:horizontal&&align==='right')safe.x=w-safe.x-safe.w;
  if (stacked) {
    const top = image.y + image.h + .024 * u;
    safe = { ...safe, y:top, h:safe.y + safe.h - top };
  }
  const compact = stacked && vertical || column && w === h;
  const { x, y, w:width } = safe;
  const unit = compact ? u * .77 : u;
  const brandBox = { x, y, w:width, h:unit * (c.brand.logo ? .09 : .064) };
  if (!brand(ctx, c, layers, brandBox, align)) errors.push('Shorten the brand name.');
  const showCaption = c.captions && c.kind !== 'still' && Boolean(c.narration.trim());
  const footerH = disclosure.trim() ? Math.max(26 / 1200 * u, 9) * (vertical ? 2.5 : 2.8) : 0;
  const small = fit(ctx, disclosure, width, footerH, Math.max(9, unit * .021), Math.max(8, unit * .014), sans, 500);
  if (disclosure && small.overflow) errors.push('The disclosure needs more room. Choose a larger placement or reduce its length.');
  const baseY = safe.y + safe.h;
  const footerY = baseY - small.height;
  if (disclosure) drawText(ctx, small, x, footerY, width, ink, align);
  const captionH = showCaption ? .099 * u : 0;
  const captionY = footerY - (disclosure ? gap * .55 : 0) - captionH;
  const ctaH = c.cta.trim() ? unit * .084 : 0;
  const ctaY = captionY - (showCaption || disclosure ? gap * .6 : 0) - ctaH;
  const top = brandBox.y + brandBox.h + gap;
  const available = ctaY - top - (ctaH ? gap * 1.25 : 0);
  const body = fit(ctx, shot.body, width, available * .41, unit * .037 * c.textScale, Math.max(9, unit * .024), sans, 500, -.012, 1.24);
  const space = body.lines.length ? .018 * unit : 0;
  const headline = fit(ctx, poster ? shot.headline.toUpperCase() : shot.headline, width, available - body.height - space,
    unit * (poster ? .135 : horizontal || column ? .093 : .101) * c.textScale, Math.max(12,unit * .048),
    faces[face], face === 'Classic' ? 500 : 700, face === 'Mono' ? -.045 : -.038, 1.02);
  if (body.overflow || headline.overflow) errors.push('Copy exceeds the frame. Shorten it, reduce text size or change layout.');
  const block = headline.height + body.height + space;
  const startY = top + (available - block) * (column || c.layout === 'Center' ? .51 : 1);
  if(timing) {
    motionCopy(ctx,timing,[{block:headline,top:startY},{block:body,top:startY+headline.height+space}],x,width,ink,align);
  } else {
    ctx.save();
    if (animate) {
      ctx.translate(0, unit * .04 * (1 - enter));
      ctx.globalAlpha = shot.motion === 'Type' ? 1 : .27 + .73 * enter;
    }
    drawText(ctx, headline, x, startY, width, ink, align, shot.motion === 'Type' ? enter : 1);
    drawText(ctx, body, x, startY + headline.height + space, width, ink, align);
    ctx.restore();
  }
  if (!action(ctx, c.cta, { x, y: ctaY, w: width, h: ctaH }, accent, align, poster ? .009 * u : .05 * u))
    errors.push('Shorten the call to action.');
  if (showCaption && !titles) {
    const caption = captionsFor(c).find(cue => time >= cue.start && time < cue.end);
    if (caption) {
      const text = fit(ctx, caption.text, width - gap, captionH * .90, .033 * u, .023 * u, sans, 700, 0, 1.1);
      rounded(ctx, { x, y:captionY, w:width, h:captionH }, gap * .32, '#050506eb');
      drawCaption(ctx,text,{x:x+gap*.5,y:captionY,w:width-gap,h:captionH},c.captionStyle,(time-caption.start)/(caption.end-caption.start));
      if (text.overflow) errors.push('The subtitles need more room.');
    }
  }
  if (animate && shot.motion === 'Reveal' && enter < 1) {
    ctx.fillStyle = accent;
    ctx.fillRect(rtl?0:w * enter, 0, w * (1 - enter), h);
  }
  if (opts.guide) drawGuide(ctx, w, h);
  ctx.restore();
  return errors;
}
