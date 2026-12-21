/**
 * harness/audio-measure.mjs — the numbers of a sound (the audio gate's first half; no model, no library).
 * Loudness by ITU-R BS.1770-5 (https://www.itu.int/rec/R-REC-BS.1770): K-weighting (a high shelf, then the RLB
 * high-pass), mean square per channel, channel weights (surrounds 1.41, LFE left out), 400 ms blocks with 75% overlap,
 * the absolute gate at -70 LUFS and the relative gate 10 LU under the absolute-gated level. The filter is derived for the
 * file's own sample rate from its analog prototype, as pyloudnorm and the bs1770 crate document it
 * (https://docs.rs/bs1770/1.0.0/src/bs1770/lib.rs.html); at 48 kHz it gives the recommendation's Table 1 and 2.
 * True peak: 4x oversampled (Annex 2), here by a Hann-windowed sinc of 32 taps per phase.
 */

const ABS_GATE = -70;
const REL_GATE = -10;
const db = (x) => (x > 0 ? 20 * Math.log10(x) : null);
const r2 = (x) => (x === null || x === undefined ? null : Math.round(x * 100) / 100);

/** The two K-weighting biquads for a sample rate: [{ b0, b1, b2, a1, a2 } shelf, { … } high-pass] (a0 = 1). */
export function kWeighting(sr) {
  // Stage 1, the high shelf: 1681.97 Hz, +4.0 dB, Q 0.7072.
  let k = Math.tan((Math.PI * 1681.9744509555319) / sr);
  const q1 = 0.7071752369554193;
  const vh = 10 ** (3.99984385397 / 20);
  const vb = vh ** 0.499666774155;
  let a0 = 1 + k / q1 + k * k;
  const shelf = { b0: (vh + (vb * k) / q1 + k * k) / a0, b1: (2 * (k * k - vh)) / a0, b2: (vh - (vb * k) / q1 + k * k) / a0,
    a1: (2 * (k * k - 1)) / a0, a2: (1 - k / q1 + k * k) / a0 };
  // Stage 2, the RLB high-pass: 38.14 Hz, Q 0.5003.
  k = Math.tan((Math.PI * 38.13547087613982) / sr);
  const q2 = 0.5003270373253953;
  a0 = 1 + k / q2 + k * k;
  return [shelf, { b0: 1, b1: -2, b2: 1, a1: (2 * (k * k - 1)) / a0, a2: (1 - k / q2 + k * k) / a0 }];
}

/** Run a signal through biquads in series (direct form I), into a new Float64Array. */
function filterChain(x, stages) {
  const y = Float64Array.from(x);
  for (const f of stages) {
    let x1 = 0; let x2 = 0; let y1 = 0; let y2 = 0;
    for (let i = 0; i < y.length; i++) {
      const v = y[i];
      const o = f.b0 * v + f.b1 * x1 + f.b2 * x2 - f.a1 * y1 - f.a2 * y2;
      x2 = x1; x1 = v; y2 = y1; y1 = o; y[i] = o;
    }
  }
  return y;
}

const weightsOf = (n) => {
  if (n >= 8) return [1, 1, 1, 0, 1.41, 1.41, 1.41, 1.41, ...Array(n - 8).fill(1)];
  if (n === 6) return [1, 1, 1, 0, 1.41, 1.41];
  if (n === 5) return [1, 1, 1, 1.41, 1.41];
  return Array(n).fill(1);
};
const blockLoudness = (z) => -0.691 + 10 * Math.log10(z);

/**
 * Integrated loudness in LUFS, or null when no block passes the absolute gate (silence: "no loudness"). A file shorter
 * than one 400 ms block is measured as one block of its own length (the recommendation has no rule for it).
 */
export function integratedLoudness(sound) {
  const { sampleRate: sr, data } = sound;
  const n = data[0]?.length || 0;
  if (!n) return null;
  const w = weightsOf(data.length);
  const step = Math.round(sr / 10);
  const steps = Math.floor(n / step);
  // Per 100 ms step: the weighted sum of each channel's sum of squares.
  const sums = new Float64Array(Math.max(1, steps));
  for (let c = 0; c < data.length; c++) {
    if (!w[c]) continue;
    const y = filterChain(data[c], kWeighting(sr));
    if (steps < 4) { let s = 0; for (let i = 0; i < n; i++) s += y[i] * y[i]; sums[0] += (w[c] * s) / n; continue; }
    for (let s = 0; s < steps; s++) {
      let acc = 0;
      for (let i = s * step; i < (s + 1) * step; i++) acc += y[i] * y[i];
      sums[s] += (w[c] * acc) / step;
    }
  }
  const blocks = [];
  if (steps < 4) blocks.push(sums[0]);
  else for (let j = 0; j + 4 <= steps; j++) blocks.push((sums[j] + sums[j + 1] + sums[j + 2] + sums[j + 3]) / 4);
  const pass1 = blocks.filter((z) => z > 0 && blockLoudness(z) > ABS_GATE);
  if (!pass1.length) return null;
  const rel = blockLoudness(pass1.reduce((a, b) => a + b, 0) / pass1.length) + REL_GATE;
  const pass2 = pass1.filter((z) => blockLoudness(z) > rel);
  return blockLoudness(pass2.reduce((a, b) => a + b, 0) / pass2.length);
}

const TAPS = 16;
const PHASES = (() => {
  const out = [];
  for (let p = 1; p < 4; p++) {
    const h = [];
    for (let k = -TAPS + 1; k <= TAPS; k++) {
      const t = k - p / 4;
      const win = 0.5 + 0.5 * Math.cos((Math.PI * t) / (TAPS + 1));
      h.push((t === 0 ? 1 : Math.sin(Math.PI * t) / (Math.PI * t)) * win);
    }
    const sum = h.reduce((a, b) => a + b, 0);
    out.push(h.map((v) => v / sum));
  }
  return out;
})();

/**
 * The highest absolute value of the signal oversampled 4x (the sample itself is phase 0). Between two samples both
 * under half the peak so far nothing is interpolated: an over of more than 6 dB above both neighbours needs a signal
 * no recording has, and it keeps a long file to about a second.
 */
export function truePeakOf(x) {
  let peak = 0;
  for (let i = 0; i < x.length; i++) {
    const a = Math.abs(x[i]);
    if (a > peak) peak = a;
    // Between x[i] and x[i+1]: evaluate all 4x polyphase sinc taps x[i-15] .. x[i+16] without lossy skip.
    for (const h of PHASES) {
      let acc = 0;
      for (let k = 0; k < h.length; k++) { const j = i - TAPS + 1 + k; if (j >= 0 && j < x.length) acc += h[k] * x[j]; }
      if (Math.abs(acc) > peak) peak = Math.abs(acc);
    }
  }
  return peak;
}

/** Runs of 3+ samples in a row at full scale: { runs, at: [seconds of the first 20] }. */
function clipsOf(data, full, sr) {
  let runs = 0; const at = [];
  for (const x of data) {
    let len = 0;
    for (let i = 0; i <= x.length; i++) {
      if (i < x.length && Math.abs(x[i]) >= full) { len++; continue; }
      if (len >= 3) { runs++; if (at.length < 20) at.push(r2((i - len) / sr)); }
      len = 0;
    }
  }
  return { runs, at };
}

function edgesOf(data, thr) {
  const n = data[0].length;
  const loud = (i) => data.some((x) => Math.abs(x[i]) > thr);
  let a = 0; while (a < n && !loud(a)) a++;
  let b = n - 1; while (b >= a && !loud(b)) b--;
  return { lead: a, trail: n - 1 - b, silent: a === n };
}

function correlationOf(l, r) {
  const n = l.length; let ml = 0; let mr = 0;
  for (let i = 0; i < n; i++) { ml += l[i]; mr += r[i]; }
  ml /= n; mr /= n;
  let sl = 0; let sr = 0; let sx = 0;
  for (let i = 0; i < n; i++) { const a = l[i] - ml; const b = r[i] - mr; sl += a * a; sr += b * b; sx += a * b; }
  return sl > 0 && sr > 0 ? sx / Math.sqrt(sl * sr) : null;
}

const rms = (x, from, to) => { let s = 0; for (let i = from; i < to; i++) s += x[i] * x[i]; return Math.sqrt(s / Math.max(1, to - from)); };

/** The loop seam: the step from the last sample to the first against the usual step, and the level of both ends. */
function seamOf(sound) {
  const n = sound.data[0].length; const end = Math.max(1, Math.min(Math.round(sound.sampleRate * 0.05), Math.floor(n / 2)));
  let worst = { step: 0, usual: 0, ratio: 0 };
  for (const x of sound.data) {
    let sum = 0; for (let i = 1; i < n; i++) sum += Math.abs(x[i] - x[i - 1]);
    const usual = sum / Math.max(1, n - 1); const step = Math.abs(x[0] - x[n - 1]);
    const ratio = usual > 0 ? step / usual : step > 0 ? 1e6 : 0;
    if (ratio >= worst.ratio) worst = { step, usual, ratio };
  }
  const lv = (from, to) => db(Math.max(...sound.data.map((x) => rms(x, from, to))));
  const head = lv(0, end); const tail = lv(n - end, n);
  const levelDiffDb = head === null || tail === null ? (head === tail ? 0 : null) : Math.abs(head - tail);
  const r5 = (x) => Math.round(x * 1e5) / 1e5;
  return { step: r5(worst.step), usual: r5(worst.usual), ratio: r2(Math.min(worst.ratio, 1e6)), levelDiffDb: r2(levelDiffDb) };
}

/** Every number the gate judges. loop: add the seam. silenceDb: the silence threshold (default -60 dBFS). */
export function measureSound(sound, { loop = false, silenceDb = -60 } = {}) {
  const { sampleRate: sr, data } = sound;
  const n = data[0]?.length || 0;
  const out = { seconds: Math.round((n / sr) * 1e4) / 1e4, sampleRate: sr, channels: data.length, bits: sound.bits || null };
  const none = { lufs: null, silent: true, samplePeakDb: null, truePeakDb: null, clipRuns: 0, clipAt: [], dc: 0, leadMs: 0, trailMs: 0 };
  if (!n) return { ...out, ...none, correlation: null };
  let peak = 0; let worstDc = 0;
  for (const x of data) {
    let s = 0;
    for (let i = 0; i < n; i++) { s += x[i]; if (Math.abs(x[i]) > peak) peak = Math.abs(x[i]); }
    if (Math.abs(s / n) > Math.abs(worstDc)) worstDc = s / n;
  }
  const clips = clipsOf(data, sound.fullScale ?? 1, sr);
  const edges = edgesOf(data, 10 ** (silenceDb / 20));
  const tp = Math.max(...data.map((x) => truePeakOf(x)));
  Object.assign(out, {
    lufs: r2(integratedLoudness(sound)), samplePeakDb: r2(db(peak)), truePeakDb: r2(db(tp)), clipRuns: clips.runs, clipAt: clips.at,
    dc: Math.round(worstDc * 1e5) / 1e5, leadMs: edges.silent ? r2((n / sr) * 1000) : r2((edges.lead / sr) * 1000),
    trailMs: edges.silent ? r2((n / sr) * 1000) : r2((edges.trail / sr) * 1000), silent: edges.silent,
    correlation: data.length >= 2 ? r2(correlationOf(data[0], data[1])) : null,
  });
  if (loop) out.seam = seamOf(sound);
  return out;
}
