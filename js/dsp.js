// Beat Studio DSP: filters + every instrument of the four beats, ported 1:1 from the Python engine.
// Each instrument returns {L, R} Float32Arrays (R may be null for mono) at 44.1 kHz.
(function () {
const SR = 44100;
const TAU = Math.PI * 2;
const nf = m => 440 * Math.pow(2, (m - 69) / 12);
const zeros = n => new Float32Array(Math.max(1, Math.floor(n)));
const tArr = n => { const t = new Float32Array(n); for (let i = 0; i < n; i++) t[i] = i / SR; return t; };
let seed = 12345;
const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
const gauss = () => { let u = 0, v = 0; while (u === 0) u = rand(); v = rand(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(TAU * v); };
const noise = n => { const x = zeros(n); for (let i = 0; i < x.length; i++) x[i] = gauss(); return x; };
const unoise = (n, a = -1, b = 1) => { const x = zeros(n); for (let i = 0; i < x.length; i++) x[i] = a + (b - a) * rand(); return x; };

// ---------- filters (Butterworth via cascaded biquads) ----------
function biquad(x, c) {
  const [b0, b1, b2, a1, a2] = c; const y = new Float32Array(x.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) { const xi = x[i]; const yi = b0 * xi + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2; x2 = x1; x1 = xi; y2 = y1; y1 = yi; y[i] = yi; }
  return y;
}
function coef(type, fc, Q) {
  fc = Math.min(Math.max(fc, 5), SR * 0.47);
  const w = TAU * fc / SR, c = Math.cos(w), s = Math.sin(w), al = s / (2 * Q);
  let b0, b1, b2; const a0 = 1 + al, a1 = -2 * c, a2 = 1 - al;
  if (type === 'lp') { b0 = (1 - c) / 2; b1 = 1 - c; b2 = (1 - c) / 2; }
  else if (type === 'hp') { b0 = (1 + c) / 2; b1 = -(1 + c); b2 = (1 + c) / 2; }
  else { b0 = al; b1 = 0; b2 = -al; }
  return [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0];
}
const QS = { 1: [0.7071], 2: [0.7071], 4: [0.5412, 1.3066] };
function lp(x, fc, order = 2) { let y = x; for (const q of QS[order] || QS[2]) y = biquad(y, coef('lp', fc, q)); return y; }
function hp(x, fc, order = 2) { let y = x; for (const q of QS[order] || QS[2]) y = biquad(y, coef('hp', fc, q)); return y; }
function bp(x, lo, hi) {
  if (hi / lo > 1.6) return lp(hp(x, lo, 2), hi, 2);
  const c = Math.sqrt(lo * hi), Q = c / (hi - lo); return biquad(biquad(x, coef('bp', c, Q)), coef('bp', c, Q));
}
const add = (a, b, g = 1) => { for (let i = 0; i < Math.min(a.length, b.length); i++) a[i] += b[i] * g; return a; };
const scale = (a, g) => { for (let i = 0; i < a.length; i++) a[i] *= g; return a; };
const maxAbs = a => { let m = 0; for (let i = 0; i < a.length; i++) { const v = Math.abs(a[i]); if (v > m) m = v; } return m; };
function release(x, sec) { const r = Math.min(Math.floor(sec * SR), x.length); for (let i = 0; i < r; i++) x[x.length - r + i] *= 1 - i / r; return x; }
function sinSweep(fArr) { const n = fArr.length, y = new Float32Array(n); let ph = 0; for (let i = 0; i < n; i++) { ph += TAU * fArr[i] / SR; y[i] = Math.sin(ph); } return y; }
function interpDelay(y, dfn) { const n = y.length, o = new Float32Array(n); for (let i = 0; i < n; i++) { const p = i - dfn(i); if (p < 0) continue; const k = Math.floor(p), f = p - k; o[i] = y[k] * (1 - f) + (k + 1 < n ? y[k + 1] : 0) * f; } return o; }
function blepSaw(fArr, n, ph0) {
  const s = new Float32Array(n); let p = ph0;
  for (let i = 0; i < n; i++) {
    const dt = fArr[i] / SR; p = (p + dt) % 1; let v = 2 * p - 1;
    if (p < dt) { const x = p / dt; v -= x + x - x * x - 1; } else if (p > 1 - dt) { const x = (p - 1) / dt; v -= x * x + x + x + 1; }
    s[i] = v;
  }
  return s;
}
const mono = L => ({ L, R: null });

// ---------- instruments (same maths as instruments.py / guitar.py / orch.py / beat scripts) ----------
const I = {};
I.pad = ({ m, dur, vol = 0.05, attack = 0.8 }) => {
  const n = Math.floor(dur * SR), f = nf(m), s = zeros(n);
  for (const d of [0.994, 1, 1.006]) { const ph = rand(); for (let i = 0; i < n; i++) s[i] += 2 * ((f * d * i / SR + ph) % 1) - 1; }
  for (let i = 0; i < n; i++) s[i] = s[i] / 3 * Math.min(i / SR / attack, 1) * vol;
  return mono(release(s, 1.0));
};
const pnoCache = {};
I.piano = ({ m, dur, vol = 0.3 }) => {
  if (!pnoCache[m]) {
    const n = 4 * SR, f0 = nf(m), s = zeros(n), pk = Math.pow(f0 / 220, 0.45);
    for (let k = 1; k <= 15; k++) {
      const fk = f0 * k * Math.sqrt(1 + 0.0004 * k * k); if (fk > 7000) break;
      const dec = (0.7 + 0.5 * k) * pk;
      for (const c of [-0.9, 0.9]) {
        const ff = fk * Math.pow(2, c / 1200), ph = rand() * 6.28, a = 0.5 / Math.pow(k, 1.25);
        for (let i = 0; i < n; i++) { const t = i / SR; s[i] += a * (0.65 * Math.exp(-t * dec) + 0.35 * Math.exp(-t * dec * 0.22)) * Math.sin(TAU * ff * t + ph); }
      }
    }
    for (let i = 0; i < n; i++) s[i] *= 1 - Math.exp(-i / SR * 900);
    const nz = lp(noise(n), 900); for (let i = 0; i < n; i++) s[i] += nz[i] * Math.exp(-i / SR * 90) * 0.04;
    const y = lp(s, 3200); pnoCache[m] = scale(y, 1 / maxAbs(y));
  }
  const src = pnoCache[m], n = Math.min(Math.floor(dur * SR), src.length), y = src.slice(0, n);
  return mono(release(scale(y, vol), 0.25));
};
I.rhodes = ({ m, dur, vel = 0.05 }) => {
  const n = Math.floor(dur * SR), f = nf(m), y = zeros(n);
  for (let i = 0; i < n; i++) { const t = i / SR; const env = Math.exp(-t * 0.75) * (1 - Math.exp(-t * 150));
    const s = Math.sin(TAU * f * t) + 0.4 * Math.sin(TAU * 2 * f * t) * Math.exp(-t * 2.5) + 0.1 * Math.sin(TAU * 3 * f * t) * Math.exp(-t * 5);
    y[i] = s * env * (1 + 0.12 * Math.sin(TAU * 3 * t)) * vel; }
  return mono(release(y, 0.4));
};
I.softlead = ({ m, dur, vol = 0.12 }) => {
  const n = Math.floor(dur * SR), f = nf(m), s = zeros(n); let ph = 0;
  for (let i = 0; i < n; i++) { const t = i / SR; ph += TAU * f * (1 + 0.003 * Math.sin(TAU * 4.4 * t) * (1 - Math.exp(-t * 1.2))) / SR;
    s[i] = Math.sin(ph) + 0.22 * Math.sin(2 * ph) + 0.06 * Math.sin(3 * ph); }
  const y = lp(s, 2200); for (let i = 0; i < n; i++) { const t = i / SR; y[i] *= Math.min(t / 0.16, 1) * (0.85 + 0.15 * Math.exp(-t * 2)) * vol; }
  return mono(release(y, 0.55));
};
I.eight08 = ({ m, dur, glide_from = null, drive = 2.4, vol = 0.24, fall = false }) => {
  const n = Math.floor(dur * SR), ft = nf(m), f = new Float32Array(n);
  for (let i = 0; i < n; i++) { const t = i / SR;
    f[i] = fall ? ft * Math.pow(2, -Math.pow(t / dur, 1.4)) : (glide_from != null ? ft + (nf(glide_from) - ft) * Math.exp(-t / 0.045) : ft * (1 + 0.3 * Math.exp(-t * 45))); }
  const s = sinSweep(f), th = Math.tanh(drive);
  for (let i = 0; i < n; i++) { const t = i / SR; s[i] = Math.tanh(s[i] * (1 - Math.exp(-t * 500)) * Math.exp(-t * 0.6) * drive) * vol / th; }
  return mono(release(s, 0.05));
};
I.slide808 = ({ m, dur, from_m, glide, drive = 3.0, vol = 0.28 }) => {
  const n = Math.floor(dur * SR), f = new Float32Array(n);
  for (let i = 0; i < n; i++) { const x = Math.min(i / SR / glide, 1), sm = x * x * (3 - 2 * x); f[i] = 440 * Math.pow(2, (from_m + (m - from_m) * sm - 69) / 12); }
  const s = sinSweep(f), th = Math.tanh(drive), r = Math.min(Math.floor(0.03 * SR), n);
  for (let i = 0; i < n; i++) { const t = i / SR; let e = (1 - Math.exp(-t * 500)) * Math.exp(-t * 0.25); if (i >= n - r) e *= (n - i) / r; s[i] = Math.tanh(s[i] * e * drive) / th * vol; }
  return mono(s);
};
I.sub_boom = () => { const n = Math.floor(1.2 * SR), f = new Float32Array(n); for (let i = 0; i < n; i++) f[i] = 30 + 60 * Math.exp(-i / SR * 8);
  const s = sinSweep(f); for (let i = 0; i < n; i++) s[i] *= Math.exp(-i / SR * 3) * 0.35; return mono(s); };
I.kick = ({ hard = false } = {}) => {
  const n = Math.floor(0.22 * SR), f = new Float32Array(n); for (let i = 0; i < n; i++) f[i] = 60 + 130 * Math.exp(-i / SR * 50);
  const body = sinSweep(f), click = hp(noise(n), 2000), y = zeros(n), dr = hard ? 2.2 : 1.6, cg = hard ? 0.45 : 0.3;
  for (let i = 0; i < n; i++) { const t = i / SR; y[i] = Math.tanh((body[i] * Math.exp(-t * 20) + click[i] * Math.exp(-t * 400) * cg) * dr) * 0.6; }
  return mono(y);
};
I.clap = ({ vol = 1 } = {}) => {
  const n = Math.floor(0.3 * SR), env = zeros(n);
  [[0, 150], [0.009, 150], [0.018, 18]].forEach(([off, d]) => { const i0 = Math.floor(off * SR); for (let i = i0; i < n; i++) env[i] += Math.exp(-((i - i0) / SR) * d); });
  const x = bp(noise(n), 1000, 4000); for (let i = 0; i < n; i++) x[i] *= env[i] * 0.3 * vol; return mono(x);
};
I.snare = ({ vol = 1, hard = false } = {}) => {
  const n = Math.floor(0.25 * SR), nz = bp(noise(n), 1800, 8000), y = zeros(n);
  for (let i = 0; i < n; i++) { const t = i / SR; let s = Math.sin(TAU * 190 * t) * Math.exp(-t * 25) * 0.45 + nz[i] * Math.exp(-t * (hard ? 13 : 17)) * 0.35;
    if (hard) s = Math.tanh(s * 2.5) / 2.5 * 1.6; y[i] = s * vol; }
  return mono(y);
};
I.rim = ({ vol = 1 } = {}) => { const n = Math.floor(0.06 * SR), nz = bp(noise(n), 1500, 4500), y = zeros(n);
  for (let i = 0; i < n; i++) { const t = i / SR; y[i] = (nz[i] * Math.exp(-t * 90) + Math.sin(TAU * 420 * t) * Math.exp(-t * 70) * 0.5) * 0.25 * vol; } return mono(y); };
const hatsBank = []; const hatSrc = () => { if (!hatsBank.length) for (let k = 0; k < 8; k++) hatsBank.push(hp(noise(0.04 * SR), 7500, 4)); return hatsBank[Math.floor(rand() * 8)]; };
I.hat = ({ vol = 1 } = {}) => { const s = hatSrc().slice(); for (let i = 0; i < s.length; i++) s[i] *= Math.exp(-i / SR * 110); const y = lp(s, 12000); return mono(scale(y, 0.62 * vol)); };
I.open_hat = ({ vol = 1 } = {}) => { const n = Math.floor(0.28 * SR), y = lp(hp(noise(n), 7000, 4), 12000); for (let i = 0; i < n; i++) y[i] *= Math.exp(-i / SR * 11) * 0.35 * vol; return mono(y); };
I.riser = ({ sec = 2, vol = 0.12 }) => { const n = Math.floor(sec * SR), x = hp(noise(n), 2000); for (let i = 0; i < n; i++) x[i] *= Math.pow(i / n, 2.5); return mono(scale(lp(x, 8000), vol)); };
I.impact = () => { const n = 2 * SR, y = lp(hp(noise(n), 2500), 8000); for (let i = 0; i < n; i++) y[i] *= Math.exp(-i / SR * 2.2) * 0.08; return mono(y); };
I.epiano = ({ m, dur, vol = 0.05, vel = 0.6 }) => {
  const n = Math.floor(dur * SR), f = nf(m), y = zeros(n), r = Math.min(Math.floor(0.25 * SR), n), th = Math.tanh(1.4);
  for (let i = 0; i < n; i++) { const t = i / SR, idx = (0.9 + 1.6 * vel) * Math.exp(-t * 3) + 0.22;
    const body = Math.sin(TAU * f * t + idx * Math.sin(TAU * f * t)), tine = 0.06 * vel * Math.sin(TAU * f * 4 * t) * Math.exp(-t * 22);
    let env = (1 - Math.exp(-t * 300)) * (0.6 * Math.exp(-t * 1.5) + 0.4 * Math.exp(-t * 0.4)); if (i >= n - r) env *= (n - i) / r;
    y[i] = Math.tanh((body + tine) * env * 1.4) / th; }
  const z = lp(y, 4200), L = new Float32Array(n), R = new Float32Array(n);
  for (let i = 0; i < n; i++) { const tr = 0.16 * Math.sin(TAU * 4.4 * i / SR); L[i] = z[i] * vol * (1 + tr); R[i] = z[i] * vol * (1 - tr); }
  return { L, R };
};
I.pad_bend = ({ m, dur, vol = 0.05, semis_up = 7 }) => {
  const n = Math.floor(dur * SR), s = zeros(n);
  for (const d of [-6, 0, 6]) { const f = new Float32Array(n); for (let i = 0; i < n; i++) f[i] = nf(m) * Math.pow(2, (semis_up * Math.pow(i / n, 2) + d / 100) / 12); add(s, blepSaw(f, n, rand())); }
  for (let i = 0; i < n; i++) s[i] *= Math.min(i / SR / 0.3, 1) * vol / 3; return mono(s);
};
I.crash = ({ vol = 0.3, dur = 3.5, reverse = false } = {}) => {
  const n = Math.floor(dur * SR), out = [];
  for (let c = 0; c < 2; c++) { const x = hp(noise(n), 3000, 2); for (const fc of [3300, 4700, 6100, 8200]) add(x, bp(noise(n), fc, fc * 1.04), 2);
    for (let i = 0; i < n; i++) { const t = i / SR; x[i] *= Math.exp(-t * 1.6) * (1 - Math.exp(-t * 800)); }
    const y = scale(lp(x, 13000), vol); out.push(reverse ? y.reverse() : y); }
  return { L: out[0], R: out[1] };
};
// guitar
function ksString(m, length, brightness = 3500, g = 0.9998) {
  const f = nf(m), n = Math.floor(length * SR), N = Math.max(2, Math.round(SR / f - 0.5)), x = zeros(n);
  x.set(lp(unoise(N), brightness).subarray(0, Math.min(N, n)));
  const y = new Float32Array(n), k = 0.5 * g;
  for (let i = 0; i < n; i++) y[i] = x[i] + (i >= N ? k * y[i - N] : 0) + (i >= N + 1 ? k * y[i - N - 1] : 0);
  return scale(y, 1 / (maxAbs(y) || 1));
}
function flattenSustain(x, amount = 0.85, cap = 30) {
  const w = Math.floor(0.05 * SR), n = x.length, cs = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) cs[i + 1] = cs[i] + x[i] * x[i];
  const rms = new Float32Array(n), h = Math.floor(w / 2);
  for (let i = 0; i < n; i++) { const a = Math.max(0, i - h), b = Math.min(n, i - h + w); rms[i] = Math.sqrt(Math.max(cs[b] - cs[a], 0) / w) + 1e-6; }
  let ref = 0; for (let i = 0; i < Math.min(n, Math.floor(0.25 * SR)); i++) ref = Math.max(ref, rms[i]);
  const y = new Float32Array(n); for (let i = 0; i < n; i++) y[i] = x[i] * Math.min(Math.pow(rms[i] / ref, -amount), cap); return y;
}
function amp(x, drive, cab = 4600) {
  let y = hp(x, 110); const th = Math.tanh(drive); y = y.map(v => Math.tanh(v * drive) / th);
  const o = lp(y, cab, 4); add(o, bp(y, 700, 1500), 0.3); add(o, bp(y, 2200, 3600), 0.15); return hp(o, 80);
}
I.chord = ({ notes, dur = 12, hold = 5, strum = 0.02, drive = 3.5 }) => {
  const n = Math.floor(dur * SR); let out = zeros(n);
  notes.forEach((m, i) => { const y = ksString(m, dur, 3200, 0.99985), s0 = Math.floor(i * strum * SR), g = m < 58 ? 1 : 0.7; for (let k = s0; k < n; k++) out[k] += y[k - s0] * g; });
  out = flattenSustain(hp(out, 80)); let pk = 0; for (let i = 0; i < Math.min(n, SR); i++) pk = Math.max(pk, Math.abs(out[i])); scale(out, 1 / (pk || 1));
  out = amp(out, drive, 4200); const end = dur - 0.3;
  for (let i = 0; i < n; i++) { const t = i / SR; let e = 1; if (t > hold && t < end) e = 0.5 * (1 + Math.cos(Math.PI * (t - hold) / (end - hold))); else if (t >= end) e = 0; out[i] *= e * (1 - Math.exp(-t * 400)); }
  const R = interpDelay(out, i => (0.006 + 0.0015 * Math.sin(TAU * 0.35 * i / SR)) * SR);
  return { L: out, R };
};
I.gtr_note = ({ m, dur, vol = 0.05, attack = 0.22, drive = null }) => {
  const n = Math.floor(dur * SR), x = ksString(m, dur + 0.05).subarray(0, n), y = new Float32Array(n);
  for (let i = 0; i < n; i++) { const t = i / SR; const sw = attack > 0.03 ? Math.pow(Math.min(t / attack, 1), 1.6) : 1 - Math.exp(-t * 300); y[i] = x[i] * sw * Math.min(Math.max((dur - t) / 0.12, 0), 1); }
  let z = y; if (drive) z = amp(scale(y.slice(), 1 / (maxAbs(y) || 1)), drive, 4000);
  const d1 = interpDelay(z, i => (0.007 + 0.002 * Math.sin(TAU * 0.6 * i / SR)) * SR), d2 = interpDelay(z, i => (0.011 + 0.002 * Math.sin(TAU * 0.45 * i / SR + 1.5)) * SR);
  const L = z.slice(), R = z.slice(); add(L, d1, 0.6); add(R, d2, 0.6);
  scale(L, vol / (maxAbs(L) || 1)); scale(R, vol / (maxAbs(R) || 1)); return { L, R };
};
I.crackle = ({ dur, vol = 0.006 }) => {
  const n = Math.floor(dur * SR), hiss = scale(lp(hp(noise(n), 1500), 7000), 0.15), cl = zeros(n), k = Math.floor(dur * 18);
  for (let j = 0; j < k; j++) cl[Math.floor(rand() * n)] = rand() * 2 - 1;
  add(hiss, bp(cl, 1000, 6000), 4); return mono(scale(hiss, vol));
};
I.log_drum = ({ m, dur, glide_from = null, vol = 0.3 }) => {
  const n = Math.floor(dur * SR), f0 = nf(m), f = new Float32Array(n);
  for (let i = 0; i < n; i++) { const t = i / SR; f[i] = glide_from != null ? f0 + (nf(glide_from) - f0) * Math.exp(-t / 0.07) : f0 * (1 + 0.45 * Math.exp(-t * 70)); }
  const s = sinSweep(f), kn = bp(noise(n), 700, 2200), y = zeros(n);
  for (let i = 0; i < n; i++) { const t = i / SR; y[i] = Math.tanh(s[i] * Math.exp(-t * 4.5) * (1 - Math.exp(-t * 900)) * 3.2) * 0.85 + kn[i] * Math.exp(-t * 140) * 0.18; }
  return mono(release(scale(lp(y, 2600), vol), 0.03));
};
I.soft_kick = ({ vol = 0.5 } = {}) => { const n = Math.floor(0.3 * SR), f = new Float32Array(n); for (let i = 0; i < n; i++) f[i] = 50 + 60 * Math.exp(-i / SR * 40);
  const s = sinSweep(f); for (let i = 0; i < n; i++) { const t = i / SR; s[i] *= Math.exp(-t * 12) * (1 - Math.exp(-t * 400)) * vol; } return mono(s); };
I.shaker = ({ vol = 1 } = {}) => { const n = Math.floor(0.07 * SR), y = bp(noise(n), 4000, 9500); for (let i = 0; i < n; i++) { const t = i / SR; y[i] *= (1 - Math.exp(-t * 350)) * Math.exp(-t * 50) * 0.22 * vol; } return mono(y); };
I.conga = ({ m = 57, vol = 1 } = {}) => { const n = Math.floor(0.25 * SR), f = new Float32Array(n); for (let i = 0; i < n; i++) f[i] = nf(m) * (1 + 0.25 * Math.exp(-i / SR * 50));
  const s = sinSweep(f), nz = bp(noise(n), 1500, 4000); for (let i = 0; i < n; i++) { const t = i / SR; s[i] = (s[i] * Math.exp(-t * 16) + nz[i] * Math.exp(-t * 200) * 0.2) * 0.22 * vol; } return mono(s); };

// event-level effects captured from the scripts, e.g. ['hp', 90]
function applyFx(out, fx) {
  if (!fx || !fx.length) return out;
  const f = x => { let y = x; for (const [k, a, b] of fx) { if (k === 'hp') y = hp(y, a, b || 2); else if (k === 'lp') y = lp(y, a, b || 2); else if (k === 'bp') y = bp(y, a, b); } return y; };
  return { L: f(out.L), R: out.R ? f(out.R) : null };
}

// what the library and the keys panel know about each instrument
const CATALOG = {
  epiano: { label: 'Electric piano', cat: 'Keys', tonal: true, def: { dur: 1.9, vol: 0.05, vel: 0.6 }, hpf: 170 },
  piano: { label: 'Dark piano', cat: 'Keys', tonal: true, def: { dur: 1.6, vol: 0.3 }, hpf: 120 },
  rhodes: { label: 'Bell', cat: 'Keys', tonal: true, def: { dur: 1.6, vel: 0.05 }, hpf: 300 },
  pad: { label: 'Saw pad', cat: 'Pads', tonal: true, def: { dur: 3.9, vol: 0.03, attack: 0.5 }, hpf: 260 },
  pad_bend: { label: 'Bending pad', cat: 'Pads', tonal: true, def: { dur: 3, vol: 0.05, semis_up: 7 }, hpf: 260 },
  softlead: { label: 'Soft lead', cat: 'Lead', tonal: true, def: { dur: 1.2, vol: 0.12 }, hpf: 200 },
  gtr_note: { label: 'Swell guitar', cat: 'Guitar', tonal: true, def: { dur: 1.6, vol: 0.05, attack: 0.22, drive: null }, hpf: 250 },
  chord: { label: 'Power chord guitar', cat: 'Guitar', tonal: true, chord: true, def: { dur: 1.2, hold: 0.6, strum: 0.012, drive: 3.5 }, hpf: 120 },
  eight08: { label: '808', cat: 'Bass', tonal: true, def: { dur: 1.9, glide_from: null, drive: 2.2, vol: 0.26, fall: false }, lpf: 300 },
  slide808: { label: 'Sliding 808', cat: 'Bass', tonal: true, def: { dur: 1.9, glide: 0.4, drive: 2.6, vol: 0.22 }, lpf: 300 },
  log_drum: { label: 'Log drum', cat: 'Bass', tonal: true, def: { dur: 0.5, glide_from: null, vol: 0.3 }, lpf: 2600 },
  kick: { label: 'Kick', cat: 'Drums', def: { hard: false } }, soft_kick: { label: 'Soft kick', cat: 'Drums', def: { vol: 0.55 } },
  snare: { label: 'Snare', cat: 'Drums', def: { vol: 0.7, hard: false } }, clap: { label: 'Clap', cat: 'Drums', def: { vol: 0.75 } },
  rim: { label: 'Rimshot', cat: 'Drums', def: { vol: 0.9 } }, hat: { label: 'Hi-hat', cat: 'Drums', def: { vol: 0.45 } },
  open_hat: { label: 'Open hat', cat: 'Drums', def: { vol: 0.6 } }, shaker: { label: 'Shaker', cat: 'Drums', def: { vol: 1 } },
  conga: { label: 'Conga', cat: 'Drums', tonal: true, def: { vol: 0.9 } },
  crash: { label: 'Crash', cat: 'FX', def: { vol: 0.35, dur: 3.5, reverse: false } }, impact: { label: 'Impact', cat: 'FX', def: {} },
  sub_boom: { label: 'Sub boom', cat: 'FX', def: {} }, riser: { label: 'Noise riser', cat: 'FX', def: { sec: 2, vol: 0.1 } },
  crackle: { label: 'Vinyl crackle', cat: 'FX', def: { dur: 4, vol: 0.006 } },
};
const NOISY = new Set(['kick', 'clap', 'snare', 'rim', 'hat', 'open_hat', 'shaker', 'conga', 'crash', 'impact', 'riser', 'crackle', 'log_drum']);

function render(inst, args, fx) {
  const fn = I[inst]; if (!fn) throw new Error('unknown instrument ' + inst);
  return applyFx(fn(Object.assign({}, args)), fx);
}
const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const noteName = m => NAMES[((Math.round(m) % 12) + 12) % 12] + (Math.floor(Math.round(m) / 12) - 1);
const parseNote = s => { const mm = /^([A-Ga-g])([#b]?)(-?\d)$/.exec(String(s).trim()); if (!mm) return null;
  let k = NAMES.indexOf(mm[1].toUpperCase()); if (mm[2] === '#') k++; if (mm[2] === 'b') k--; return 12 * (parseInt(mm[3]) + 1) + k; };

window.DSP = { SR, render, CATALOG, NOISY, noteName, parseNote, nf, lp, hp, noise, setSeed: s => { seed = s >>> 0; } };
})();
