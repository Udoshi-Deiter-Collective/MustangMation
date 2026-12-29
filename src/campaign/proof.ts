import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import { fileName } from './batch';
import { applyVariant, atTime, FORMATS, timeline, type Campaign, type Format, type Variant } from './model';
import { SceneMedia } from './media';
import { paint } from './paint';
import type { RenderOpts } from './export';

// A review contains flattened frames and the public copy only. There are no
// account identifiers, asset URLs, tracking pixels or embedded source files.
export type ProofFrame = { format: Format; at: number; label: string };
export function proofFrames(c: Campaign, sizes: Format[], motion: boolean, time: number): ProofFrame[][] {
  const shots = timeline(c);
  const frames: ProofFrame[][] = [];
  const still: ProofFrame[] = [];
  for (const format of sizes) {
    const f = FORMATS[format];
    const label = f.name + '  /  ' + f.w + ' × ' + f.h;
    if (motion && c.kind !== 'still') {
      const row = shots.map(({ index, start, length, end }) => ({
        format,
        at: start + length / 2,
        label: 'Scene ' + (index + 1) + '  /  ' + start.toFixed(1) + '–' + end.toFixed(1) + ' s',
      }));
      for (let i = 0; i < row.length; i += 6) frames.push(row.slice(i, i + 6));
    } else {
      still.push({ format, at: c.kind === 'still' ? 0 : Math.max(0, Math.min(c.duration - 0.001, time)), label });
    }
  }
  for (let i = 0; i < still.length; i += 4) frames.push(still.slice(i, i + 4));
  return frames;
}
export function publicFields(c: Campaign, motion: boolean, time = 0) {
  const shot = motion ? c.shots[0] : atTime(c, time).shot;
  return [
    ['Advertiser', c.brand.name],
    [motion ? 'Opening headline' : 'Headline', shot.headline],
    ['Supporting text', shot.body],
    ['Action', c.cta],
    ['Required wording', c.brand.disclosure],
    ['Destination', c.url],
    ['Alt text', c.alt],
    ['Narration', motion && c.kind !== 'still' ? c.narration : ''],
  ].filter(([, value]) => value.trim());
}
const ink = rgb(0.085, 0.09, 0.11),
  gray = rgb(0.32, 0.34, 0.38),
  pale = rgb(0.953, 0.954, 0.96);
const W = 842,
  H = 595,
  M = 32;
type Line = { text: string; top: number; header: boolean };
type Width = (text: string) => number;

// Preserve line breaks and split very long URLs and unspaced languages without
// slicing a surrogate pair. Text is never silently truncated in the copy column.
export function wrapProof(text: string, width: number, measure: Width) {
  const lines: string[] = [];
  for (const para of text.replace(/\r\n?/g, '\n').split('\n')) {
    let line = '';
    for (const word of para.trim().split(/\s+/)) {
      if (!word) continue;
      if (line && measure(line + ' ' + word) <= width) {
        line += ' ' + word;
        continue;
      }
      if (line) lines.push(line);
      line = word;
      if (measure(word) > width) {
        line = '';
        for (const { segment } of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(word)) {
          if (line && measure(line + segment) > width) {
            lines.push(line);
            line = '';
          }
          line += segment;
        }
      }
    }
    lines.push(line);
  }
  return lines;
}

function columns(fields: string[][], measure: Width) {
  const pages: Line[][] = [[]];
  let top = 0;
  const room = (height: number) => {
    if (top + height <= 429) return;
    pages.push([]);
    top = 0;
  };
  for (const [name, value] of fields) {
    room(33);
    const header = () => {
      pages.at(-1)!.push({ text: name.toUpperCase(), top, header: true });
      top += 14;
    };
    header();
    for (const text of wrapProof(value, 212, measure)) {
      room(13);
      if (!top) header();
      pages.at(-1)!.push({ text, top, header: false });
      top += 13;
    }
    top += 11;
  }
  return pages;
}

function canvasOf(w: number, h: number) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('This browser cannot prepare a review sheet.');
  return ctx;
}
function textTools(doc: PDFDocument, regular: PDFFont, bold: PDFFont) {
  const measure = canvasOf(1, 1);
  const width = (text: string, size = 10, strong = false) => {
    try {
      return (strong ? bold : regular).widthOfTextAtSize(text, size);
    } catch {
      measure.font = (strong ? '700' : '400') + ' ' + size + 'px "DM Sans", sans-serif';
      return measure.measureText(text).width;
    }
  };
  async function line(
    page: PDFPage,
    raw: string,
    x: number,
    y: number,
    sz = 10,
    strong = false,
    color = ink,
    maxWidth = W - 2 * M,
  ) {
    const text = raw.replace(/\s+/g, ' ').trim();
    if (!text) return;
    const measured = width(text, sz, strong);
    const size = Math.min(sz, (sz * maxWidth) / Math.max(measured, 1));
    const font = strong ? bold : regular;
    let latin = true;
    try {
      font.encodeText(text);
    } catch {
      latin = false;
    }
    if (latin) {
      page.drawText(text, { x, y: H - y - size, size, font, color });
      return;
    }
    // Built-in PDF fonts have no CJK or Arabic. Keep the browser's shaped
    // glyphs on those lines, with the same fallback fonts as the ad itself.
    const w = Math.min(maxWidth, measured) + 3,
      h = sz * 1.7;
    const ctx = canvasOf(Math.ceil(3 * w), Math.ceil(3 * h));
    ctx.scale(3, 3);
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#18181c';
    ctx.font = (strong ? '700' : '400') + ' ' + size + 'px "DM Sans", sans-serif';
    ctx.direction = /^[^\p{L}]*[\u0590-\u08ff]/u.test(text) ? 'rtl' : 'ltr';
    ctx.textAlign = 'left';
    ctx.fillText(text, 0, size * 1.25, w - 2);
    const image = await doc.embedPng(ctx.canvas.toDataURL('image/png'));
    page.drawImage(image, { x, y: H - y - h + sz * 0.25, width: w, height: h });
  }
  return { line, width };
}

async function frameImage(media: SceneMedia, c: Campaign, frame: ProofFrame, opts: RenderOpts, key: string) {
  const { w, h, name } = FORMATS[frame.format];
  const scale = Math.min(1, 1310 / Math.max(w, h));
  const ctx = canvasOf(Math.round(w * scale), Math.round(h * scale));
  ctx.scale(scale, scale);
  const selected = { ...c, format: frame.format };
  await media.seek(selected, frame.at);
  opts.signal.throwIfAborted();
  const errors = paint(ctx, selected, media.layers, frame.at, { hold: true, clean: opts.output === 'photo' });
  if (errors.length) throw new Error([key, name, frame.label, errors[0]].join(' · '));
  const data = await new Promise<Blob>((resolve, reject) =>
    ctx.canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('Cannot encode proof frame.'))),
      'image/jpeg',
      0.91,
    ),
  );
  ctx.canvas.width = ctx.canvas.height = 1;
  return data.arrayBuffer();
}

export async function reviewPDF(opts: RenderOpts, sizes: Format[], rows: (Variant | undefined)[], edition: string) {
  const { campaign: c, assets, client, signal, report, output } = opts;
  if (!sizes.length || !rows.length) throw new Error('Select a creative and at least one placement.');
  signal.throwIfAborted();
  const motion = ['movie', 'gif', 'html'].includes(output) && c.kind !== 'still';
  const frames = proofFrames(c, sizes, motion, opts.time);
  const total = frames.flat().length * rows.length;
  const pdf = await PDFDocument.create();
  pdf.setTitle(c.title + ' · Creative review');
  const regular = await pdf.embedFont(StandardFonts.Helvetica),
    bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const { line, width } = textTools(pdf, regular, bold);
  let bytes = 0,
    completed = 0;
  for (const row of rows) {
    signal.throwIfAborted();
    const creative = applyVariant(c, row),
      key = row?.key || 'Original';
    const media = await SceneMedia.load(creative, assets, client.source, false, signal);
    try {
      const copy = columns(publicFields(creative, motion, opts.time), (text) => width(text));
      const pages = Math.max(frames.length, copy.length);
      for (let n = 0; n < pages; n++) {
        const list = frames[n] ?? [],
          version = row?.locale || creative.market;
        const page = pdf.addPage([W, H]);
        const selection = [key, version, edition].filter(Boolean).join('   /   ');
        const f = list.length ? FORMATS[list[0].format] : null;
        const subject = !f
          ? 'Copy continued'
          : motion
            ? f.name + '   /   ' + f.w + ' × ' + f.h + '   /   ' + c.duration + ' s'
            : output === 'photo'
              ? 'Clean photography'
              : 'Placements';
        await line(page, 'CREATIVE REVIEW', M, 22, 9, true, gray);
        await line(page, subject, 535, 22, 10, true, gray, 273);
        await line(page, c.title || 'Campaign', M, 39, 23, true, ink, 770);
        await line(page, selection, M, 75, 11, false, gray, 770);
        page.drawRectangle({ x: M, y: H - 97, width: W - 2 * M, height: 1, color: pale });
        const side = copy[n] ?? [];
        const artWidth = side.length ? 541 : W - 2 * M;
        const cols = list.length <= 1 ? 1 : f && f.h >= f.w && (list.length === 3 || list.length > 4) ? 3 : 2;
        const rowCount = Math.max(1, Math.ceil(list.length / cols));
        const cellW = (artWidth - 12 * (cols - 1)) / cols;
        const gridHeight = cols === 3 && rowCount === 1 ? Math.min(424, cellW * 1.78 + 23) : 424;
        const cellH = (gridHeight - 10 * (rowCount - 1)) / rowCount;
        for (const [i, frame] of list.entries()) {
          signal.throwIfAborted();
          report(completed / total, 'Preparing review · ' + (completed + 1) + ' of ' + total);
          const binary = await frameImage(media, creative, frame, opts, key);
          bytes += binary.byteLength;
          if (bytes > 160 * 1024 * 1024)
            throw new Error('The review PDF is too large for one download. Choose fewer placements or variants.');
          const picture = await pdf.embedJpg(binary);
          const x = M + (i % cols) * (cellW + 12),
            y = 114 + (424 - gridHeight) / 3 + Math.floor(i / cols) * (cellH + 10);
          const pictureH = cellH - 22;
          const dims = picture.scaleToFit(cellW - 12, pictureH - 12);
          page.drawRectangle({ x, y: H - y - pictureH, width: cellW, height: pictureH, color: pale });
          page.drawImage(picture, {
            x: x + (cellW - dims.width) / 2,
            y: H - y - (pictureH + dims.height) / 2,
            ...dims,
          });
          await line(page, frame.label, x, y + pictureH + 4, 9, true, gray, cellW);
          completed++;
        }
        for (const row of side)
          await line(
            page,
            row.text,
            list.length ? 596 : M,
            112 + row.top,
            row.header ? 8.5 : 10,
            row.header,
            row.header ? gray : ink,
            213,
          );
        if (!list.length) await line(page, 'Additional copy for ' + key, 308, 110, 16, true, gray, 490);
      }
    } finally {
      media.dispose();
    }
  }
  const pages = pdf.getPages();
  for (const [i, page] of pages.entries()) {
    signal.throwIfAborted();
    page.drawRectangle({ x: M, y: 45, width: W - 2 * M, height: 1, color: pale });
    await line(
      page,
      motion
        ? 'Review frames only. Check timing and any audio in the final export.'
        : 'Review copy. Verify assets, claims and placement before release.',
      M,
      560,
      9,
      false,
      gray,
    );
    await line(page, i + 1 + ' / ' + pages.length, 754, 560, 10, true);
  }
  report(0.99, 'Packaging review PDF');
  const data = await pdf.save();
  signal.throwIfAborted();
  return {
    name: fileName(c.title) + '-review.pdf',
    file: new Blob([data.slice().buffer], { type: 'application/pdf' }),
  };
}
