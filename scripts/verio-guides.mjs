import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { books } from './verio-guide-content.mjs';
import { guides } from '../src/data/guides.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const appName = 'Verio Forge';
const layoutOnly = process.argv.includes('--check-layout');
const file = (name) => path.join(root, name);
const n = (value) => String(value).padStart(2, '0');
const escape = (value) =>
  String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const data = (name, type) => 'data:' + type + ';base64,' + fs.readFileSync(file(name)).toString('base64');
const logo = data('public/brand/logo.svg', 'image/svg+xml');
const negative = data('public/brand/logo-white.svg', 'image/svg+xml');
const fonts = [
  ['DM Sans', 'dm-sans', 400],
  ['DM Sans', 'dm-sans', 500],
  ['DM Sans', 'dm-sans', 700],
  ['Bricolage Grotesque', 'bricolage-grotesque', 700],
  ['JetBrains Mono', 'jetbrains-mono', 500],
]
  .map(
    ([family, filename, weight]) =>
      '@font-face{font-family:"' +
      family +
      '";font-weight:' +
      weight +
      ';src:url(' +
      data('public/fonts/' + filename + '-latin-' + weight + '-normal.woff2', 'font/woff2') +
      ') format("woff2")}',
  )
  .join('\n');

const theme = fs.readFileSync(file('src/brand/verio.css'), 'utf8').split('}')[0] + '}';
const css =
  fonts +
  theme +
  `
@page{size:letter;margin:0}
*{box-sizing:border-box}
body,h1,h2,p,figure,ol{margin:0;padding:0}
body{background:white;color:var(--v-on);font:400 16px/1.44 "DM Sans";-webkit-print-color-adjust:exact;print-color-adjust:exact}
article{width:816px;height:1056px;break-after:page;position:relative;overflow:hidden;background:white;padding:43px 52px 44px}
article:last-child{break-after:auto}
/* Keep the space at a line break in Chromium's PDF bookmarks. */
h1,h2{font:700 42px/1 "Bricolage Grotesque";letter-spacing:-.04em;white-space:pre-wrap;text-wrap:balance}
header,footer{display:flex;justify-content:space-between;align-items:center}
header{height:40px;margin-bottom:28px}
header img{height:34px;width:auto}
.tag,header div,footer,.cover-label,th{font-weight:700;letter-spacing:.085em;text-transform:uppercase;font-size:12px}
header div{color:var(--v-muted)}
footer{position:absolute;bottom:34px;left:52px;right:52px;padding-top:15px;border-top:1px solid var(--v-line);font-size:11px;color:var(--v-muted)}
footer span{font-size:12px;letter-spacing:normal;text-transform:none}
footer a{margin-left:auto;margin-right:24px;color:var(--v-link);font-size:13px;letter-spacing:normal;text-transform:none;text-underline-offset:3px}
footer b{color:var(--v-on)}
.cover{background:var(--verio-ink);color:white;padding:0}
.cover img.logo{height:48px}
.cover .photo{width:100%;height:506px;object-fit:cover;object-position:center 44%;display:block}
.cover .edge{height:11px;background:var(--v-accent)}
.cover header{position:absolute;z-index:2;left:0;right:0;top:0;height:163px;padding:47px 52px 0;align-items:start;background:linear-gradient(#0a0a0cd9,transparent)}
.cover header div{color:white;line-height:48px}
.cover .intro{padding:58px 52px 0}
.cover-label{margin-bottom:19px;color:var(--v-accent);font-size:15px}
.cover h1{font-size:83px;max-width:710px;line-height:.96}
.cover p{font-size:22px;color:#eeeeed;max-width:640px;margin-top:25px}
.cover footer{color:#e0e0e0;border-color:#ffffff36}
.cover footer b{color:var(--v-accent)}
.flow{--q:1;display:flex;align-items:stretch;flex-direction:column;gap:calc(21px * var(--q));font-size:calc(16px * var(--q))}
.tag{color:var(--v-link);margin:0 0 9px}
.tag span{display:inline-block;background:var(--v-accent);border-radius:50%;vertical-align:1px;height:7px;width:7px;margin:0 9px 0 0}
.flow h2{font-size:calc(43px * var(--q))}
.lead{font-size:1.11em;color:var(--v-body);margin-top:12px;text-wrap:pretty}
figure{background:var(--v-sidebar);border-radius:12px;display:flex;justify-content:center;align-items:center;padding:12px 0;border:1px solid var(--v-line)}
figure img,figure div{height:calc(328px * var(--q));border-radius:5px;aspect-ratio:1.6;box-shadow:0 3px 12px #0002}
ol{display:flex;flex-direction:column;gap:calc(18px * var(--q));list-style:none}
li{display:grid;grid-template-columns:2.1em 1fr;gap:.75em;line-height:1.44;color:var(--v-body);text-wrap:pretty}
li b{font-weight:700;color:var(--v-on);margin-right:.25em}
li i{font-size:.92em;font-weight:700;font-style:normal;line-height:2.05em;display:block;background:var(--v-tint);color:var(--v-link);text-align:center;border-radius:9px;align-self:start}
.note{border-left:4px solid var(--v-accent);border-radius:0 11px 11px 0;padding:.9em 1.18em;background:var(--v-bg);color:var(--v-body);text-wrap:pretty}
.note b{color:var(--v-on);display:block;margin-bottom:.15em}
table{border-collapse:collapse;width:100%;font-size:.95em;line-height:1.35}
th,td{text-align:left;vertical-align:top;padding:.62em .78em}
th{background:var(--verio-ink);color:white;font-size:.84em}
th:first-child{border-radius:8px 0 0}
th:last-child{border-radius:0 8px 0 0}
td{border-bottom:1px solid var(--v-line);color:var(--v-body)}
td:first-child{font-weight:700;width:27%;color:var(--v-on)}
td.code{font:500 .89em/1.45 'JetBrains Mono';white-space:nowrap}
tr:nth-child(odd){background:var(--v-bg)}
tr{break-inside:avoid}
th:not(:first-child){white-space:nowrap}
.many td{padding:.51em .78em}
.toc{gap:0}
.toc a{display:grid;align-items:center;gap:16px;grid-template-columns:38px 1fr auto;break-inside:avoid;border-bottom:1px solid var(--v-line);padding:15px 0;color:var(--v-on);text-decoration:none}
.toc span{font:500 13px 'JetBrains Mono';color:var(--v-link)}
.toc b{font-size:1.12em}
.toc small{color:var(--v-muted);font-weight:500}
.toc .list{margin-top:27px}
.toc .list:has(a:nth-child(13)) a{padding:9px 0}
.toc .list:has(a:nth-child(16)) a{padding:6px 0}
.toc .list:has(a:nth-child(20)) a{padding:4px 0}
.toc .note{margin-top:25px}
`;

function pageHeader(book) {
  return `<header><img src="${logo}" alt="${appName}"><div>${escape(book.label)}</div></header>`;
}
function pageFooter(index, total) {
  const back = index > 1 ? '<a href="#contents">Back to contents</a>' : '';
  return `<footer><span>${appName} &nbsp; / &nbsp; Desktop web</span>${back}<b>${n(index + 1)} &nbsp; / &nbsp; ${n(total)}</b></footer>`;
}
const note = ([title, body]) => '<aside class="note"><b>' + escape(title) + '</b>' + escape(body) + '</aside>';

function makeBook(book) {
  const total = book.chapters.length + 2;
  const cover =
    `<article class="cover"><header><img class="logo" src="${negative}" alt="${appName}"><div>Desktop web</div></header>` +
    '<img class="photo" alt="" src="' +
    data('public/campaign/' + book.cover + '.webp', 'image/webp') +
    '"><div class="edge"></div><div class="intro"><div class="cover-label">' +
    escape(book.label) +
    '</div>' +
    '<h1>' +
    escape(book.title) +
    '</h1><p>' +
    escape(book.subtitle) +
    '</p></div>' +
    pageFooter(0, total) +
    '</article>';
  const contents =
    '<article id="contents">' +
    pageHeader(book) +
    '<div class="flow toc"><div class="tag"><span></span>Contents</div><h2>Inside this guide</h2><div class="list">' +
    book.chapters
      .map(
        (ch, i) =>
          '<a href="#chapter-' +
          i +
          '"><span>' +
          n(i + 3) +
          '</span><b>' +
          escape(ch.title) +
          '</b><small>' +
          escape(ch.section) +
          '</small></a>',
      )
      .join('') +
    '</div>' +
    note([
      'Using the guide',
      'Select a chapter to jump to that page. Screens show a demonstration workspace. Available services depend on your account and installation.',
    ]) +
    '</div>' +
    pageFooter(1, total) +
    '</article>';
  const chapters = book.chapters.map((ch, i) => {
    let body =
      '<div><div class="tag"><span></span>' +
      escape(ch.section) +
      '</div><h2 id="chapter-' +
      i +
      '">' +
      escape(ch.title) +
      '</h2><p class="lead">' +
      escape(ch.lead) +
      '</p></div>';
    if (ch.image) {
      const src = 'docs/screenshots/' + ch.image + '.png';
      body +=
        '<figure>' +
        (layoutOnly
          ? '<div></div>'
          : `<img alt="${escape(ch.title)} in ${appName}" src="${data(src, 'image/png')}">`) +
        '</figure>';
    }
    if (ch.rows) {
      body +=
        '<table class="' +
        (ch.rows.length > 11 ? 'many' : '') +
        '"><thead><tr>' +
        ch.columns.map((title) => '<th>' + escape(title) + '</th>').join('') +
        '</tr></thead><tbody>' +
        ch.rows
          .map(
            (row) =>
              '<tr>' +
              row
                .map((cell, i) => '<td class="' + (ch.mono?.includes(i) ? 'code' : '') + '">' + escape(cell) + '</td>')
                .join('') +
              '</tr>',
          )
          .join('') +
        '</tbody></table>';
    }
    if (ch.steps)
      body +=
        '<ol>' +
        ch.steps
          .map(
            ([label, copy], index) =>
              '<li><i>' + n(index + 1) + '</i><p><b>' + escape(label) + '</b> ' + escape(copy) + '</p></li>',
          )
          .join('') +
        '</ol>';
    if (ch.tip) body += note(ch.tip);
    return (
      '<article>' + pageHeader(book) + '<div class="flow">' + body + '</div>' + pageFooter(i + 2, total) + '</article>'
    );
  });
  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${appName} | ${escape(book.title)}</title><style>` +
    css +
    '</style></head><body>' +
    cover +
    contents +
    chapters.join('') +
    '</body></html>'
  );
}

const browser = await chromium.launch();
const ready = [];
try {
  for (const [i, book] of books.entries()) {
    const page = await browser.newPage({ viewport: { width: 816, height: 1056 } });
    await page.emulateMedia({ media: 'print' });
    await page.setContent(makeBook(book));
    const result = await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all(Array.from(document.images, (img) => img.decode()));
      return [...document.querySelectorAll('article')].map((article, i) => {
        const flow = article.querySelector('.flow,.intro');
        const bottom = article.querySelector('footer').getBoundingClientRect().top - 13;
        let q = 100;
        while (flow.getBoundingClientRect().bottom > bottom && q > 85) {
          q--;
          flow.style.setProperty('--q', String(q / 100));
        }
        const overflow = [...flow.querySelectorAll('td,th,p,li,a,h1,h2')].some(
          (el) => el.scrollWidth > el.clientWidth + 2,
        );
        return { page: i + 1, q, room: Math.round(bottom - flow.getBoundingClientRect().bottom), overflow };
      });
    });
    const bad = result.filter((row) => row.room < 0 || row.overflow);
    console.log(book.title, result.map((row) => row.q).join(' '), bad);
    assert.equal(bad.length, 0, 'Page overflow');
    if (!layoutOnly) {
      const buffer = await page.pdf({ preferCSSPageSize: true, printBackground: true, outline: true, tagged: true });
      const info = execFileSync('pdfinfo', ['-'], { input: buffer, encoding: 'utf8' });
      assert.equal(info.match(/^Title:\s+(.+)$/m)?.[1], appName + ' | ' + book.title);
      assert.equal(Number(info.match(/Pages:\s+(\d+)/)?.[1]), book.chapters.length + 2);
      const raw = execFileSync('pdftotext', ['-', '-'], { input: buffer, encoding: 'utf8' });
      const pages = raw.trim().split('\f');
      assert.equal(pages.length, book.chapters.length + 2);
      pages.forEach((page, index) => {
        assert.ok(page.replace(/\s+/g, ' ').includes(appName + ' / Desktop web'), 'Missing footer on page ' + (index + 1));
      });
      const text = raw.replace(/\s+/g, ' ');
      for (const ch of book.chapters) assert.ok(text.includes(ch.title), 'Missing heading ' + ch.title);
      assert.doesNotMatch(text, /MustangMation Studio|@example\.test|E2E (?:Admin|Editor)/i);
      ready.push([file('docs/' + guides[i].filename), buffer]);
    }
    await page.close();
  }
} finally {
  await browser.close();
}
for (const [target, buffer] of ready) fs.writeFileSync(target, buffer);
