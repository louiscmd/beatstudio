// Claude Beat Studio: core state, editing with undo, transport, top bar, shared helpers.
(function () {
const D = window.DSP;
const $ = s => document.querySelector(s);
const App = window.App = {
  D, $, E: new Engine(),
  S: {
    pid: null, P: null, index: [],
    sel: { sec: null, range: null, lane: null },
    mute: {}, solo: {}, loop: false, ab: false,
    ppb: 12, act: {}, undo: [], redo: [], tx: null,
    changes: [], highlight: null, playing: false, booted: false,
  },
};
const S = App.S;

// ---------- small helpers ----------
App.esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
App.h = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else if (k === 'style') n.style.cssText = v;
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) n.append(c.nodeType ? c : document.createTextNode(String(c)));
  return n;
};
const FLAT_NAMES = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];
App.flats = () => { const k = String(S.P && S.P.key || '').trim(), m = /^([A-G][b#]?)/.exec(k); if (!m) return false; const root = m[1]; if (root.includes('b')) return true; if (root.includes('#')) return false; return /minor|dorian/i.test(k) ? ['D', 'G', 'C', 'F'].includes(root) : root === 'F'; };
App.noteName = m => { m = Math.round(m); return App.flats() ? FLAT_NAMES[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1) : D.noteName(m).replace('#', '♯'); };
App.cat = i => D.CATALOG[i] || { label: i === 'clip' ? 'Audio clip' : i, cat: 'FX' };
App.tonal = i => !!(D.CATALOG[i] && D.CATALOG[i].tonal) && i !== 'conga';
App.instLabel = i => App.cat(i).label;
// bars are 0-based floats inside; people see bar.beat starting at 1.1
App.barBeat = t => { const b = Math.floor(t + 1e-6), beat = (t - b) * 4; const bi = Math.floor(beat + 1e-6), frac = beat - bi;
  return `${b + 1}.${bi + 1}` + (frac > 0.01 ? `${frac >= 0.49 && frac <= 0.51 ? '+' : '.' + Math.round(frac * 4 + 1)}` : ''); };
App.barsTxt = (a, b) => (b - a <= 1.001 ? `bar ${Math.floor(a) + 1}` : `bars ${Math.floor(a) + 1}-${Math.ceil(b)}`);
App.fmtTime = s => { s = Math.max(0, s); const m = Math.floor(s / 60); return m + ':' + String(Math.floor(s % 60)).padStart(2, '0'); };
App.lane = id => S.P && S.P.lanes.find(l => l.id === id);
App.secAt = bar => S.P.sections.findIndex(s => bar >= s.start && bar < s.end);
App.pitches = e => (e.a && e.a.notes) ? e.a.notes : (e.a && e.a.m != null ? [e.a.m] : []);
App.laneTonal = L => L.events.some(e => App.tonal(e.i)) || (!L.events.length && App.tonal(L.inst));
App.debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

App.toast = (msg, ms = 2600) => { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(App._tt); App._tt = setTimeout(() => { t.hidden = true; }, ms); };
App.loading = (title, frac, sub) => {
  const l = $('#loading'); if (title == null) { l.classList.add('hide'); return; }
  l.classList.remove('hide'); $('#ldTitle').textContent = title; $('#ldFill').style.width = Math.round((frac || 0) * 100) + '%'; $('#ldSub').textContent = sub || '';
};

// popover and menu near an element
App.closePop = () => { $('#pop').hidden = true; $('#pop').replaceChildren(); App._popFor = null; };
App.pop = (anchor, node, key) => {
  const p = $('#pop'); p.replaceChildren(node); p.hidden = false; App._popFor = key;
  const r = anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : anchor, w = 360, H = innerHeight;
  let x = r.left, y = r.bottom + 6; if (x + w > innerWidth - 8) x = innerWidth - w - 8; if (x < 8) x = 8;
  p.style.left = x + 'px'; p.style.top = '0px'; const ph = p.offsetHeight;
  if (y + ph > H - 8) y = Math.max(8, r.top - ph - 6); p.style.top = y + 'px';
};
App.menu = (anchor, items) => {
  const m = $('#menu'); m.replaceChildren(...items.map(it => it.note ? App.h('div', { class: 'note', text: it.note })
    : App.h('button', { class: it.danger ? 'danger' : '', text: it.label, disabled: it.disabled, onclick: () => { m.hidden = true; it.fn(); } })));
  m.hidden = false; const r = anchor.getBoundingClientRect();
  m.style.left = Math.min(r.left, innerWidth - m.offsetWidth - 8) + 'px'; m.style.top = (r.bottom + 4) + 'px';
};
document.addEventListener('mousedown', e => {
  if (!$('#pop').hidden && !e.target.closest('#pop') && !e.target.closest('[data-pop]')) App.closePop();
  if (!$('#menu').hidden && !e.target.closest('#menu') && !e.target.closest('[data-menu]')) $('#menu').hidden = true;
});

// ---------- lane activity: what plays where, for blocks, arrows and Claude's overview ----------
const RES = 4;
App.activity = L => {
  const P = S.P, n = P.bars * RES, v = new Float32Array(n), bs = P.barSec;
  for (const e of L.events) {
    const a = e.a || {}, ton = App.tonal(e.i);
    const amp = e.clip ? 0.5 : Math.min(1.5, Math.max(0.02, a.vol ?? a.vel ?? 0.5));
    const len = e.clip ? 1 : ton ? Math.max(0.25, Math.min(6, (a.dur ?? 0.5) / bs)) : 0.25;
    for (const p of e.p) {
      if (String(p[2])[0] === 'S') continue;
      const st = (e.t + p[0]) * RES, en = st + len * RES, g = amp * p[3];
      for (let k = Math.max(0, Math.floor(st)); k < Math.min(n, Math.ceil(en)); k++) v[k] += g * (ton ? Math.exp(-(k - st) / (RES * 3)) : 1);
    }
  }
  const ch = L.chain || {};
  for (let k = 0; k < n; k++) {
    const bar = (k + 0.5) / RES; let m = 1;
    for (const c of ch.gainCurves || []) m *= curveValueAt(P.curves[c], bar);
    if (ch.open) m *= 0.3 + 0.7 * curveValueAt(P.curves[ch.open.curve], bar);
    if (L.levels) m *= L.levels[Math.floor(bar)] ?? 1;
    v[k] *= m;
  }
  const nz = Array.from(v).filter(x => x > 1e-6).sort((a, b) => a - b), ref = nz.length ? nz[Math.floor(nz.length * 0.95)] : 1;
  for (let k = 0; k < n; k++) v[k] = Math.min(1, Math.sqrt(v[k] / (ref || 1)));
  const perBar = new Float32Array(P.bars); for (let b = 0; b < P.bars; b++) { let mx = 0; for (let j = 0; j < RES; j++) mx = Math.max(mx, v[b * RES + j]); perBar[b] = mx; }
  // blocks: runs of bars where the lane sounds, small gaps merged
  const on = Array.from(perBar, x => x > 0.07), blocks = [];
  for (let b = 0; b < P.bars; b++) {
    if (!on[b]) continue; let e = b; while (e + 1 < P.bars && (on[e + 1] || (on[e + 2] && e + 2 < P.bars && !on[e + 1] && false))) e++;
    const last = blocks[blocks.length - 1];
    if (last && b - last.end <= 1) last.end = e + 1; else blocks.push({ start: b, end: e + 1 }); b = e;
  }
  for (const B of blocks) {
    const vals = Array.from(perBar.slice(B.start, B.end)), pk = Math.max(...vals), len = vals.length;
    const head = vals.slice(0, Math.min(3, len)), tail = vals.slice(-Math.min(3, len));
    B.peak = pk;
    B.inArrow = len >= 3 && head[0] < 0.55 * pk && head[head.length - 1] > head[0] * 1.25 ? 'build' : 'enter';
    B.outArrow = len >= 3 && tail[tail.length - 1] < 0.55 * pk && tail[0] > tail[tail.length - 1] * 1.25 ? 'fade' : 'exit';
    if (B.inArrow === 'build') { let k = 0; while (k + 1 < len && vals[k + 1] >= vals[k] * 0.98 && vals[k] < 0.9 * pk) k++; B.buildTo = B.start + k + 1; }
    if (B.outArrow === 'fade') { let k = len - 1; while (k - 1 >= 0 && vals[k - 1] >= vals[k] * 0.98 && vals[k] < 0.9 * pk) k--; B.fadeFrom = B.start + k; }
  }
  return { v, perBar, blocks };
};
App.recalc = ids => { for (const L of S.P.lanes) if (!ids || ids.includes(L.id) || !S.act[L.id]) S.act[L.id] = App.activity(L); };
App.placements = L => {
  const A = S.act[L.id] || App.activity(L), out = [];
  for (const B of A.blocks) {
    const secs = S.P.sections.filter(s => s.start < B.end && s.end > B.start).map(s => s.name);
    out.push({ start: B.start, end: B.end, secs, inArrow: B.inArrow, outArrow: B.outArrow, buildTo: B.buildTo, fadeFrom: B.fadeFrom });
  }
  return out;
};

// ---------- editing with undo ----------
// every change runs in a transaction: lanes are copied before they change, so undo just restores the old objects
const snap = () => ({ lanes: S.P.lanes.slice(), sections: JSON.parse(JSON.stringify(S.P.sections)), bpm: S.P.bpm, barSec: S.P.barSec });
App.begin = label => { if (!S.tx) S.tx = { label, snap: snap(), touched: new Set(), meta: false, bpm: false }; return S.tx; };
App.w = id => { // writable lane
  const tx = S.tx; if (!tx) throw new Error('no transaction');
  const i = S.P.lanes.findIndex(l => l.id === id); if (i < 0) return null;
  if (!tx.touched.has(id)) { S.P.lanes[i] = structuredClone(S.P.lanes[i]); tx.touched.add(id); }
  return S.P.lanes[i];
};
App.commit = async () => {
  const tx = S.tx; S.tx = null; if (!tx) return false;
  const laneSetChanged = tx.snap.lanes.length !== S.P.lanes.length || tx.snap.lanes.some((l, i) => S.P.lanes[i] !== l);
  if (!laneSetChanged && !tx.meta && !tx.bpm) return false;
  S.undo.push({ label: tx.label, snap: tx.snap }); if (S.undo.length > 80) { S.undo.shift(); S.changes.forEach(c => { c.step--; }); } S.redo = [];
  S.changes = S.changes.filter(c => !c.undone);
  await App.changed([...tx.touched], { bpm: tx.bpm, light: tx.light });
  return true;
};
App.edit = async (label, fn) => { if (S.tx) { App.toast('Claude is still editing. Wait a moment or press Stop.'); return false; } App.begin(label); try { await fn(); } catch (e) { S.tx = null; throw e; } return App.commit(); };
App.newId = () => 'n' + (S.P.nextId = (S.P.nextId || 1) + 1);
const restore = (from, to) => {
  to.push({ label: from[from.length - 1].label, snap: snap() });
  const { snap: s } = from.pop(), bpmChanged = s.bpm !== S.P.bpm;
  S.P.lanes = s.lanes; S.P.sections = s.sections; S.P.bpm = s.bpm; S.P.barSec = s.barSec;
  return bpmChanged;
};
const markUndone = () => { for (const c of S.changes) c.undone = c.step > S.undo.length; App.Changes.render(); };
App.undo = async () => { if (!S.undo.length || S.tx) return; const lbl = S.undo[S.undo.length - 1].label, b = restore(S.undo, S.redo); S.highlight = null; markUndone(); await App.changed(null, { bpm: b }); App.toast('Undid: ' + lbl); };
App.redo = async () => { if (!S.redo.length || S.tx) return; const lbl = S.redo[S.redo.length - 1].label, b = restore(S.redo, S.undo); markUndone(); await App.changed(null, { bpm: b }); App.toast('Redid: ' + lbl); };

// after any change: redraw, re-render the sounds that changed, keep playing from the same spot, save
App.changed = async (ids, opt = {}) => {
  App.recalc(ids && ids.length ? ids : null);
  if (ids && !ids.length) App.recalc(null);
  App.TL.render(); App.Notes.render(); App.Lib.renderUsed(); App.updateTop();
  App.Store.dirty();
  await App.refreshAudio(opt.bpm, opt.light);
};
App.refreshAudio = async (full, light) => {
  if (light) { App.E.setLaneGain(S.P, App.audioState()); return; }
  const wasPlaying = S.playing && !S.ab, pos = App.E.position();
  if (full) { App.E.stop(true); App.loading('Re-tuning the sounds to the new tempo', 0); await App.E.prepare(S.P, f => App.loading('Re-tuning the sounds to the new tempo', f)); App.loading(null); }
  else await App.E.prepare(S.P);
  if (wasPlaying) App.E.play(S.P, Math.min(pos, S.P.bars - 0.01), App.audioState()); else App.E.from = pos;
};

// ---------- transport ----------
App.audioState = () => ({ mute: S.mute, solo: S.solo });
App.loopRange = () => (S.loop && S.sel.range ? S.sel.range : null);
App.pos = () => {
  if (S.ab) { const a = $('#orig'); return a.currentTime / S.P.origBarSec; }
  return App.E.position();
};
App.play = async (from) => {
  const E = App.E; E.ensureCtx();
  let start = from ?? (E.from || 0);
  const lr = App.loopRange(); E.loop = lr;
  if (lr && (start < lr[0] || start >= lr[1])) start = lr[0];
  if (start >= S.P.bars) start = 0;
  if (S.ab) {
    const a = $('#orig'); if (!a.src.endsWith(S.P.original)) a.src = S.P.original;
    a.currentTime = start * S.P.origBarSec; try { await a.play(); } catch (e) { App.toast('The original could not play here'); return; }
  } else E.play(S.P, start, App.audioState());
  S.playing = true; App.updateTop();
};
App.pause = () => { if (S.ab) { const a = $('#orig'); App.E.from = a.currentTime / S.P.origBarSec; a.pause(); } else App.E.stop(); S.playing = false; App.updateTop(); };
App.stopAll = () => { const a = $('#orig'); a.pause(); App.E.stop(true); S.playing = false; App.E.from = S.sel.range ? S.sel.range[0] : 0; App.updateTop(); };
App.seek = bar => {
  bar = Math.max(0, Math.min(S.P.bars - 0.01, bar));
  if (S.playing) { if (S.ab) $('#orig').currentTime = bar * S.P.origBarSec; else App.E.play(S.P, bar, App.audioState()); }
  else App.E.from = bar;
  App.TL.playhead(bar);
};
App.toggleLoop = () => { S.loop = !S.loop; App.E.loop = App.loopRange(); if (S.loop && !S.sel.range) App.toast('Select a section to loop it'); App.updateTop(); App.TL.drawRuler(); };
App.setAB = on => {
  const was = S.playing, pos = App.pos(); if (was) App.pause();
  S.ab = on; App.E.from = pos; $('#playhead').classList.toggle('orig', on); App.updateTop();
  if (on && Math.abs(S.P.barSec - S.P.origBarSec) > 1e-6) App.toast('The tempo changed so the original runs at its old speed');
  if (was) App.play(pos);
};
App.setMuteSolo = (kind, id) => { const m = S[kind]; m[id] = !m[id]; App.E.setLaneGain(S.P, App.audioState()); App.TL.renderHeads(); };
// hear notes the way the beat plays them (lane's amp, filters, echo, reverb at that bar); falls back to the bare sound
App.audition = (laneId, evs, atBar) => {
  if (!S.P || !evs || !evs.length) return;
  App.E.ensureCtx();
  App.E.audition(S.P, laneId, evs, atBar ?? 0).catch(e => { console.warn(e); const e0 = evs[0]; App.preview(e0.i, e0.a, 1); });
};
App.preview = (inst, args, gain = 1) => {
  const a = Object.assign({}, D.CATALOG[inst]?.def || {}, args || {});
  if (a.dur != null) a.dur = Math.min(a.dur, 2.6); if (a.hold != null) a.hold = Math.min(a.hold, 1.6);
  if (inst === 'crackle') a.dur = 2;
  try { App.E.preview(inst, a, gain); } catch (e) { console.warn(e); }
};

// ---------- tempo ----------
App.setBpm = async bpm => {
  if (S.tx) { App.toast('Claude is still editing. Wait a moment or press Stop.'); App.updateTop(); return; }
  bpm = Math.round(Math.max(60, Math.min(180, bpm))); if (bpm === S.P.bpm) return;
  const r = S.P.bpm / bpm;
  App.begin('Tempo ' + S.P.bpm + ' → ' + bpm); S.tx.bpm = true;
  for (const L0 of S.P.lanes.slice()) { const L = App.w(L0.id);
    for (const e of L.events) { if (!e.a) continue; for (const k of ['dur', 'hold', 'glide', 'sec']) if (typeof e.a[k] === 'number') e.a[k] = +(e.a[k] * r).toFixed(4); } }
  S.P.bpm = bpm; S.P.barSec = 240 / bpm;
  await App.commit();
  App.addChange({ by: 'you', what: `Tempo set to ${bpm} BPM`, from: 0, to: S.P.bars, why: 'Changed in the top bar.', effect: 'Every note keeps its place in the bar. Sustains are stretched to match.' });
};

// ---------- changes log ----------
App.addChange = c => {
  c.id = c.id || ('c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)); c.at = Date.now(); c.step = S.tx ? S.undo.length + 1 : S.undo.length;
  if (c.by === 'you') { // merge quick manual edits on the same lane
    const last = S.changes[0];
    if (last && last.by === 'you' && last.lane === c.lane && last.kind === c.kind && c.kind && c.at - last.at < 4000) { last.what = c.what; last.from = Math.min(last.from, c.from); last.to = Math.max(last.to, c.to); last.at = c.at; App.Changes.render(); App.Store.dirty(); return last; }
  }
  S.changes.unshift(c); if (S.changes.length > 200) S.changes.length = 200;
  App.Changes.render(); App.Store.dirty(); return c;
};
App.Changes = {
  render() {
    const box = $('#tab-changes'); $('#chCount').textContent = S.changes.length || '';
    if (!S.changes.length) { box.replaceChildren(App.h('div', { class: 'empty', text: 'No changes yet. Everything Claude or you change shows up here with where it happens and why.' })); return; }
    box.replaceChildren(App.h('div', { class: 'chg-list' }, S.changes.map(c => App.Changes.card(c))));
    $('#chCount').textContent = S.changes.filter(c => !c.undone).length || '';
  },
  card(c) {
    const L = c.lane && App.lane(c.lane), h = App.h;
    return h('div', { class: 'chg' + (c.by === 'you' ? ' you' : '') + (c.undone ? ' undone' : '') },
      h('div', { class: 'h' }, h('span', { class: 'w', text: (c.undone ? '(undone) ' : '') + c.what }), h('span', { class: 'where', text: (L ? L.name + ' · ' : c.laneName ? c.laneName + ' · ' : '') + App.barsTxt(c.from, c.to) }),
        h('span', { class: 'by', text: (c.by === 'you' ? 'You' : 'Claude') + ' · ' + new Date(c.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) })),
      c.why ? h('div', { class: 'why' }, h('b', { text: 'Why: ' }), c.why) : null,
      c.effect ? h('div', { class: 'fx' }, h('b', { text: 'Effect: ' }), c.effect) : null,
      h('div', { class: 'acts' },
        h('button', { class: 'ghost small', text: '▶ Hear it', onclick: () => App.hear(c) }),
        h('button', { class: 'ghost small', text: 'Show', onclick: () => App.showChange(c) })));
  },
};
App.showChange = c => {
  const P = S.P; S.highlight = { ranges: [{ lane: c.lane, from: c.from, to: c.to }] };
  const si = P.sections.findIndex(s => s.start <= c.from && s.end >= Math.min(c.to, P.bars));
  if (si >= 0) App.selectSection(si, false); else App.setRange([Math.floor(c.from), Math.ceil(c.to)]);
  if (c.lane && App.lane(c.lane)) App.selectLane(c.lane);
  App.TL.render(); App.TL.scrollTo(c.from);
};
App.hear = c => { App.showChange(c); const a = Math.max(0, Math.floor(c.from) - 1); S.loop = false; App.updateTop(); App.play(a); };

// ---------- selection ----------
App.selectSection = (i, toggle = true) => {
  if (toggle && S.sel.sec === i) { S.sel.sec = null; S.sel.range = null; }
  else { S.sel.sec = i; const s = S.P.sections[i]; S.sel.range = [s.start, s.end]; }
  App.E.loop = App.loopRange(); App.selChanged();
};
App.setRange = r => { S.sel.sec = null; S.sel.range = r; App.E.loop = App.loopRange(); App.selChanged(); };
App.selectLane = id => { S.sel.lane = id; App.selChanged(); };
App.selChanged = () => { App.TL.drawSelection(); App.TL.renderHeads(); App.Notes.follow(); App.Claude.renderContext(); App.Lib.renderTarget(); };

// ---------- top bar ----------
App.updateTop = () => {
  if (!S.P) return;
  $('#playBtn').textContent = S.playing ? '❚❚' : '▶';
  $('#loopBtn').classList.toggle('on', S.loop); $('#abBtn').classList.toggle('on', S.ab);
  $('#undoBtn').disabled = !S.undo.length; $('#redoBtn').disabled = !S.redo.length;
  $('#undoBtn').title = S.undo.length ? 'Undo: ' + S.undo[S.undo.length - 1].label : 'Nothing to undo';
  $('#redoBtn').title = S.redo.length ? 'Redo: ' + S.redo[S.redo.length - 1].label : 'Nothing to redo';
  if (document.activeElement !== $('#bpmIn')) $('#bpmIn').value = S.P.bpm;
  $('#keyOut').textContent = S.P.key;
};
const tick = () => {
  if (S.P) {
    let pos = App.pos();
    if (S.ab && S.playing) { const lr = App.loopRange(), a = $('#orig'); if (lr && pos >= lr[1]) { a.currentTime = lr[0] * S.P.origBarSec; pos = lr[0]; } if (a.ended) { S.playing = false; App.updateTop(); } }
    App.TL.playhead(pos);
    const bar = Math.floor(pos), beat = Math.floor((pos - bar) * 4);
    $('#posBar').textContent = `${bar + 1}.${beat + 1}`; $('#posTime').textContent = App.fmtTime(pos * (S.ab ? S.P.origBarSec : S.P.barSec));
    const cv = $('#meter'), g = cv.getContext('2d'), lv = S.ab ? (S.playing ? 0.5 : 0) : App.E.level();
    App._lv = Math.max(lv, (App._lv || 0) * 0.9); g.clearRect(0, 0, 60, 10);
    const w = Math.min(1, App._lv / 0.95) * 60; g.fillStyle = App._lv > 0.97 ? '#f87171' : '#a78bfa'; g.fillRect(0, 2, w, 6);
    App.Notes.playhead(pos);
  }
  requestAnimationFrame(tick);
};

App.loadProject = async pid => {
  App.stopAll(); App.closePop();
  App.loading('Opening ' + (S.index.find(p => p.id === pid) || {}).name, 0.02, 'Reading the arrangement');
  const P = await (await fetch('projects/' + pid + '.json')).json();
  P.origBarSec = P.barSec;
  let n = 0; for (const L of P.lanes) { L.params = L.params || {}; delete L.params.drive; for (const e of L.events) if (!e.id) e.id = 'e' + (++n); }
  P.nextId = n + 1;
  S.pid = pid; S.P = P; S.undo = []; S.redo = []; S.sel = { sec: null, range: null, lane: null }; S.mute = {}; S.solo = {}; S.highlight = null; S.changes = [];
  S.ab = false; $('#playhead').classList.remove('orig');
  const saved = await App.Store.load(pid);
  if (saved) {
    Object.assign(P, { lanes: saved.lanes, sections: saved.sections, bpm: saved.bpm, barSec: saved.barSec, nextId: saved.nextId || P.nextId });
    S.changes = saved.changes || [];
  } else S.changes = (P.changes || []).map(c => Object.assign({}, c));
  App.E.from = 0;
  await App.E.loadClips(P, '');
  App.loading('Opening ' + P.name, 0.05, 'Building every sound from its notes');
  await App.E.prepare(P, f => App.loading('Opening ' + P.name, 0.05 + 0.95 * f, 'Building every sound from its notes'));
  App.recalc(null); App.TL.fit(); App.TL.render(); App.Notes.reset(); App.Lib.render(); App.Changes.render(); App.Claude.load(pid); App.updateTop();
  App.Store.status(saved ? 'ok' : 'clean');
  $('#projSel').value = pid;
  App.loading(null);
  if (saved) App.toast('Your saved edits of ' + P.name + ' are loaded');
};

App.resetProject = async () => {
  await App.Store.clear(S.pid); await App.Claude.clear();
  await App.loadProject(S.pid); App.toast('Back to the original arrangement');
};

// WAV files go out inside a .zip (the download list takes .zip, not .wav)
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = u8 => { let c = 0xFFFFFFFF; for (let i = 0; i < u8.length; i++) c = CRC[(c ^ u8[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
App.zip = async files => {
  const parts = [], cds = []; let off = 0; const d = new Date(), dosT = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), dosD = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  for (const f of files) {
    const data = new Uint8Array(await f.blob.arrayBuffer()), nm = new TextEncoder().encode(f.name), crc = crc32(data);
    const lh = new DataView(new ArrayBuffer(30)); lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, 0, true);
    lh.setUint16(10, dosT, true); lh.setUint16(12, dosD, true); lh.setUint32(14, crc, true); lh.setUint32(18, data.length, true); lh.setUint32(22, data.length, true); lh.setUint16(26, nm.length, true); lh.setUint16(28, 0, true);
    const cd = new DataView(new ArrayBuffer(46)); cd.setUint32(0, 0x02014b50, true); cd.setUint16(4, 20, true); cd.setUint16(6, 20, true); cd.setUint16(8, 0x0800, true); cd.setUint16(10, 0, true);
    cd.setUint16(12, dosT, true); cd.setUint16(14, dosD, true); cd.setUint32(16, crc, true); cd.setUint32(20, data.length, true); cd.setUint32(24, data.length, true); cd.setUint16(28, nm.length, true); cd.setUint32(42, off, true);
    parts.push(lh, nm, data); cds.push(cd, nm); off += 30 + nm.length + data.length;
  }
  const cdSize = cds.reduce((a, x) => a + x.byteLength, 0), eo = new DataView(new ArrayBuffer(22));
  eo.setUint32(0, 0x06054b50, true); eo.setUint16(8, files.length, true); eo.setUint16(10, files.length, true); eo.setUint32(12, cdSize, true); eo.setUint32(16, off, true);
  return new Blob([...parts, ...cds, eo], { type: 'application/zip' });
};
const safeName = n => n.replace(/[^\w\- ().,&]+/g, '').replace(/\s+/g, ' ').trim() || 'beat';

App.exportMenu = () => {
  const P = S.P, r = S.sel.range, L = S.sel.lane && App.lane(S.sel.lane);
  App.menu($('#exportBtn'), [
    { label: 'Whole beat · WAV', fn: () => App.exportWav({ name: P.name }) },
    { label: r ? `Selection ${App.barsTxt(r[0], r[1])} · WAV` : 'Selection · select a section first', disabled: !r, fn: () => App.exportWav({ a: r[0], b: r[1], name: `${P.name} ${App.barsTxt(r[0], r[1])}` }) },
    { label: L ? `Only ${L.name} · WAV stem` : 'One instrument · select a lane first', disabled: !L, fn: () => App.exportWav({ lanes: [L.id], name: `${P.name} - ${L.name}` }) },
    { label: 'Every instrument as stems · WAVs', fn: () => App.exportWav({ lanes: P.lanes.map(l => l.id), name: `${P.name} stems` }) },
    { note: 'Renders the studio version with your changes at 44.1 kHz 16-bit.' + (App._platformDl ? ' WAVs come inside a .zip.' : ' Stems come inside a .zip.') },
  ]);
};
// on claude.ai the page saves through the downloads capability (no .wav there, so a .zip); on its own site a plain download
App.saveFile = async (filename, blob) => {
  const dl = await App.downloads; if (dl) return dl.save({ filename, data: blob });
  const url = URL.createObjectURL(blob), a = document.createElement('a'); a.href = url; a.download = filename; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 120000);
};
App.exportWav = async ({ a = 0, b = null, lanes = null, name }) => {
  const dl = await App.downloads;
  if (S.playing) App.pause();
  const jobs = lanes ? lanes.map(id => ({ st: { mute: {}, solo: { [id]: true } }, file: `${safeName(S.P.name)} - ${safeName(App.lane(id).name)}.wav` }))
    : [{ st: App.audioState(), file: safeName(name) + '.wav' }];
  try {
    const files = [];
    for (let k = 0; k < jobs.length; k++) {
      const lbl = 'Rendering ' + name + (jobs.length > 1 ? ` (${k + 1}/${jobs.length})` : '');
      App.loading(lbl, k / jobs.length, 'This takes a moment');
      const buf = await App.E.render(S.P, jobs[k].st, a, b, f => App.loading(lbl, (k + f) / jobs.length, Math.round(((k + f) / jobs.length) * 100) + '%'));
      files.push({ name: jobs[k].file, blob: Engine.wav(buf, !lanes || lanes.length === 1) });
    }
    App.loading('Packing ' + name, 1, '');
    let out, fname;
    if (!dl && files.length === 1) { out = files[0].blob; fname = files[0].name; } else { out = await App.zip(files); fname = safeName(name) + '.zip'; }
    App.loading(null);
    await App.saveFile(fname, out);
    App.toast('Saved ' + fname);
  } catch (e) { App.loading(null); if (e && e.code === 'declined') return; App.toast('Export stopped: ' + (e && (e.message || e.code) || e)); }
};

App.boot = async () => {
  App.downloads = (window.claude && claude.use) ? claude.use('downloads').catch(() => null) : Promise.resolve(null);
  App.downloads.then(d => { App._platformDl = !!d; });
  // top bar wiring
  $('#playBtn').onclick = () => (S.playing ? App.pause() : App.play());
  $('#stopBtn').onclick = () => App.stopAll();
  $('#toStartBtn').onclick = () => App.seek(S.sel.range ? S.sel.range[0] : 0);
  $('#loopBtn').onclick = () => App.toggleLoop();
  $('#undoBtn').onclick = () => App.undo(); $('#redoBtn').onclick = () => App.redo();
  $('#abBtn').onclick = () => App.setAB(!S.ab);
  $('#exportBtn').dataset.menu = '1'; $('#exportBtn').onclick = () => App.exportMenu();
  $('#claudeToggle').onclick = () => { $('#work').classList.toggle('noclaude'); App.TL.render(); };
  $('#bpmIn').onchange = e => { const v = +e.target.value; if (v >= 60 && v <= 180) App.setBpm(v); else { e.target.value = S.P.bpm; App.toast('Tempo must be between 60 and 180'); } };
  $('#projSel').onchange = e => App.loadProject(e.target.value);
  $('#projMenuBtn').dataset.menu = '1';
  $('#projMenuBtn').onclick = () => App.menu($('#projMenuBtn'), [
    { note: S.P.about },
    { label: 'Reset this beat to the original', danger: true, fn: () => App.menu($('#projMenuBtn'), [
      { note: 'This removes every change and the chat for ' + S.P.name + '. Undo cannot bring them back.' },
      { label: 'Yes, reset ' + S.P.name, danger: true, fn: () => App.resetProject() }, { label: 'Keep my changes', fn: () => {} }]) },
  ]);
  $('#orig').onended = () => { S.playing = false; App.updateTop(); };
  // dock tabs + resize
  document.querySelectorAll('#dockTabs button[data-tab]').forEach(b => b.onclick = () => App.showTab(b.dataset.tab));
  App.setBig = on => { $('#left').classList.toggle('notesbig', on); $('#dockBig').classList.toggle('on', on); $('#dockBig').textContent = on ? '⤡ Back to timeline' : '⤢ Big view'; try { localStorage.setItem('cbs-big', on ? '1' : ''); } catch (e) { /* */ } if (on) App.showTab('notes'); App.Notes.render(); if (!on) { App.TL.fit(); App.TL.render(); } };
  $('#dockBig').onclick = () => App.setBig(!$('#left').classList.contains('notesbig'));
  try { if (localStorage.getItem('cbs-big')) $('#left').classList.add('notesbig'), $('#dockBig').classList.add('on'), ($('#dockBig').textContent = '⤡ Back to timeline'); } catch (e) { /* */ }
  let drag = null; $('#dockHandle').onmousedown = e => { drag = { y: e.clientY, h: $('#dock').offsetHeight }; e.preventDefault(); };
  addEventListener('mousemove', e => { if (!drag) return; const h = Math.max(170, Math.min(innerHeight - 260, drag.h - (e.clientY - drag.y))); document.documentElement.style.setProperty('--dock-h', h + 'px'); App.Notes.resize(); });
  addEventListener('mouseup', () => { if (drag) { drag = null; App.Notes.resize(); } });
  addEventListener('resize', App.debounce(() => { App.TL.render(); App.Notes.resize(); }, 120));
  // keys
  addEventListener('keydown', e => {
    const tag = (e.target.tagName || '').toLowerCase(); if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target.isContentEditable) return;
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? App.redo() : App.undo(); return; }
    if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); App.redo(); return; }
    if (e.code === 'Space') { e.preventDefault(); S.playing ? App.pause() : App.play(); return; }
    if (e.key === 'Escape') { App.closePop(); }
    App.Notes.key(e);
  });
  addEventListener('keyup', e => App.Notes.keyUp(e));
  App.TL.init(); App.Notes.init(); App.Lib.init(); App.Claude.init();
  requestAnimationFrame(tick);
  try {
    App.loading('Starting the studio', 0.01, '');
    await App.Store.init();
    S.index = await (await fetch('projects/index.json')).json();
    $('#projSel').replaceChildren(...S.index.map(p => App.h('option', { value: p.id, text: `${p.name} · ${p.bpm} BPM` })));
    const last = App.Store.lastProject(); await App.loadProject(S.index.some(p => p.id === last) ? last : S.index[0].id);
    S.booted = true;
  } catch (e) { console.error(e); App.loading('Something went wrong', 0, String(e && e.message || e)); }
};
App.showTab = t => { document.querySelectorAll('#dockTabs button[data-tab]').forEach(b => b.classList.toggle('on', b.dataset.tab === t)); document.querySelectorAll('.tab').forEach(x => x.classList.toggle('on', x.id === 'tab-' + t)); S.tab = t; if (t === 'notes') App.Notes.resize(); };
S.tab = 'notes';
})();
