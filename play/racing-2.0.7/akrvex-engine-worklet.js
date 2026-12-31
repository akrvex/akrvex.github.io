/**
 * AKRVEX RACING — engine AudioWorklet bundle. GENERATED, do not edit.
 * Source: src/akrvex-engine-core.js + the processor below.
 * Load with: await ctx.audioWorklet.addModule('akrvex-engine-worklet.js')
 */
/**
 * AKRVEX RACING — ENGINE VOICE CORE
 * =================================
 * Pure DSP. No DOM, no Web Audio, no Node APIs, no imports.
 * Runs identically in an AudioWorklet, a ScriptProcessor fallback, and Node
 * (the test harness renders it offline for measurement).
 *
 * Model, in one paragraph: a firing-pulse oscillator whose pulse rate is the
 * engine's firing frequency (rpm/60 * firing pulses per revolution) drives a
 * wavetable pulse whose harmonic envelope is derived from the car's
 * specification; per-pulse amplitude/width modulation reproduces the firing
 * order of the layout; three resonant peaking stages stand in for exhaust
 * runner and body resonances; a filtered noise path stands in for intake and
 * exhaust gas noise, driven by throttle; turbo/supercharger whine and a
 * blow-off valve are layered on top; a soft saturation stage adds the harmonic
 * growl that load produces; and overrun crackle is scheduled when the throttle
 * closes at high rpm. Every continuous parameter is one-pole smoothed so
 * nothing can step and click.
 *
 * Everything is generated. There are no audio samples anywhere in this file.
 */

const TAU = Math.PI * 2;

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;

/* ------------------------------------------------------------------ */
/* deterministic randomness                                            */
/* ------------------------------------------------------------------ */

function hashString(str) {
  let h = 2166136261 >>> 0;
  const s = String(str == null ? '' : str);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function makeRng(seed) {
  let x = (seed >>> 0) || 0x9e3779b9;
  return function rng() {
    x ^= x << 13; x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5; x >>>= 0;
    return x / 4294967296;
  };
}

/* ------------------------------------------------------------------ */
/* biquad (RBJ cookbook), direct form I, per-block coefficients        */
/* ------------------------------------------------------------------ */

class Biquad {
  constructor() {
    this.b0 = 1; this.b1 = 0; this.b2 = 0; this.a1 = 0; this.a2 = 0;
    this.x1 = 0; this.x2 = 0; this.y1 = 0; this.y2 = 0;
  }
  reset() { this.x1 = this.x2 = this.y1 = this.y2 = 0; }
  process(x) {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2
            - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1; this.x1 = x;
    this.y2 = this.y1; this.y1 = y;
    return y;
  }
  setPeaking(f, q, gainDb, sr) {
    const A = Math.pow(10, gainDb / 40);
    const w = TAU * clamp(f, 20, sr * 0.47) / sr;
    const alpha = Math.sin(w) / (2 * Math.max(0.05, q));
    const cw = Math.cos(w);
    const a0 = 1 + alpha / A;
    this.b0 = (1 + alpha * A) / a0;
    this.b1 = (-2 * cw) / a0;
    this.b2 = (1 - alpha * A) / a0;
    this.a1 = (-2 * cw) / a0;
    this.a2 = (1 - alpha / A) / a0;
  }
  setBandpass(f, q, sr) {
    const w = TAU * clamp(f, 20, sr * 0.47) / sr;
    const alpha = Math.sin(w) / (2 * Math.max(0.05, q));
    const cw = Math.cos(w);
    const a0 = 1 + alpha;
    this.b0 = alpha / a0;
    this.b1 = 0;
    this.b2 = -alpha / a0;
    this.a1 = (-2 * cw) / a0;
    this.a2 = (1 - alpha) / a0;
  }
  setLowpass(f, q, sr) {
    const w = TAU * clamp(f, 20, sr * 0.47) / sr;
    const alpha = Math.sin(w) / (2 * Math.max(0.05, q));
    const cw = Math.cos(w);
    const a0 = 1 + alpha;
    this.b0 = ((1 - cw) * 0.5) / a0;
    this.b1 = (1 - cw) / a0;
    this.b2 = this.b0;
    this.a1 = (-2 * cw) / a0;
    this.a2 = (1 - alpha) / a0;
  }
}

/* ------------------------------------------------------------------ */
/* wavetable: band-limited firing pulse, mip-mapped by harmonic count  */
/* ------------------------------------------------------------------ */

const TAB_N = 1024;
const SINE_N = 4096;
const SIN = new Float32Array(SINE_N + 1);
const COS = new Float32Array(SINE_N + 1);
for (let i = 0; i <= SINE_N; i++) {
  SIN[i] = Math.sin((TAU * i) / SINE_N);
  COS[i] = Math.cos((TAU * i) / SINE_N);
}
const RATIO = SINE_N / TAB_N; // 4

const MIP_HARMONICS = [96, 64, 48, 32, 24, 16, 12, 8, 6, 4, 3, 2, 1];

function buildMip(K, p) {
  const tab = new Float32Array(TAB_N + 1);
  for (let k = 1; k <= K; k++) {
    let a = Math.exp(-(k - 1) * p.decay) * Math.pow(k, -p.tilt);
    if (p.formantG > 0) {
      const d = (k - p.formantK) / p.formantW;
      a *= 1 + p.formantG * Math.exp(-d * d);
    }
    const b = a * p.asym;
    const step = (k * RATIO) | 0;
    let idx = 0;
    for (let i = 0; i < TAB_N; i++) {
      tab[i] += a * COS[idx] + b * SIN[idx];
      idx += step;
      if (idx >= SINE_N) idx -= SINE_N;
    }
  }
  let peak = 0;
  for (let i = 0; i < TAB_N; i++) {
    const v = tab[i] < 0 ? -tab[i] : tab[i];
    if (v > peak) peak = v;
  }
  if (peak > 1e-9) {
    const g = 1 / peak;
    for (let i = 0; i < TAB_N; i++) tab[i] *= g;
  }
  tab[TAB_N] = tab[0];
  return tab;
}

// family cache: cars that share a timbre family share tables
const MIP_CACHE = new Map();
const MIP_CACHE_MAX = 64;

function getMips(familyKey, tableParams) {
  const hit = MIP_CACHE.get(familyKey);
  if (hit) return hit;
  const mips = MIP_HARMONICS.map((K) => buildMip(K, tableParams));
  if (MIP_CACHE.size >= MIP_CACHE_MAX) {
    const first = MIP_CACHE.keys().next().value;
    MIP_CACHE.delete(first);
  }
  MIP_CACHE.set(familyKey, mips);
  return mips;
}

function clearTableCache() { MIP_CACHE.clear(); }

/* ------------------------------------------------------------------ */
/* specification normalisation                                         */
/* ------------------------------------------------------------------ */

const LAYOUTS = ['I', 'V', 'W', 'FLAT', 'ROTARY'];
const ASPIRATIONS = ['NA', 'TURBO', 'TWINTURBO', 'SUPER', 'TWINCHARGED'];
const EXHAUSTS = ['STOCK', 'SPORT', 'RACE', 'STRAIGHT'];

function pickStr(raw, keys, fallback) {
  for (const k of keys) {
    const v = raw[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return fallback;
}

function pickNum(raw, keys, fallback) {
  for (const k of keys) {
    const v = raw[k];
    if (typeof v === 'number' && isFinite(v)) return v;
    if (typeof v === 'string') {
      const m = v.match(/-?\d+(\.\d+)?/);
      if (m) return parseFloat(m[0]);
    }
  }
  return fallback;
}

function parseFromText(text) {
  const out = {};
  const t = text.toLowerCase();
  const cyl = t.match(/\b(v|w|i|flat|f)[\s-]?(?:(\d{1,2}))\b/);
  if (cyl) {
    out.layout = cyl[1].toUpperCase().slice(0, 4);
    if (out.layout === 'FLAT') out.layout = 'FLAT';
    out.cylinders = parseInt(cyl[2], 10);
  }
  const cyl2 = t.match(/\b(\d{1,2})\s*(?:cyl|cylinder|-cyl)/);
  if (cyl2 && !out.cylinders) out.cylinders = parseInt(cyl2[1], 10);
  if (/rotary|wankel/.test(t)) { out.layout = 'ROTARY'; out.cylinders = 2; }
  const disp = t.match(/(\d+(?:\.\d+)?)\s*l\b/);
  if (disp) out.displacement = parseFloat(disp[1]);
  const dispCc = t.match(/(\d{3,4})\s*cc\b/);
  if (dispCc && !out.displacement) out.displacement = parseFloat(dispCc[1]) / 1000;
  if (/twin[\s-]?turbo|biturbo|bi-turbo|2xturbo/.test(t)) out.aspiration = 'TWINTURBO';
  else if (/turbo|boost/.test(t)) out.aspiration = 'TURBO';
  if (/supercharg/.test(t)) out.aspiration = out.aspiration && out.aspiration !== 'NA' ? 'TWINCHARGED' : 'SUPER';
  if (/straight[\s-]?pipe|straight[\s-]?through|open exhaust|no muffler/.test(t)) out.exhaust = 'STRAIGHT';
  else if (/race exhaust|track exhaust|corsa|akrap/.test(t)) out.exhaust = 'RACE';
  else if (/sport exhaust|performance exhaust/.test(t)) out.exhaust = 'SPORT';
  return out;
}

function aspirationIndex(v) {
  if (typeof v === 'number') return clamp(Math.round(v), 0, 4);
  const s = String(v || '').toUpperCase().replace(/[\s-]/g, '');
  if (!s) return 0;
  if (/TWIN/.test(s) && /TURBO/.test(s)) return 2;
  if (/TURBO/.test(s)) return 1;
  if (/SUPER/.test(s) && /TURBO/.test(s)) return 4;
  if (/SUPER/.test(s) || /CHARG/.test(s)) return 3;
  return 0;
}

function exhaustIndex(v) {
  if (typeof v === 'number') return clamp(Math.round(v), 0, 3);
  const s = String(v || '').toUpperCase().replace(/[\s-]/g, '');
  if (!s) return 1;
  if (/STRAIGHT|OPEN|RACE/.test(s) && /STRAIGHT|OPEN/.test(s)) return 3;
  if (/RACE|TRACK|CORS/.test(s)) return 2;
  if (/SPORT|PERFORM/.test(s)) return 1;
  return 0;
}

function layoutIndex(v, cylinders) {
  const s = String(v || '').toUpperCase();
  if (/ROT|WANK/.test(s)) return 4;
  if (/FLAT|BOX/.test(s)) return 3;
  if (/^W/.test(s)) return 2;
  if (/^V/.test(s)) return 1;
  if (/^I|STRAIGHT|INLINE|^L/.test(s)) return 0;
  // inferred from count when the spec says nothing
  if (cylinders >= 8 && cylinders % 2 === 0) return 1;
  return 0;
}

/**
 * Turn whatever the game holds for a car into the audio model's spec.
 * Tolerant by design: unknown fields fall back to values derived from the
 * car's identity hash, so every car still gets its own voice.
 */
function resolveSpec(rawInput) {
  const raw = rawInput || {};
  const name = pickStr(raw, ['name', 'displayName', 'model', 'title', 'carName'], '');
  const id = raw.id != null ? String(raw.id) : '';
  const text = [name, pickStr(raw, ['engine', 'engineName', 'spec', 'description', 'class', 'type'], '')]
    .filter(Boolean).join(' ');
  const parsed = parseFromText(text);

  const idSeed = hashString(id || name || JSON.stringify(raw) || 'car');
  const rng = makeRng(idSeed);

  let cylinders = pickNum(raw, ['cylinders', 'cyl', 'numCylinders', 'engineCylinders'], NaN);
  if (!isFinite(cylinders)) cylinders = parsed.cylinders != null ? parsed.cylinders : NaN;
  let layoutIdx = layoutIndex(pickStr(raw, ['layout', 'engineLayout', 'cylLayout'], parsed.layout), 0);
  if (!isFinite(cylinders)) {
    // nothing known: derive a plausible engine from the car's own hash
    const choices = [4, 4, 6, 6, 8, 8, 10, 12, 3];
    cylinders = choices[Math.floor(rng() * choices.length)];
    layoutIdx = cylinders >= 8 ? 1 : 0;
  }
  cylinders = clamp(Math.round(cylinders), 1, 16);
  layoutIdx = layoutIndex(pickStr(raw, ['layout', 'engineLayout', 'cylLayout'], parsed.layout), cylinders);

  let displacement = pickNum(raw, ['displacement', 'displacementL', 'engineSize', 'engineLitres', 'litres', 'cc'], NaN);
  if (!isFinite(displacement)) displacement = parsed.displacement != null ? parsed.displacement : NaN;
  if (!isFinite(displacement)) displacement = cylinders * 0.55 + (rng() - 0.5) * 0.3;
  if (displacement > 30) displacement = displacement / 1000; // was cc

  const aspiration = aspirationIndex(
    raw.aspiration != null ? raw.aspiration
      : raw.forcedInduction != null ? raw.forcedInduction
      : raw.turbo === true ? 'TURBO'
      : raw.supercharged === true ? 'SUPER'
      : parsed.aspiration
  );
  const exhaust = exhaustIndex(
    raw.exhaust != null ? raw.exhaust
      : raw.exhaustType != null ? raw.exhaustType
      : raw.exhaustCharacter != null ? raw.exhaustCharacter
      : parsed.exhaust
  );

  const revLimit = clamp(
    pickNum(raw, ['revLimit', 'maxRpm', 'redline', 'rpmLimit', 'maxRPM'], NaN) || (5200 + 260 * cylinders + (aspiration ? 400 : 0)),
    4000, 11000
  );
  const idleRpm = clamp(pickNum(raw, ['idleRpm', 'idle'], NaN) || (650 + 30 * cylinders), 500, 1500);

  // ---- derived timbre -------------------------------------------------
  const dispN = clamp(displacement / 6.5, 0.12, 1.5);
  const cylN = clamp((cylinders - 3) / 9, 0, 1);
  const aspN = aspiration === 0 ? 0 : aspiration === 3 ? 0.7 : 1;
  const exhN = exhaust / 3;

  const harsh = clamp(
    0.34 * exhN + 0.26 * cylN + 0.16 * aspN + 0.10 * (1 - dispN) + 0.14 * rng(),
    0, 1
  );
  const bright = clamp(0.36 * harsh + 0.30 * cylN + 0.24 * (1 - dispN) + 0.10 * rng(), 0, 1);

  // pulse wavetable
  const table = {
    decay: lerp(0.34, 0.105, bright) * (0.92 + 0.16 * rng()),
    tilt: lerp(0.52, 0.12, bright),
    asym: lerp(0.10, 0.52, harsh),
    formantK: lerp(2.2, 5.0, bright),
    formantG: lerp(0.35, 1.25, harsh),
    formantW: lerp(2.4, 1.5, bright),
  };

  // body / runner / rasp resonances (Hz), per-car jitter
  const j1 = 0.84 + rng() * 0.32;
  const j2 = 0.84 + rng() * 0.36;
  const j3 = 0.80 + rng() * 0.45;
  const r1 = clamp(lerp(168, 58, dispN) * (0.92 + 0.18 * cylN) * j1, 42, 230);
  const r2 = clamp(r1 * lerp(2.9, 4.4, bright) * j2, 150, 1300);
  const r3 = clamp(r1 * lerp(8.0, 14.0, bright) * j3, 700, 6200);
  const g1 = lerp(3.0, 5.5, 1 - dispN);
  const g2 = lerp(1.5, 6.0, bright);
  const g3 = lerp(0.5, 7.5, harsh);

  // firing order weights: uneven-fire layouts get a lumpy per-pulse pattern
  const pattern = new Float32Array(cylinders);
  const uneven = (layoutIdx === 1 && cylinders >= 8) || layoutIdx === 2 || layoutIdx === 4;
  const patRng = makeRng(idSeed ^ 0x5bd1e995);
  for (let i = 0; i < cylinders; i++) {
    let w = 1;
    if (uneven) {
      w = 0.80 + 0.20 * patRng();
      if (i % 2 === 0) w *= 1.0 + 0.06 * (patRng() - 0.5);
    } else {
      w = 0.985 + 0.03 * patRng();
    }
    pattern[i] = w;
  }
  // rotary: 3-4 strong pulses per rotor face gives the characteristic buzz
  if (layoutIdx === 4) {
    for (let i = 0; i < cylinders; i++) pattern[i] = 0.82 + 0.18 * Math.cos((i * TAU) / cylinders);
  }

  const pulsesPerRev = layoutIdx === 4 ? Math.max(1, cylinders) : cylinders / 2;

  const noiseLevel = (0.055 + 0.075 * aspN + 0.05 * harsh) * (0.78 + 0.44 * rng());
  const noiseCenter = (520 + 900 * bright) * (0.78 + 0.50 * rng());

  const turboWhine = aspiration === 1 || aspiration === 2 || aspiration === 4;
  const superWhine = aspiration === 3 || aspiration === 4;
  const twin = aspiration === 2 || aspiration === 4;

  const familyKey = [
    cylinders, layoutIdx, aspiration,
    Math.round(bright * 6), Math.round(harsh * 6),
  ].join('|');

  return {
    name, id, seed: idSeed,
    cylinders, layoutIdx, layout: LAYOUTS[layoutIdx], aspiration, aspirationName: ASPIRATIONS[aspiration],
    exhaust, exhaustName: EXHAUSTS[exhaust],
    displacement: Math.round(displacement * 10) / 10,
    revLimit, idleRpm, pulsesPerRev, pattern, uneven,
    harsh, bright,
    table, familyKey,
    r1, r2, r3, g1, g2, g3,
    noiseLevel, noiseCenter,
    turboWhine, superWhine, twin,
    spoolHz: (1900 + 6200 * (0.35 + 0.65 * rng())) * (twin ? 1.08 : 1),
    scWhineHz: 2600 + 3400 * rng(),
    crackle: clamp(0.15 + 0.75 * exhN + 0.25 * harsh - (aspiration === 1 ? 0.1 : 0), 0, 1),
    subGain: 0.05 + 0.18 * clamp(dispN, 0, 1.2),
    gainTrim: 0.85 + 0.3 * rng(),
  };
}

/* ------------------------------------------------------------------ */
/* the voice                                                           */
/* ------------------------------------------------------------------ */

class EngineVoice {
  /**
   * @param {object} spec  car spec (see resolveSpec) — anything it can't read
   *                       is derived from the car's id/name hash
   * @param {object} opts  { sampleRate, quality:0|1|2, shiftDip }
   */
  constructor(spec, opts = {}) {
    const sr = opts.sampleRate || 48000;
    this.sr = sr;
    this.spec = spec && spec.familyKey ? spec : resolveSpec(spec);
    this.quality = opts.quality == null ? 0 : opts.quality;
    this.shiftDip = opts.shiftDip !== false;
    this.revLimitStutter = opts.revLimitStutter === true;
    this.limiterPh = 0;
    this.rng = makeRng(this.spec.seed ^ 0x27d4eb2f);

    this.mips = getMips(this.spec.familyKey, this.spec.table);
    this.tabA = this.mips[0];
    this.tabB = null;
    this.tabMix = 0;
    this._pendingLvl = null;

    // smoothed state
    this.smRpm = this.spec.idleRpm;
    this.smThr = 0;
    this.smGain = 0;

    // targets
    this.tRpm = this.spec.idleRpm;
    this.tThr = 0;
    this.tGain = 1;

    // oscillators / filters
    this.phase = 0;
    this.pulseIdx = 0;
    this.pulseAmp = 1;
    this.pulseWidthScale = 1;
    this.res1 = new Biquad();
    this.res2 = new Biquad();
    this.res3 = new Biquad();
    this.nzBP = new Biquad();
    this.nzLP = new Biquad();
    this.hissBP = new Biquad();
    this.distLP = new Biquad();
    this.distLP.setLowpass(18000, 0.7, sr);

    // noise
    this.nzState = (this.spec.seed >>> 0) || 1;
    this.nzPink = 0;

    // turbo / supercharger
    this.spoolPhase = 0;
    this.boost = 0;
    this.blow = 0;      // blow-off envelope 0..1
    this.blowAtk = 0;   // 0..1 opening ramp
    this.blowPh = 0;
    this.blowFreq = 1;

    // overrun crackle
    this.popTimer = 0;
    this.popEnv = 0;
    this.popAtk = 0;
    this.popPh = 0;

    // shift dip
    this.dipEnv = 1;
    this.dipTarget = 1;
    this.dipTimer = 0;

    // DC blocker (one-pole highpass ~16 Hz): the firing pulse carries real
    // sub-bass energy; this keeps it out of the headroom without eating it
    this.dcX = 0;
    this.dcY = 0;

    // saturator LUT
    this.drive = 1.2;

    // block state
    this._blkCount = 0;
    this._lastMip = -1;
    this.muffle = 0;      // 0 = clear, 1 = behind a wall
    this.pan = 0;
    this.distance = 4;
    this.distGain = 1 / (1 + 4 / 12);
    this.gain = 1;
    this.muted = false;

    // event counters (diagnostics, cheap)
    this.events = { pulses: 0, pops: 0, blowOffs: 0, shifts: 0 };
  }

  /* ---------------- external control ---------------- */

  setQuality(q) {
    q = clamp(q | 0, 0, 2);
    if (q === this.quality) return;
    this.quality = q;
    this.res1.reset(); this.res2.reset(); this.res3.reset();
    this.nzBP.reset(); this.nzLP.reset(); this.hissBP.reset();
  }

  setGain(g) { this.gain = g; }
  setPan(p) { this.pan = clamp(p, -1, 1); }
  setDistance(m) { this.distance = Math.max(0, m); }
  setMuffle(v) { this.muffle = clamp(v, 0, 1); }
  setMuted(v) { this.muted = !!v; }

  /** Called at frame rate (or any rate). dt in seconds, used for envelopes. */
  update(p, dt) {
    if (!p) return;
    if (typeof p.rpm === 'number' && isFinite(p.rpm)) {
      this.tRpm = clamp(p.rpm, 0, this.spec.revLimit * 1.15);
    }
    if (typeof p.throttle === 'number' && isFinite(p.throttle)) {
      this.tThr = clamp(p.throttle, 0, 1);
    }
    if (typeof p.load === 'number' && isFinite(p.load)) {
      // load may exceed throttle (engine braking / boost) — fold it in lightly
      this.tThr = clamp(this.tThr * 0.75 + clamp(p.load, 0, 1) * 0.25, 0, 1);
    }
    if (p.boosting === false) this.boost = Math.max(0, this.boost - (dt || 0.016) * 3);
    if (typeof p.boost === 'number' && isFinite(p.boost)) {
      this.boost = clamp(p.boost, 0, 1);
    } else if (this.spec.turboWhine || this.spec.superWhine) {
      const thr = this.tThr;
      const rpmN = clamp(this.tRpm / this.spec.revLimit, 0, 1);
      const target = thr > 0.25 ? clamp(0.15 + 0.85 * rpmN * thr, 0, 1) : 0;
      const k = target > this.boost ? 4.0 : 2.2;
      this.boost += (target - this.boost) * clamp(k * (dt || 0.016), 0, 1);
    }
  }

  /** gear change: short torque-cut dip, as the drivetrain unloads */
  triggerShift() {
    if (!this.shiftDip) return;
    this.dipTarget = 0.30;
    this.dipTimer = 0.045;
    this.events.shifts++;
  }

  /** throttle lift on a boosted car: dump-valve flutter */
  triggerBlowOff(strength = 1) {
    if (!this.spec.turboWhine) return;
    this.blow = Math.min(1, this.blow + clamp(strength, 0, 1) * (0.6 + 0.4 * this.boost));
    this.blowAtk = 0;
    this.blowPh = 0;
    this.events.blowOffs++;
  }

  /** a short synthetic summary, useful for logs and for the report */
  signature() {
    const s = this.spec;
    return {
      car: s.name || s.id || 'unnamed',
      engine: `${s.layout}${s.cylinders} ${s.displacement}L ${s.aspirationName}`,
      firingHzAtIdle: Math.round((s.idleRpm / 60) * s.pulsesPerRev),
      firingHzAtRedline: Math.round((s.revLimit / 60) * s.pulsesPerRev),
      resonancesHz: [Math.round(s.r1), Math.round(s.r2), Math.round(s.r3)],
      harsh: +s.harsh.toFixed(2),
      bright: +s.bright.toFixed(2),
      forcedInduction: s.turboWhine ? `turbo whine ${Math.round(s.spoolHz)} Hz` : s.superWhine ? 'supercharger' : 'none',
      familyKey: s.familyKey,
    };
  }

  /* ---------------- block level ---------------- */

  _block() {
    const sr = this.sr;
    const s = this.spec;
    const q = this.quality;

    // mip selection from current firing frequency
    const fFire = Math.max(1, (this.smRpm / 60) * s.pulsesPerRev);
    const maxH = Math.floor((sr * 0.45) / fFire);
    let lvl = this.mips.length - 1;
    for (let i = 0; i < MIP_HARMONICS.length; i++) {
      if (MIP_HARMONICS[i] <= maxH) { lvl = i; break; }
    }
    if (lvl !== this._lastMip) {
      this._lastMip = lvl;
      // never restart a fade in flight: that would jump the waveform.
      // queue it and start it when the current crossfade lands.
      if (this.tabB) this._pendingLvl = lvl;
      else { this.tabB = this.mips[lvl]; this.tabMix = 0; }
    }

    // resonances track rpm a little (exhaust gas temperature/velocity)
    const rpmN = clamp(this.smRpm / s.revLimit, 0, 1);
    const track = 1 + 0.10 * rpmN;
    const load = clamp(this.smThr, 0, 1);
    this.res1.setPeaking(s.r1 * track, 1.15, s.g1 * (0.55 + 0.45 * load), sr);
    if (q <= 1) this.res2.setPeaking(s.r2 * track, 1.7, s.g2 * (0.45 + 0.55 * load), sr);
    if (q === 0) this.res3.setPeaking(s.r3 * track, 2.3, s.g3 * (0.35 + 0.65 * load), sr);

    // noise band follows rpm and throttle
    const nzF = clamp(s.noiseCenter * (0.55 + 0.9 * rpmN) * (0.8 + 0.5 * load), 220, sr * 0.4);
    this.nzBP.setBandpass(nzF, 0.9, sr);
    this.nzLP.setLowpass(clamp(nzF * 2.2, 500, sr * 0.45), 0.7, sr);
    // breath / rasp layer: gas hiss above the pulse harmonics
    this.hissBP.setBandpass(clamp(3600 + 2600 * rpmN, 2200, sr * 0.45), 0.75, sr);

    // distance / muffle lowpass
    const distCut = this.muffle > 0.01
      ? lerp(18000, 700, this.muffle)
      : clamp(18000 / (1 + this.distance * 0.08), 1200, 18000);
    this.distLP.setLowpass(distCut, 0.7, sr);
    this.distGain = 1 / (1 + this.distance / 12);

    this.drive = 1.0 + 2.2 * load + 0.6 * s.harsh;
  }

  /* ---------------- render ---------------- */

  /** mono render into out[off .. off+n) */
  render(out, n, off = 0) {
    if (n <= 0) return;
    this._block();
    const sr = this.sr;
    const s = this.spec;
    const q = this.quality;
    const rng = this.rng;

    // per-sample smoothing coefficients (one-pole)
    const kRpm = 1 - Math.exp(-1 / (0.030 * sr));
    const kThr = 1 - Math.exp(-1 / (0.012 * sr));
    const kGain = 1 - Math.exp(-1 / (0.020 * sr));

    let rpm = this.smRpm, thr = this.smThr, g = this.smGain;
    const tRpm = this.tRpm, tThr = this.tThr, tGain = this.tGain;

    const ppr = s.pulsesPerRev;
    const pat = s.pattern;
    const nPat = pat.length;
    let phase = this.phase;
    let pulseIdx = this.pulseIdx;
    let pulseAmp = this.pulseAmp;
    let pulseW = this.pulseWidthScale;

    const res1 = this.res1, res2 = this.res2, res3 = this.res3;
    const nzBP = this.nzBP, nzLP = this.nzLP, distLP = this.distLP;
    const hissBP = this.hissBP;
    const hissGain = s.noiseLevel * 0.55 * (q === 0 ? 1 : 0.5);

    let nzState = this.nzState, nzPink = this.nzPink;
    let spoolPhase = this.spoolPhase;
    let blow = this.blow, blowPh = this.blowPh, blowFreq = this.blowFreq, blowAtk = this.blowAtk;
    let popTimer = this.popTimer, popEnv = this.popEnv, popPh = this.popPh, popAtk = this.popAtk;
    let dipEnv = this.dipEnv, dipTarget = this.dipTarget, dipTimer = this.dipTimer;
    const kDip = 1 - Math.exp(-1 / (0.004 * sr));
    let tabA = this.tabA, tabB = this.tabB, tabMix = this.tabMix;
    const kMix = 1 / (0.020 * sr);   // 20 ms crossfade between band limits

    const boost = this.boost;
    const drive = this.drive;
    const revLimit = s.revLimit;
    const idle = s.idleRpm;
    const fFireBase = ppr / 60;

    const nzBase = s.noiseLevel * (q === 0 ? 1 : 0.55);
    const useRes3 = q === 0;
    const useRes2 = q <= 1;
    const useNoise = true;
    const useTurbo = s.turboWhine && q <= 1;
    const useSC = s.superWhine && q === 0;
    const useCrackle = q === 0 && s.crackle > 0.2;

    const out0 = off;
    const outEnd = off + n;

    let limiterPh = this.limiterPh || 0;
    const dcR = 1 - (TAU * 16) / sr;
    const distGain = this.distGain == null ? 1 : this.distGain;
    let dcX = this.dcX, dcY = this.dcY;
    const limiterOn = !!this.revLimitStutter;

    for (let i = out0; i < outEnd; i++) {
      // ---- smoothing ----
      rpm += (tRpm - rpm) * kRpm;
      thr += (tThr - thr) * kThr;
      g += (tGain - g) * kGain;

      const fFire = rpm * fFireBase;

      // ---- firing pulses ----
      phase += fFire / sr;
      if (phase >= 1) {
        phase -= 1;
        // amplitude / width per firing event
        const w = pat[pulseIdx % nPat];
        pulseIdx++;
        const jit = 0.94 + 0.12 * rng();
        pulseAmp = w * jit * (0.80 + 0.20 * clamp(thr * 1.2, 0, 1));
        pulseW = 0.96 + 0.08 * (rng() - 0.5);

        if (useCrackle && thr < 0.08 && rpm > revLimit * 0.42) {
          popTimer -= 1 / fFire;
          if (popTimer <= 0) {
            popTimer = 0.055 + 0.20 * rng();
            popEnv = 0.6 + 0.4 * rng();
            this.events.pops++;
            popAtk = 0;
            popPh = 0;
          }
        }
      }

      // wavetable read (linear interpolation)
      const pos = phase * TAB_N;
      const i0 = pos | 0;
      const frac = pos - i0;
      const a = tabA[i0];
      const b = tabA[i0 + 1];
      let wave = a + (b - a) * frac;
      if (tabB) {
        const c = tabB[i0];
        const d = tabB[i0 + 1];
        const w2 = c + (d - c) * frac;
        wave += (w2 - wave) * tabMix;
        tabMix += kMix;
        if (tabMix >= 1) {
          tabA = tabB; tabB = null; tabMix = 0;
          if (this._pendingLvl != null) { tabB = this.mips[this._pendingLvl]; this._pendingLvl = null; }
        }
      }
      let sig = wave * pulseAmp * pulseW;

      // ---- exhaust resonances ----
      sig = res1.process(sig);
      if (useRes2) sig = res2.process(sig);
      if (useRes3) sig = res3.process(sig);

      // ---- noise (intake / gas) ----
      if (useNoise) {
        nzState ^= nzState << 13; nzState >>>= 0;
        nzState ^= nzState >>> 17;
        nzState ^= nzState << 5; nzState >>>= 0;
        const white = nzState / 2147483648 - 1;      // -1..1
        nzPink += (white - nzPink) * 0.35;           // tame the top octave
        const rpmN = clamp(rpm / revLimit, 0, 1);
        const nzGain = nzBase * (0.12 + 0.88 * thr) * (0.55 + 0.75 * rpmN);
        let nz = nzBP.process(nzPink) * nzGain * 2.2;
        if (q !== 0) nz = nzLP.process(nz);
        sig += nz;
        // breath: white noise shaped above the harmonic stack, follows airflow
        sig += hissBP.process(white) * hissGain * (0.25 + 0.75 * thr) * (0.35 + 0.65 * rpmN) * 2.0;
      }

      // ---- turbo / supercharger whine ----
      if (useTurbo) {
        spoolPhase += (s.spoolHz * (0.35 + 0.65 * clamp(rpm / revLimit, 0, 1)) * (0.7 + 0.6 * boost)) / sr;
        if (spoolPhase >= 1) spoolPhase -= 1;
        const w1 = SIN[(spoolPhase * SINE_N) | 0];
        const w2 = SIN[((spoolPhase * 2) % 1 * SINE_N) | 0];
        sig += (w1 * 0.55 + w2 * 0.2) * boost * boost * 0.055;
      }
      if (useSC) {
        const fsc = (rpm / 60) * 5.5 + s.scWhineHz * 0.15;
        spoolPhase += fsc / sr;
        if (spoolPhase >= 1) spoolPhase -= 1;
        sig += SIN[(spoolPhase * SINE_N) | 0] * 0.022 * (0.3 + 0.7 * thr);
      }

      // ---- blow-off valve ----
      if (blow > 0.001) {
        if (blowAtk < 1) { blowAtk += 1 / (0.004 * sr); if (blowAtk > 1) blowAtk = 1; }
        const env = blow * blow * blowAtk;
        const bf = blowFreq * (1 - 0.55 * (1 - blow));
        blowPh += bf / sr;
        if (blowPh >= 1) blowPh -= 1;
        const flutter = 0.35 + 0.65 * Math.abs(SIN[(blowPh * SINE_N) | 0]);
        nzState ^= nzState << 13; nzState >>>= 0;
        nzState ^= nzState >>> 17;
        nzState ^= nzState << 5; nzState >>>= 0;
        const wn = nzState / 2147483648 - 1;
        sig += wn * env * flutter * 0.30;
        blow -= 1 / (0.28 * sr);
        if (blow < 0) blow = 0;
      }

      // ---- overrun crackle ----
      if (popEnv > 0.001) {
        if (popAtk < 1) { popAtk += 1 / (0.0012 * sr); if (popAtk > 1) popAtk = 1; }
        popPh += 1400 / sr;
        if (popPh >= 1) popPh -= 1;
        nzState ^= nzState << 13; nzState >>>= 0;
        nzState ^= nzState >>> 17;
        nzState ^= nzState << 5; nzState >>>= 0;
        const wn = nzState / 2147483648 - 1;
        sig += wn * popEnv * popAtk * 0.5;
        popEnv -= 1 / (0.010 * sr);
        if (popEnv < 0) popEnv = 0;
      }

      // ---- saturation (load growl) ----
      // rational tanh approximation: x*(27+x^2)/(27+9x^2), clamped
      let x = sig * drive;
      if (x > 3) x = 3; else if (x < -3) x = -3;
      const x2 = x * x;
      sig = (x * (27 + x2)) / (27 + 9 * x2) / drive;

      // ---- shift dip (smoothed both ways, no amplitude step) ----
      if (dipTimer > 0) { dipTimer -= 1 / sr; if (dipTimer <= 0) dipTarget = 1; }
      dipEnv += (dipTarget - dipEnv) * kDip;
      sig *= dipEnv;

      // ---- rev limiter stutter ----
      if (limiterOn && rpm > revLimit - 140) {
        limiterPh += 34 / sr;
        if (limiterPh >= 1) limiterPh -= 1;
        sig *= limiterPh < 0.55 ? 0.35 : 1;
      }

      // ---- output stage ----
      sig = distLP.process(sig);
      const dcy = sig - dcX + dcR * dcY;
      dcX = sig; dcY = dcy;
      out[i] = dcy * g * this.gain * distGain;
    }

    // ---- write back ----
    this.smRpm = rpm; this.smThr = thr; this.smGain = g;
    this.phase = phase; this.pulseIdx = pulseIdx;
    this.pulseAmp = pulseAmp; this.pulseWidthScale = pulseW;
    this.nzState = nzState; this.nzPink = nzPink;
    this.spoolPhase = spoolPhase;
    this.blow = blow; this.blowPh = blowPh; this.blowAtk = blowAtk;
    this.popTimer = popTimer; this.popEnv = popEnv; this.popPh = popPh; this.popAtk = popAtk;
    this.dipEnv = dipEnv; this.dipTarget = dipTarget; this.dipTimer = dipTimer;
    this.limiterPh = limiterPh;
    this.tabA = tabA; this.tabB = tabB; this.tabMix = tabMix;
    this.dcX = dcX; this.dcY = dcY;
  }

  /** stereo render, constant-power pan, into l/r */
  renderStereo(l, r, n, off = 0) {
    if (!this._scratch || this._scratch.length < n) this._scratch = new Float32Array(Math.max(n, 256));
    this.render(this._scratch, n, 0);
    const s = this._scratch;
    const pan = this.pan;
    const th = (pan + 1) * 0.25 * Math.PI;
    const gl = Math.cos(th), gr = Math.sin(th);
    for (let i = 0; i < n; i++) {
      const v = s[i];
      l[off + i] += v * gl;
      r[off + i] += v * gr;
    }
  }

  /** fade the voice in/out without a click; call before dispose */
  fadeOutAndStop(seconds = 0.03) {
    this.tGain = 0;
    return seconds;
  }

  reset() {
    this.res1.reset(); this.res2.reset(); this.res3.reset();
    this.nzBP.reset(); this.nzLP.reset(); this.distLP.reset();
    this.phase = 0; this.pulseIdx = 0; this.pulseAmp = 1;
  }
}

const ENGINE_META = {
  version: '1.0.0',
  tableSize: TAB_N,
  mipHarmonics: MIP_HARMONICS.slice(),
};


class AkrvexEngineProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.voices = new Map();
    this.dying = new Map();
    this.port.onmessage = (e) => this.handle(e.data);
  }

  handle(msg) {
    if (!msg) return;
    switch (msg.type) {
      case 'create': {
        const v = new EngineVoice(msg.spec, { sampleRate: sampleRate, quality: msg.quality || 0 });
        v.setGain(1);
        this.voices.set(msg.id, v);
        break;
      }
      case 'remove': {
        const v = this.voices.get(msg.id);
        if (v) {
          v.setGain(0);
          this.dying.set(v, Math.round(0.08 * sampleRate));
          this.voices.delete(msg.id);
        }
        break;
      }
      case 'params': {
        const v = this.voices.get(msg.id);
        if (v) v.update(msg.p, msg.dt || 0.016);
        break;
      }
      case 'paramsBatch': {
        const list = msg.list || [];
        for (let i = 0; i < list.length; i++) {
          const it = list[i];
          const v = this.voices.get(it.id);
          if (v) v.update(it.p, it.dt || 0.016);
        }
        break;
      }
      case 'event': {
        const v = this.voices.get(msg.id);
        if (!v) break;
        if (msg.name === 'shift') v.triggerShift();
        else if (msg.name === 'blowoff') v.triggerBlowOff(msg.strength == null ? 1 : msg.strength);
        break;
      }
      case 'set': {
        const v = this.voices.get(msg.id);
        if (!v) break;
        if (msg.key === 'gain') v.setGain(msg.value);
        else if (msg.key === 'pan') v.setPan(msg.value);
        else if (msg.key === 'distance') v.setDistance(msg.value);
        else if (msg.key === 'muffle') v.setMuffle(msg.value);
        else if (msg.key === 'quality') v.setQuality(msg.value);
        break;
      }
      default: break;
    }
  }

  process(inputs, outputs) {
    const out = outputs[0];
    if (!out || !out[0]) return true;
    const L = out[0];
    const R = out[1] || out[0];
    L.fill(0);
    if (R !== L) R.fill(0);

    for (const v of this.voices.values()) v.renderStereo(L, R, L.length, 0);

    if (this.dying.size) {
      for (const [v, left] of this.dying) {
        v.renderStereo(L, R, L.length, 0);
        const n = left - L.length;
        if (n <= 0) this.dying.delete(v); else this.dying.set(v, n);
      }
    }
    return true;
  }
}

registerProcessor('akrvex-engine', AkrvexEngineProcessor);
