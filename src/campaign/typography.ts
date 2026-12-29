// Resolve bidirectional paragraphs from their first letter. Prices, punctuation,
// digits and emoji may precede the first word of a headline.
const rightToLeft = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/u;
export function textDirection(text: string): 'ltr' | 'rtl' {
  const first = text.match(/\p{Letter}/u)?.[0];
  return first && rightToLeft.test(first) ? 'rtl' : 'ltr';
}
const unspaced =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Khmer}\p{Script=Lao}\p{Script=Myanmar}]/u;
export const allowsInternalBreaks = (text: string) => unspaced.test(text);
const cluster = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const closing = /^[、。・，：；？！』」）】》〉.,:;?!]/u;

// Preserve whole graphemes and keep closing punctuation with the preceding
// character. The same routine is used to wrap artwork and offline proofs.
export function breakRun(word: string, width: number, measure: (text: string) => number) {
  const lines: string[] = [];
  let line = '';
  let last = '';
  for (const { segment } of cluster.segment(word)) {
    if (line && measure(line + segment) > width) {
      if (closing.test(segment) && line !== last && measure(last + segment) <= width) {
        lines.push(line.slice(0, -last.length));
        line = last;
      } else {
        lines.push(line);
        line = '';
      }
    }
    line += segment;
    last = segment;
  }
  if (line) lines.push(line);
  return lines;
}

export type CaptionCue = { text: string; start: number; end: number };
export function splitCaptions(narration: string, duration: number): CaptionCue[] {
  const cues: { text: string; weight: number }[] = [];
  let text = '',
    weight = 0,
    width = 0;
  const flush = () => {
    if (text) cues.push({ text, weight });
    text = '';
    weight = 0;
    width = 0;
  };
  for (const word of narration.trim().split(/\s+/).filter(Boolean)) {
    const dense = allowsInternalBreaks(word);
    const count = (s: string) => Array.from(cluster.segment(s)).length;
    const parts = word.length > (dense ? 18 : 42) ? breakRun(word, dense ? 18 : 42, count) : [word];
    for (const [index, part] of parts.entries()) {
      const size = count(part);
      const units = dense ? Math.max(1, size / 3) : 1;
      const measure = dense ? size * 2 : size;
      if (weight + units > 7 || width + measure + 1 > 42 || index) flush();
      if (text) {
        text += ' ';
        width++;
      }
      text += part;
      weight += units;
      width += measure;
    }
  }
  flush();
  const total = cues.reduce((sum, cue) => sum + cue.weight, 0);
  let position = 0;
  return cues.map((cue, index) => {
    const start = (position * duration) / total;
    position += cue.weight;
    return { text: cue.text, start, end: index === cues.length - 1 ? duration : (position * duration) / total };
  });
}
