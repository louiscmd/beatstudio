// Beat Studio audio engine: builds each lane's chain (filters, automation, sends), schedules notes, plays, loops, exports.
(function () {
const D = window.DSP;
const SRATE = 44100;
const QDB = { 2: [-3.0103], 4: [-5.3329, 2.3226] };          // Butterworth sections, Q in dB for Web Audio

function valueAt(pts, x) {
  if (!pts || !pts.length) return 1;
  if (x <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) if (pts[i][0] >= x) { const [x0, y0] = pts[i - 1], [x1, y1] = pts[i]; return y0 + (y1 - y0) * (x - x0) / Math.max(x1 - x0, 1e-9); }
  return pts[pts.length - 1][1];
}
// schedule a curve (points in bars) on an AudioParam starting at bar `from`, which plays at context time t0
function applyCurve(param, pts, from, t0, bs, mul = 1, fn = v => v) {
  param.setValueAtTime(fn(valueAt(pts, from)) * mul, t0);
  if (!pts) return;
  for (const [x, v] of pts) if (x > from) param.linearRampToValueAtTime(fn(v) * mul, t0 + (x - from) * bs);
}
function filterChain(ctx, type, f, order) {
  const qs = QDB[order] || QDB[2]; const nodes = qs.map(q => { const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; return b; });
  for (let i = 1; i < nodes.length; i++) nodes[i - 1].connect(nodes[i]);
  return { inp: nodes[0], out: nodes[nodes.length - 1] };
}
function openFilter(ctx, pts, cg, from, t0, bs) {
  const inp = ctx.createGain(), out = ctx.createGain();
  const a = filterChain(ctx, 'lowpass', 500, 2), a2 = filterChain(ctx, 'lowpass', 500, 2), b = filterChain(ctx, 'lowpass', 9000, 2), b2 = filterChain(ctx, 'lowpass', 9000, 2);
  a.out.connect(a2.inp); b.out.connect(b2.inp);
  const gA = ctx.createGain(), gB = ctx.createGain();
  inp.connect(a.inp); a2.out.connect(gA); gA.connect(out); inp.connect(b.inp); b2.out.connect(gB); gB.connect(out);
  applyCurve(gA.gain, pts, from, t0, bs, cg, v => 1 - v); applyCurve(gB.gain, pts, from, t0, bs, 1, v => v);
  return { inp, out };
}
const irCache = {};
function makeIR(sec) {
  if (irCache[sec]) return irCache[sec];
  const n = Math.floor(sec * SRATE), chans = [];
  for (let c = 0; c < 2; c++) {
    const x = D.noise(n); for (let i = 0; i < n; i++) x[i] *= Math.exp(-i / SRATE * 6.9 / sec);
    const y = D.lp(x, 5000, 2); for (let i = 0; i < Math.floor(0.015 * SRATE); i++) y[i] = 0;
    let e = 0; for (let i = 0; i < n; i++) e += y[i] * y[i]; const k = 1 / Math.sqrt(e || 1); for (let i = 0; i < n; i++) y[i] *= k; chans.push(y);
  }
  const b = new AudioBuffer({ length: n, numberOfChannels: 2, sampleRate: SRATE }); b.copyToChannel(chans[0], 0); b.copyToChannel(chans[1], 1);
  return (irCache[sec] = b);
}
function tanhCurve(k) { const n = 4096, c = new Float32Array(n); for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; c[i] = Math.tanh(k * x * 4); } return c; }

class Engine {
  constructor() { this.ctx = null; this.cache = new Map(); this.clips = {}; this.G = null; this.playing = false; this.sources = new Set(); this.loop = null; this.onEnd = null; }
  ensureCtx() {
    if (!this.ctx) { try { this.ctx = new AudioContext({ latencyHint: 'interactive', sampleRate: SRATE }); } catch (e) { this.ctx = new AudioContext(); } }
    if (this.ctx.state === 'suspended') this.ctx.resume();
    return this.ctx;
  }
  async loadClips(P, base) {
    for (const [h, path] of Object.entries(P.clips || {})) {
      if (this.clips[h]) continue;
      const ab = await (await fetch(base + path)).arrayBuffer();
      const tmp = new OfflineAudioContext(1, 1, SRATE); const buf = await tmp.decodeAudioData(ab);
      this.clips[h] = { L: buf, R: null };
    }
  }
  key(ev, variant) { return ev.clip ? 'clip:' + ev.clip : ev.i + '|' + JSON.stringify(ev.a) + '|' + JSON.stringify(ev.fx || []) + '|' + (D.NOISY.has(ev.i) ? variant : 0); }
  buffers(ev, variant) {
    if (ev.clip) return this.clips[ev.clip] || null;
    const k = this.key(ev, variant); let b = this.cache.get(k); if (b) return b;
    const out = D.render(ev.i, ev.a, ev.fx);
    const mk = x => { const a = new AudioBuffer({ length: Math.max(1, x.length), numberOfChannels: 1, sampleRate: SRATE }); a.copyToChannel(x, 0); return a; };
    b = { L: mk(out.L), R: out.R ? mk(out.R) : null }; this.cache.set(k, b); return b;
  }
  async prepare(P, onProgress) {
    const evs = []; P.lanes.forEach(l => l.events.forEach((e, i) => evs.push([e, i % 3])));
    let last = performance.now();
    for (let i = 0; i < evs.length; i++) {
      this.buffers(evs[i][0], evs[i][1]);
      if (performance.now() - last > 30) { onProgress && onProgress(i / evs.length); await new Promise(r => setTimeout(r, 0)); last = performance.now(); }
    }
    onProgress && onProgress(1);
  }
  // ---- graph ----
  build(ctx, P, from, t0, state) {
    const bs = P.barSec, G = { lanes: {}, rev: {}, nodes: [], lfos: [] };
    const sum = ctx.createGain(); let node = sum;
    if (P.master.tanh) { const pre = ctx.createGain(); pre.gain.value = 0.25; const sh = ctx.createWaveShaper(); sh.curve = tanhCurve(P.master.tanh); sh.oversample = '2x'; node.connect(pre); pre.connect(sh); node = sh; }
    const mg = ctx.createGain(); node.connect(mg);
    const fo = ctx.createGain(); mg.connect(fo);
    const end = P.bars * bs, fa = P.master.fadeAfter ?? 0, fl = P.master.fadeLen ?? 0;
    fo.gain.setValueAtTime(1, t0);
    if (fl > 0) { const fs = end + fa - from * bs; if (fs + fl > 0) { fo.gain.setValueAtTime(1, t0 + Math.max(0, fs)); fo.gain.linearRampToValueAtTime(0.0001, t0 + fs + fl); } }
    mg.gain.value = (P.master.gain || 1) * (state.masterVol ?? 1);
    const lim = ctx.createDynamicsCompressor(); lim.threshold.value = -1.5; lim.knee.value = 0; lim.ratio.value = 20; lim.attack.value = 0.001; lim.release.value = 0.06;
    fo.connect(lim); lim.connect(ctx.destination);
    G.master = mg; G.sum = sum;
    if (ctx.createAnalyser && !(ctx instanceof OfflineAudioContext)) { G.an = ctx.createAnalyser(); G.an.fftSize = 1024; lim.connect(G.an); }
    // reverbs
    for (const r of P.reverbs || []) {
      const inp = ctx.createGain(), cv = ctx.createConvolver(); cv.normalize = false; cv.buffer = makeIR(r.seconds || 2.6);
      inp.connect(cv); let n2 = cv;
      if (r.open) { const f = openFilter(ctx, P.curves[r.open.curve], r.open.cg ?? 1.3, from, t0, bs); n2.connect(f.inp); n2 = f.out; }
      for (const c of r.gainCurves || []) { const g = ctx.createGain(); applyCurve(g.gain, P.curves[c], from, t0, bs); n2.connect(g); n2 = g; }
      const out = ctx.createGain(); out.gain.value = r.g ?? 1; n2.connect(out); out.connect(sum); G.rev[r.id] = inp;
    }
    const firstRev = (P.reverbs && P.reverbs[0]) ? P.reverbs[0].id : null;
    const anySolo = P.lanes.some(l => state.solo && state.solo[l.id]);
    for (const L of P.lanes) {
      const ch = L.chain || {}, prm = L.params || {};
      const inL = ctx.createGain(), inR = ctx.createGain(), mer = ctx.createChannelMerger(2);
      inL.connect(mer, 0, 0); inR.connect(mer, 0, 1); let n = mer;
      if (ch.open) { const f = openFilter(ctx, P.curves[ch.open.curve], ch.open.cg ?? 1.3, from, t0, bs); n.connect(f.inp); n = f.out; }
      if (ch.hp) { const f = filterChain(ctx, 'highpass', ch.hp[0], ch.hp[1]); n.connect(f.inp); n = f.out; }
      if (ch.lp) { const f = filterChain(ctx, 'lowpass', ch.lp[0], ch.lp[1]); n.connect(f.inp); n = f.out; }
      const br = prm.brightness ?? 1;
      if (br < 0.995) { const f = filterChain(ctx, 'lowpass', 200 * Math.pow(100, br), 2); n.connect(f.inp); n = f.out; }
      if (ch.flanger) {
        const fl = ch.flanger, d = ctx.createDelay(0.05), lfo = ctx.createOscillator(), dep = ctx.createGain(), wet = ctx.createGain(), mix = ctx.createGain();
        d.delayTime.value = fl.lo + (fl.hi - fl.lo) * 0.5; lfo.frequency.value = fl.rate; dep.gain.value = (fl.hi - fl.lo) * 0.5;
        lfo.connect(dep); dep.connect(d.delayTime); lfo.start(t0); G.lfos.push(lfo);
        wet.gain.value = fl.mix; n.connect(mix); n.connect(d); d.connect(wet); wet.connect(mix); n = mix;
      }
      for (const c of ch.gainCurves || []) { const g = ctx.createGain(); applyCurve(g.gain, P.curves[c], from, t0, bs); n.connect(g); n = g; }
      const lv = ctx.createGain(); this.applyLevels(lv.gain, L.levels, P, from, t0); n.connect(lv); n = lv;
      const vol = ctx.createGain();
      const audible = !(state.mute && state.mute[L.id]) && (!anySolo || (state.solo && state.solo[L.id]));
      vol.gain.value = (ch.gain ?? 1) * (prm.volume ?? 1) * (audible ? 1 : 0);
      n.connect(vol);
      const sp = ctx.createChannelSplitter(2), om = ctx.createChannelMerger(2), gl = ctx.createGain(), gr = ctx.createGain();
      gl.gain.value = ch.gL ?? 1; gr.gain.value = ch.gR ?? 1;
      vol.connect(sp); sp.connect(gl, 0); sp.connect(gr, 1); gl.connect(om, 0, 0);
      if (ch.haas) { const hd = ctx.createDelay(0.05); hd.delayTime.value = ch.haas / 1000; gr.connect(hd); hd.connect(om, 0, 1); } else gr.connect(om, 0, 1);
      if (ch.echo) {
        const dq = ch.echo.steps * bs / 16, d1 = ctx.createDelay(2), d2 = ctx.createDelay(2), e1 = ctx.createGain(), e2 = ctx.createGain();
        d1.delayTime.value = dq; d2.delayTime.value = 2 * dq; e1.gain.value = ch.echo.g1; e2.gain.value = ch.echo.g2;
        sp.connect(d1, 1); d1.connect(e1); e1.connect(om, 0, 0); sp.connect(d2, 0); d2.connect(e2); e2.connect(om, 0, 1);
      }
      om.connect(sum);
      const sendGain = {};
      for (const [grp, lvl] of Object.entries(ch.send || {})) { if (!G.rev[grp]) continue; const s = ctx.createGain(); s.gain.value = lvl * (prm.reverb ?? 1); vol.connect(s); s.connect(G.rev[grp]); }
      const evSend = grp => {
        const id = grp || ch.sendGroup || firstRev; if (!G.rev[id]) return null;
        if (!sendGain[id]) { const s = ctx.createGain(); s.gain.value = (prm.reverb ?? 1) * (audible ? 1 : 0) * (ch.gain ?? 1) * (prm.volume ?? 1);
          const sl = ctx.createGain(); this.applyLevels(sl.gain, L.levels, P, from, t0); s.connect(sl); sl.connect(G.rev[id]); sendGain[id] = s; }
        return sendGain[id];
      };
      G.lanes[L.id] = { inL, inR, vol, evSend, sendGain, base: (ch.gain ?? 1) * (prm.volume ?? 1) };
    }
    return G;
  }
  applyLevels(param, levels, P, from, t0) {
    param.setValueAtTime(1, t0);
    if (!levels) return;
    const bs = P.barSec; let prev = levels[Math.floor(from)] ?? 1; param.setValueAtTime(prev, t0);
    for (let b = Math.floor(from) + 1; b <= P.bars + 2; b++) {
      const v = levels[b] ?? 1; if (v === prev) continue;
      const t = t0 + (b - from) * bs; param.setValueAtTime(prev, Math.max(t0, t - 0.015)); param.linearRampToValueAtTime(v, Math.max(t0, t)); prev = v;
    }
  }
  plays(P) {
    // flat, time-sorted list of every sound to start: {time, lane, ev, p, variant}
    const out = [];
    P.lanes.forEach(L => L.events.forEach((ev, i) => { for (const p of ev.p) out.push({ time: (ev.t + p[0]) * P.barSec, lane: L.id, ev, p, variant: i % 3 }); }));
    out.sort((a, b) => a.time - b.time); return out;
  }
  startPlay(ctx, G, it, when, offset) {
    const bufs = this.buffers(it.ev, it.variant); if (!bufs) return null;
    const [, src, dst, gain] = it.p; const buf = src === 'R' && bufs.R ? bufs.R : bufs.L;
    if (offset >= buf.duration) return null;
    const lane = G.lanes[it.lane]; if (!lane) return null;
    const s = ctx.createBufferSource(); s.buffer = buf; const g = ctx.createGain(); g.gain.value = gain; s.connect(g);
    if (dst === 'L') g.connect(lane.inL); else if (dst === 'R') g.connect(lane.inR);
    else if (dst === 'B' || dst === 'M') { g.connect(lane.inL); g.connect(lane.inR); }
    else if (dst[0] === 'S') { const sg = lane.evSend(dst.split(':')[1]); if (!sg) return null; g.connect(sg); }
    s.start(when, offset); return s;
  }
  // ---- transport ----
  play(P, fromBar, state) {
    const ctx = this.ensureCtx(); this.stop(true);
    const t0 = ctx.currentTime + 0.08; this.P = P; this.state = state;
    this.G = this.build(ctx, P, fromBar, t0, state); this.t0 = t0; this.from = fromBar; this.playing = true;
    this.queue = this.plays(P); const fromSec = fromBar * P.barSec;
    this.qi = 0;
    // sounds that already started before the playhead but still ring
    for (; this.qi < this.queue.length && this.queue[this.qi].time < fromSec; this.qi++) {
      const it = this.queue[this.qi], b = this.buffers(it.ev, it.variant), dur = b ? b.L.duration : 0;
      if (it.time + dur > fromSec) { const s = this.startPlay(ctx, this.G, it, t0, fromSec - it.time); if (s) this.track(s); }
    }
    this.timer = setInterval(() => this.pump(), 25); this.pump();
  }
  track(s) { this.sources.add(s); s.onended = () => this.sources.delete(s); }
  pump() {
    if (!this.playing) return;
    const ctx = this.ctx, P = this.P, now = ctx.currentTime, pos = this.position();
    const horizon = (now - this.t0) + this.from * P.barSec + 0.3;
    while (this.qi < this.queue.length && this.queue[this.qi].time < horizon) {
      const it = this.queue[this.qi++], when = this.t0 + it.time - this.from * P.barSec;
      if (this.loop && it.time >= this.loop[1] * P.barSec) continue;
      const s = this.startPlay(ctx, this.G, it, Math.max(when, now), Math.max(0, now - when)); if (s) this.track(s);
    }
    if (this.loop && pos >= this.loop[1]) { this.play(P, this.loop[0], this.state); return; }
    if (pos >= P.bars + 1.5) { this.stop(); this.onEnd && this.onEnd(); }
  }
  position() { if (!this.playing) return this.from || 0; return this.from + Math.max(0, this.ctx.currentTime - this.t0) / this.P.barSec; }
  stop(keepPos) {
    if (this.timer) clearInterval(this.timer); this.timer = null;
    const pos = this.playing ? this.position() : this.from;
    for (const s of this.sources) { try { s.stop(); } catch (e) { /* already stopped */ } }
    this.sources.clear();
    if (this.G) { try { this.G.master.gain.setTargetAtTime(0, this.ctx.currentTime, 0.01); } catch (e) { /* */ }
      const G = this.G; setTimeout(() => { try { G.sum.disconnect(); G.lfos.forEach(l => l.stop()); } catch (e) { /* */ } }, 120); }
    this.G = null; this.playing = false; if (!keepPos) this.from = pos;
  }
  setLaneGain(P, state) {
    if (!this.G) return; const anySolo = P.lanes.some(l => state.solo[l.id]);
    for (const L of P.lanes) {
      const g = this.G.lanes[L.id]; if (!g) continue;
      const audible = !state.mute[L.id] && (!anySolo || state.solo[L.id]), v = (L.chain.gain ?? 1) * (L.params.volume ?? 1) * (audible ? 1 : 0);
      g.vol.gain.setTargetAtTime(v, this.ctx.currentTime, 0.015);
      for (const s of Object.values(g.sendGain)) s.gain.setTargetAtTime((L.params.reverb ?? 1) * v, this.ctx.currentTime, 0.015);
    }
  }
  level() { if (!this.G || !this.G.an) return 0; const a = new Float32Array(this.G.an.fftSize); this.G.an.getFloatTimeDomainData(a); let m = 0; for (const v of a) m = Math.max(m, Math.abs(v)); return m; }
  preview(inst, args, gain = 1) {
    const ctx = this.ensureCtx(); const out = D.render(inst, args, null);
    const b = new AudioBuffer({ length: out.L.length, numberOfChannels: 2, sampleRate: SRATE }); b.copyToChannel(out.L, 0); b.copyToChannel(out.R || out.L, 1);
    if (!this.pv) { this.pv = ctx.createGain(); const lim = ctx.createDynamicsCompressor(); lim.threshold.value = -3; lim.ratio.value = 12; this.pv.connect(lim); lim.connect(ctx.destination); }
    let pk = 1e-6; for (const ch of [out.L, out.R || out.L]) for (let i = 0; i < ch.length; i++) { const v = Math.abs(ch[i]); if (v > pk) pk = v; }
    if (this.lastPv) { try { this.lastPv.g.gain.setTargetAtTime(0, ctx.currentTime, 0.04); this.lastPv.s.stop(ctx.currentTime + 0.3); } catch (e) { /* */ } }
    const s = ctx.createBufferSource(); s.buffer = b; const g = ctx.createGain(); g.gain.value = gain * Math.min(40, 0.5 / pk); s.connect(g); g.connect(this.pv); s.start();
    this.lastPv = { s, g };
  }
  // offline render; sounds are created just ahead of the render position (like live playback) so the graph stays small
  async render(P, state, fromBar = 0, toBar = null, onProgress = null) {
    const bs = P.barSec, to = toBar ?? P.bars, tail = toBar == null ? (P.master.tail ?? 3) : 0, total = (to - fromBar) * bs + tail, len = Math.ceil(total * SRATE);
    const off = new OfflineAudioContext(2, len, SRATE), G = this.build(off, P, fromBar, 0, state);
    const fromSec = fromBar * bs, toSec = to * bs + tail, list = this.plays(P), CH = 2;
    let qi = 0;
    const feed = upto => {
      for (; qi < list.length && list[qi].time < Math.min(upto, toSec); qi++) {
        const it = list[qi], b = this.buffers(it.ev, it.variant); if (!b) continue;
        if (it.time + b.L.duration < fromSec) continue;
        this.startPlay(off, G, it, Math.max(0, it.time - fromSec), Math.max(0, fromSec - it.time));
      }
    };
    feed(fromSec + CH * 1.5);
    for (let t = CH; t < total - 0.05; t += CH) {
      const at = Math.round(t * SRATE / 128) * 128 / SRATE;
      off.suspend(at).then(() => { feed(fromSec + at + CH * 1.5); onProgress && onProgress(at / total); off.resume(); });
    }
    const out = await off.startRendering(); onProgress && onProgress(1); return out;
  }
  // 16-bit WAV; norm=true keeps the peak at -1 dBFS, stems keep their real level so they line up when summed
  static wav(buf, norm = true) {
    const n = buf.length, ch = buf.numberOfChannels, data = new DataView(new ArrayBuffer(44 + n * ch * 2)), c = [];
    for (let k = 0; k < ch; k++) c.push(buf.getChannelData(k));
    let pk = 0; for (const a of c) for (let i = 0; i < n; i++) pk = Math.max(pk, Math.abs(a[i]));
    const g = norm && pk > 0.891 ? 0.891 / pk : 1;
    const w = (o, s) => { for (let i = 0; i < s.length; i++) data.setUint8(o + i, s.charCodeAt(i)); };
    w(0, 'RIFF'); data.setUint32(4, 36 + n * ch * 2, true); w(8, 'WAVEfmt '); data.setUint32(16, 16, true); data.setUint16(20, 1, true); data.setUint16(22, ch, true);
    data.setUint32(24, buf.sampleRate, true); data.setUint32(28, buf.sampleRate * ch * 2, true); data.setUint16(32, ch * 2, true); data.setUint16(34, 16, true); w(36, 'data'); data.setUint32(40, n * ch * 2, true);
    let o = 44; for (let i = 0; i < n; i++) for (let k = 0; k < ch; k++) { const v = Math.max(-1, Math.min(1, c[k][i] * g)); data.setInt16(o, v * 32767, true); o += 2; }
    return new Blob([data.buffer], { type: 'audio/wav' });
  }
}
window.Engine = Engine; window.curveValueAt = valueAt;
})();
