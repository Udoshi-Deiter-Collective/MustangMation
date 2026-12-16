import { MUSIC_BPM, PLUCK_NOTES } from './audioScore';

/**
 * Claim-Free Original 112 BPM Lo-Fi Synth Pluck Music Bed & Voiceover Mixer
 * Uses Web Audio API synthesis so every exported video master carries ZERO third-party Content ID claims.
 */

export class ClaimFreeAudioEngine {
  private ctx: AudioContext | null = null;
  private isPlaying = false;
  private stepTimer: number | null = null;
  private voiceSource: AudioBufferSourceNode | null = null;
  private mediaDest: MediaStreamAudioDestinationNode | null = null;
  private bedGain: GainNode | null = null;

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  public getExportStream(): MediaStream | null {
    const ctx = this.ensureContext();
    if (!this.mediaDest) {
      this.mediaDest = ctx.createMediaStreamDestination();
    }
    return this.mediaDest.stream;
  }

  public async startPlayback(options: {
    bpm: number;
    duckingDb: number;
    ttsBase64?: string;
    voiceoverUrl?: string;
    startOffsetSec?: number;
    enableBed?: boolean;
  }) {
    this.stop();
    const ctx = this.ensureContext();
    this.isPlaying = true;

    const masterGain = ctx.createGain();
    masterGain.gain.value = 0.9;
    masterGain.connect(ctx.destination);
    if (this.mediaDest) {
      masterGain.connect(this.mediaDest);
    }

    // Ducked bed gain (-18 dB ≈ 0.125 amplitude under voiceover)
    const bedGain = ctx.createGain();
    const duckLinear = Math.pow(10, (options.duckingDb || -18) / 20);
    bedGain.gain.value = options.enableBed === false ? 0 : Math.min(0.28, duckLinear * 1.4);
    bedGain.connect(masterGain);
    this.bedGain = bedGain;

    // Play Gemini TTS WAV voiceover if available
    if (options.ttsBase64 || options.voiceoverUrl) {
      try {
        let audio: ArrayBuffer;
        if (options.ttsBase64) {
          audio = Uint8Array.from(atob(options.ttsBase64), (byte) => byte.charCodeAt(0)).buffer;
        } else {
          const response = await fetch(options.voiceoverUrl!);
          if (!response.ok) throw new Error('Saved voiceover is unavailable.');
          audio = await response.arrayBuffer();
        }
        const decoded = await ctx.decodeAudioData(audio);
        if (!this.isPlaying) return;

        const src = ctx.createBufferSource();
        src.buffer = decoded;
        src.connect(masterGain);
        const offset = Math.max(0, Math.min(decoded.duration - 0.1, options.startOffsetSec ?? 0));
        src.start(0, offset);
        this.voiceSource = src;
      } catch {
        // Ignore audio decode issues if user stopped early
      }
    }

    // Schedule clean minimalist lo-fi pentatonic pluck at configured BPM
    if (options.enableBed !== false) {
      const stepMs = Math.round((60 / Math.max(70, Math.min(150, options.bpm || MUSIC_BPM))) * 500);
      let step = 0;

      const triggerNote = () => {
        if (!this.isPlaying || !this.ctx || !this.bedGain) return;
        const now = this.ctx.currentTime;
        const osc = this.ctx.createOscillator();
        const env = this.ctx.createGain();

        osc.type = 'triangle';
        osc.frequency.setValueAtTime(PLUCK_NOTES[step % PLUCK_NOTES.length], now);

        env.gain.setValueAtTime(0.001, now);
        env.gain.exponentialRampToValueAtTime(0.45, now + 0.015);
        env.gain.exponentialRampToValueAtTime(0.001, now + 0.28);

        osc.connect(env);
        env.connect(this.bedGain);

        osc.start(now);
        osc.stop(now + 0.3);
        step++;
      };

      triggerNote();
      this.stepTimer = window.setInterval(triggerNote, stepMs);
    }
  }

  public stop() {
    this.isPlaying = false;
    if (this.stepTimer !== null) {
      window.clearInterval(this.stepTimer);
      this.stepTimer = null;
    }
    if (this.voiceSource) {
      try {
        this.voiceSource.stop();
      } catch {
        // Already stopped
      }
      this.voiceSource.disconnect();
      this.voiceSource = null;
    }
  }
}
