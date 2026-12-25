/**
 * The one builder of the voiceover job's fingerprint, used at submit, at the run-time WR-02 check and by the render
 * that waits for the take. A value built by hand at any of the three would stop matching the other two.
 */
import { jobFingerprint } from '../provenance/revisions';

/**
 * A Gemini take has no timestamps of its own, so the captions route decides whether it is also transcribed. Every
 * other voice, and a job queued before the route was frozen, keeps the earlier inputs byte for byte.
 */
export function ttsFingerprintInputs(voiceoverFingerprint: string, provider: string, captionsRoute?: string): Record<string, string> {
  return provider === 'gemini' && captionsRoute
    ? { fingerprint: voiceoverFingerprint, timings: captionsRoute }
    : { fingerprint: voiceoverFingerprint };
}

export function ttsJobFingerprint(topicCode: string, voiceoverFingerprint: string, provider: string, captionsRoute?: string): string {
  return jobFingerprint('tts', topicCode, ttsFingerprintInputs(voiceoverFingerprint, provider, captionsRoute));
}
