import { FORMATS, timeline, type Campaign, type Format } from './model';

// Use decimal bytes for the display targets. Meeting a target says nothing
// about campaign eligibility, placement support or the network review.
export const isDisplay = (size: Format) => FORMATS[size].use === 'Display';
export const rasterTarget = 150_000;
export const htmlTarget = 600_000;
export function sizeTarget(format: Format, output: string) {
  if (!isDisplay(format)) return 0;
  if (output === 'html') return htmlTarget;
  return ['jpg', 'png', 'photo', 'gif'].includes(output) ? rasterTarget : 0;
}

// Delays in GIF files are centiseconds. Round the accumulated end time to
// avoid drift, leaving at least 250ms per remaining frame. Even twelve shots
// fit a three-second unit. Always include the final scene and its action.
export function compactFrames(c:Campaign, singleSamples = 4) {
  const shots = timeline(c);
  const one = shots.length === 1;
  const spans = one ? Array.from({length:singleSamples},(_,i)=>({
    start:i*c.duration/singleSamples,length:c.duration/singleSamples,end:(i+1)*c.duration/singleSamples,
  })) : shots;
  let previous = 0;
  return spans.map((span, i) => {
    const end = Math.min(c.duration*100 - (spans.length-1-i)*25, Math.max(previous + 25, Math.round(span.end*100)));
    const delay = (end-previous)*10;
    previous = end;
    return {time:span.start + span.length/2, delay, hold:!one || i === spans.length - 1};
  });
}
