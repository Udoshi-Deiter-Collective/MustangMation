/** The Verio V, drawn to fill any frame. Used wherever the mark takes the shape of an ad. */
export function frameMarkPath(width: number, height: number): string {
  if (!(width > 0 && height > 0 && Number.isFinite(width) && Number.isFinite(height))) {
    throw new RangeError('A frame needs a positive width and height.');
  }
  const n = (value: number): number => Math.round(value * 100) / 100;
  return `M0 0H${n(width * 0.33)}L${n(width * 0.5)} ${n(height * 0.6)}L${n(width * 0.67)} 0H${n(width)}`
    + `L${n(width * 0.66)} ${n(height)}H${n(width * 0.34)}Z`;
}
