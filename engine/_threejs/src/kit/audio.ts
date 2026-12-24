/**
 * Sound. A browser plays nothing before the player touches the page, so the first touch or key opens it. Three volumes (all, music,
 * effects), a few made sounds so a new game is never silent, files by address, and sounds that get quieter with distance.
 */
export interface Tone {
  /** Hertz at the start and, when it glides, at the end. */
  from: number;
  to?: number;
  seconds?: number;
  shape?: OscillatorType | 'noise';
  loud?: number;
}

export function createAudio() {
  let ctx: AudioContext | null = null;
  let main: GainNode | null = null;
  let music: GainNode | null = null;
  let effects: GainNode | null = null;
  let level = { volume: 0.8, music: 0.7, effects: 1 };
  const files = new Map<string, Promise<AudioBuffer | null>>();

  const open = () => {
    if (!ctx) {
      const Make = globalThis.AudioContext;
      if (!Make) return;
      ctx = new Make();
      main = ctx.createGain();
      // Many sounds at once never clip.
      const limit = new DynamicsCompressorNode(ctx, { threshold: -10, ratio: 12, attack: 0.003, release: 0.2 });
      main.connect(limit).connect(ctx.destination);
      music = ctx.createGain();
      effects = ctx.createGain();
      music.connect(main);
      effects.connect(main);
      apply();
    }
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
  };
  const apply = () => {
    if (!ctx || !main || !music || !effects) return;
    main.gain.setTargetAtTime(level.volume, ctx.currentTime, 0.05);
    music.gain.setTargetAtTime(level.music, ctx.currentTime, 0.05);
    effects.gain.setTargetAtTime(level.effects, ctx.currentTime, 0.05);
  };
  for (const what of ['pointerdown', 'keydown']) addEventListener(what, open, { passive: true });
  document.addEventListener('visibilitychange', () => {
    if (ctx) void (document.hidden ? ctx.suspend() : ctx.resume()).catch(() => {});
  });

  const load = (url: string) => {
    let f = files.get(url);
    if (!f) {
      f = fetch(url)
        .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status)))))
        .then((b) => (ctx as AudioContext).decodeAudioData(b))
        .catch((e: unknown) => {
          console.warn(`sound ${url} did not load: ${String(e)}`);
          return null;
        });
      files.set(url, f);
    }
    return f;
  };
  const noise = (c: AudioContext, seconds: number) => {
    const b = c.createBuffer(1, Math.max(1, Math.floor(c.sampleRate * seconds)), c.sampleRate);
    const d = b.getChannelData(0);
    for (let i = 0; i < d.length; i += 1) d[i] = Math.random() * 2 - 1;
    return new AudioBufferSourceNode(c, { buffer: b });
  };

  return {
    levels(v: { volume: number; music: number; effects: number }) {
      level = { volume: v.volume, music: v.music, effects: v.effects };
      apply();
    },
    /** A made sound: a tone that glides, or noise. `loud` 0 to 1; `metres` away from the listener. */
    tone({ from, to = from, seconds = 0.15, shape = 'sine', loud = 0.3 }: Tone, metres = 0): void {
      if (!ctx || !effects || ctx.state !== 'running') return;
      const now = ctx.currentTime;
      const gain = new GainNode(ctx, { gain: 0 });
      gain.gain.linearRampToValueAtTime(loud / (1 + metres / 6), now + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + seconds);
      let source: AudioScheduledSourceNode;
      if (shape === 'noise') {
        source = noise(ctx, seconds);
        const band = new BiquadFilterNode(ctx, { type: 'bandpass', frequency: from, Q: 0.8 });
        band.frequency.exponentialRampToValueAtTime(Math.max(20, to), now + seconds);
        source.connect(band).connect(gain);
      } else {
        const o = new OscillatorNode(ctx, { type: shape, frequency: from });
        o.frequency.exponentialRampToValueAtTime(Math.max(20, to), now + seconds);
        source = o;
        source.connect(gain);
      }
      gain.connect(effects);
      source.start(now);
      source.stop(now + seconds + 0.02);
    },
    /** A sound file. Music goes round until the answer's stop() is called. */
    async play(url: string, { bus = 'effects' as 'effects' | 'music', loud = 1 } = {}): Promise<{ stop(): void } | null> {
      if (!ctx) return null;
      const buffer = await load(url);
      const out = bus === 'music' ? music : effects;
      if (!buffer || !out || !ctx) return null;
      const source = new AudioBufferSourceNode(ctx, { buffer, loop: bus === 'music' });
      const gain = new GainNode(ctx, { gain: loud });
      source.connect(gain).connect(out);
      source.start();
      return { stop: () => source.stop() };
    },
  };
}
export type AudioPart = ReturnType<typeof createAudio>;
