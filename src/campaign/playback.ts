import type { Campaign } from './model';

type Track = NonNullable<Campaign['voice']>;
type Player = Pick<HTMLAudioElement, 'duration' | 'currentTime' | 'ended' | 'paused' | 'seeking' | 'error'>;

export interface SoundClock {
  player: Player;
  rate: number;
  // Source seconds already played in earlier loops, less the in-point.
  offset: number;
}

export function soundClock(track: Track | null, player: Player | undefined, time: number): SoundClock | null {
  if (!track || !player || player.error || !(player.duration > 0) || !Number.isFinite(player.duration)) return null;
  const rate = track.rate ?? 1;
  const seconds = time * rate + track.start;
  if (!track.loop && seconds >= player.duration) return null;
  const laps = track.loop ? Math.floor(seconds / player.duration) : 0;
  return { player, rate, offset: laps * player.duration - track.start };
}

/** A slow paint can leave the requested picture several frames behind the
 * recording. Only a change of source, trim, rate or loop should seek the lead
 * track during playback. A deliberate scrub pauses first. */
export function sameSound(a: SoundClock | null, b: SoundClock | null) {
  return !!a && !!b && a.player === b.player && a.rate === b.rate && a.offset === b.offset;
}

export function advancePlayback(previous: number, delta: number, clock: SoundClock | null) {
  const fallback = previous + Math.max(0, delta);
  if (!clock || clock.player.error) return fallback;
  const { player, offset, rate } = clock;
  if (player.ended) return Math.max(fallback, (player.duration + offset) / rate);
  if (player.paused) return fallback;
  if (player.seeking) return previous;
  return Math.max(previous, (player.currentTime + offset) / rate);
}
