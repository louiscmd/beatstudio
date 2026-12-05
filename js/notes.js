// Notes & keys: every lane's notes with their names, editable piano roll and drum grid, plus a playable keyboard.
(function () {
const App = window.App, S = App.S, $ = App.$, h = App.h, D = App.D;
const LABW = 52, TOPH = 18;
const QWERTY = ['a', 'w', 's', 'e', 'd', 'f', 't', 'g', 'y', 'h', 'u', 'j', 'k', 'o', 'l', 'p', ';', "'"];
const SCALES = { minor: [0, 2, 3, 5, 7, 8, 10], dorian: [0, 2, 3, 5, 7, 9, 10], major: [0, 2, 4, 5, 7, 9, 11] };
const DRUM_ORDER = ['kick', 'soft_kick', 'snare', 'clap', 'rim', 'hat', 'open_hat', 'shaker', 'conga', 'crash', 'impact', 'sub_boom', 'riser', 'crackle'];
// standard tuning, high e on top like a tab
const TUNING = [64, 59, 55, 50, 45, 40], STRING_NAMES = ['e', 'B', 'G', 'D', 'A', 'E'], FRETS = 15, INLAY = [3, 5, 7, 9, 15, 17], STRUM_GAP = 0.022;
const isBlack = m => [1, 3, 6, 8, 10].includes(((m % 12) + 12) % 12);

const N = App.Notes = {
  lane: null, from: 0, to: 8, snap: 0.0625, sel: new Set(), drag: null, taps: [], rec: false, down: new Set(), keyOct: 48,
  init() {
    const box = $('#tab-notes');
    N.el = {
      lanes: h('div', { class: 'nk-lanes' }),
      bar: h('div', { class: 'nk-bar' }),
      roll: h('div', { class: 'roll' }),
      keys: h('div', { class: 'nk-keys' }),
    };
    N.cv = h('canvas'); N.el.roll.append(N.cv);
    box.append(h('div', { class: 'nk' }, N.el.lanes, h('div', { class: 'nk-main' }, N.el.bar, N.el.roll, N.el.keys)));
    N.cv.addEventListener('mousedown', N.onDown); N.cv.addEventListener('dblclick', N.onDbl);
    N.cv.addEventListener('mousemove', N.onHover); N.cv.addEventListener('contextmenu', e => e.preventDefault());
    N.el.roll.addEventListener('scroll', () => N.draw());
  },
  reset() {
    const P = S.P; N.sel.clear(); N.taps = [];
    const first = P.lanes.find(l => App.laneTonal(l)) || P.lanes[0];
    N.lane = first ? first.id : null; const s = P.sections[0]; N.from = s ? s.start : 0; N.to = s ? Math.min(s.end, s.start + 16) : 8;
    N.pickOct(); N.render();
  },
  follow() {
    let ch = false;
    if (S.sel.lane && S.sel.lane !== N.lane && App.lane(S.sel.lane)) { N.lane = S.sel.lane; N.sel.clear(); N.pickOct(); ch = true; }
    if (S.sel.range && (S.sel.range[0] !== N.from || S.sel.range[1] !== N.to)) { N.from = S.sel.range[0]; N.to = Math.min(S.sel.range[1], S.sel.range[0] + 32); ch = true; }
    if (ch) N.render();
  },
  openAt(id, bar) {
    App.showTab('notes'); N.lane = id; N.sel.clear(); N.pickOct();
    const i = App.secAt(bar), s = S.P.sections[i];
    if (s && s.end - s.start <= 16) { N.from = s.start; N.to = s.end; } else { N.from = Math.max(0, Math.floor(bar / 4) * 4); N.to = Math.min(S.P.bars, N.from + 8); }
    N.render();
  },
  L() { return N.lane && App.lane(N.lane); },
  pickOct() {
    const L = N.L(); if (!L) return; const ps = L.events.flatMap(App.pitches).sort((a, b) => a - b);
    const med = ps.length ? ps[Math.floor(ps.length / 2)] : 60; N.keyOct = Math.max(12, Math.min(84, 12 * Math.floor(med / 12) - (med % 12 < 5 ? 12 : 0)));
  },
  scale() {
    const k = String(S.P.key || ''), m = /^([A-G][b#]?)/.exec(k); if (!m) return null;
    const root = ((D.parseNote(m[1] + '4') % 12) + 12) % 12, mode = /dorian/i.test(k) ? 'dorian' : /minor/i.test(k) ? 'minor' : 'major';
    return { root, set: new Set(SCALES[mode].map(x => (x + root) % 12)) };
  },
  // ---------- model ----------
  items() {
    const L = N.L(); if (!L) return [];
    const out = [], bs = S.P.barSec, ton = App.laneTonal(L), rows = ton ? null : N.drumRows(L);
    for (const e of L.events) {
      if (e.t >= N.to || e.clip) continue;
      const a = e.a || {}, len = ton ? Math.max(0.0625, (a.dur ?? 0.25) / bs) : 0.0625;
      if (e.t + len < N.from) continue;
      const g = e.p.filter(p => String(p[2])[0] !== 'S'), gain = g.length ? Math.max(...g.map(p => p[3])) : 1;
      const echoes = e.p.filter(p => p[0] > 0 && String(p[2])[0] !== 'S').map(p => p[0]);
      if (ton) {
        if (!App.tonal(e.i)) continue;
        App.pitches(e).forEach((m, k) => out.push({ key: a.notes ? e.id + '#' + k : e.id, e, k: a.notes ? k : -1, m: Math.round(m), t: e.t, len, gain, echoes }));
      } else out.push({ key: e.id, e, k: -1, row: rows.indexOf(e.i), t: e.t, len, gain, echoes });
    }
    return out;
  },
  drumRows(L) { const s = new Set(L.events.filter(e => !e.clip).map(e => e.i)); return [...s].sort((a, b) => (DRUM_ORDER.indexOf(a) + 99 * (DRUM_ORDER.indexOf(a) < 0)) - (DRUM_ORDER.indexOf(b) + 99 * (DRUM_ORDER.indexOf(b) < 0))); },
  pitchRange(L) {
    let ps = L.events.filter(e => App.tonal(e.i) && e.t < N.to && e.t + Math.max(0.25, (e.a.dur || 0) / S.P.barSec) > N.from).flatMap(App.pitches);
    if (!ps.length) ps = L.events.filter(e => App.tonal(e.i)).flatMap(App.pitches);
    if (N.drag && N._G && N._G.ton) return [N._G.lo, N._G.hi];
    let lo = ps.length ? Math.min(...ps) : 48, hi = ps.length ? Math.max(...ps) : 72;
    lo = Math.floor(lo) - 2; hi = Math.ceil(hi) + 2; while (hi - lo < 12) { lo--; hi++; }
    return [lo, hi];
  },
  // ---------- geometry ----------
  geo() {
    const L = N.L(), W = N.cv.clientWidth, avail = N.el.roll.clientHeight, ton = L && App.laneTonal(L);
    let rows, lo = 0, hi = 0;
    if (ton) { [lo, hi] = N.pitchRange(L); rows = hi - lo + 1; } else rows = Math.max(1, L ? N.drumRows(L).length : 1);
    const big = document.getElementById('left').classList.contains('notesbig');
    const rh = Math.min(38, Math.max(ton ? (big ? 22 : 17) : (big ? 30 : 22), (avail - TOPH) / rows)), H = TOPH + rows * rh;
    return { W, H, ton, lo, hi, rows, rh, x: t => LABW + (t - N.from) / (N.to - N.from) * (W - LABW - 4), t: x => N.from + (x - LABW) / (W - LABW - 4) * (N.to - N.from),
      y: r => TOPH + r * rh, rowOf: it => (ton ? hi - it.m : it.row), rowAt: y => Math.floor((y - TOPH) / rh) };
  },
  resize() { if (S.tab !== 'notes' || !N.cv || !N.L()) return; const dpr = devicePixelRatio || 1, G = N.geo(), w = N.el.roll.clientWidth;
    N.cv.style.height = G.H + 'px'; N.cv.width = Math.max(1, w * dpr); N.cv.height = Math.max(1, G.H * dpr);
    const key = N.lane + ':' + N.from + ':' + N.to; if (N._scrollKey !== key) { N._scrollKey = key; N.el.roll.scrollTop = Math.max(0, (G.H - N.el.roll.clientHeight) / 2); }
    N.draw(); },
  // ---------- render ----------
  render() {
    if (!S.P) return; const L = N.L(), P = S.P;
    N.el.lanes.replaceChildren(...P.lanes.map(l => h('button', { class: 'nk-lane' + (l.id === N.lane ? ' on' : ''), onclick: () => { N.lane = l.id; N.sel.clear(); N.pickOct(); App.selectLane(l.id); N.render(); } },
      h('span', { class: 'ldot', style: `background:${l.color}` }), h('span', { text: l.name }))));
    if (!L) { N.el.bar.replaceChildren(); N.el.keys.replaceChildren(h('div', { class: 'empty', text: 'Pick a lane' })); return; }
    const ton = App.laneTonal(L), secI = App.secAt(N.from), span = N.to - N.from;
    const shift = d => { const w = N.to - N.from; N.from = Math.max(0, Math.min(P.bars - w, N.from + d * w)); N.to = N.from + w; N.render(); };
    const snapSel = h('select', { title: 'Snap', onchange: e => { N.snap = +e.target.value; } },
      [['0.0625', '16th'], ['0.125', '8th'], ['0.25', 'beat'], ['1', 'bar']].map(([v, t]) => h('option', { value: v, text: 'Snap ' + t, selected: +v === N.snap })));
    const spanSel = h('select', { title: 'How many bars to show', onchange: e => { N.to = Math.min(P.bars, N.from + +e.target.value); N.render(); } },
      [...new Set([2, 4, 8, 16, 32, Math.round(span)])].sort((a, b) => a - b).map(v => h('option', { value: v, text: v + ' bars', selected: Math.round(span) === v })));
    const nSel = N.sel.size;
    N.el.bar.replaceChildren(
      h('span', { class: 'ldot', style: `background:${L.color}` }), h('span', { class: 't', text: L.name }),
      h('span', { class: 'm', text: [...new Set(L.events.map(e => e.i || 'clip'))].map(App.instLabel).join(' · ') }),
      h('button', { class: 'icon tiny', text: '◀', title: 'Earlier bars', onclick: () => shift(-1) }),
      h('span', { class: 'm', text: App.barsTxt(N.from, N.to) + (secI >= 0 ? ' · ' + P.sections[secI].name : '') }),
      h('button', { class: 'icon tiny', text: '▶', title: 'Later bars', onclick: () => shift(1) }),
      spanSel, snapSel,
      h('span', { class: 'sp' }),
      h('span', { class: 'help', text: '?', title: ton ? 'Click a note to hear it. Drag to move it. Drag its right end to change the length. Double-click empty space to add a note. Shift-drag selects several. Delete removes. Arrow up/down changes pitch (shift = octave). Arrow left/right moves by the snap. Select one note and tap a key to change it to that note.' : 'Click a hit to hear it. Drag to move. Double-click an empty spot in a row to add a hit. Delete removes. Keys 1-9 play the pads.' }),
      h('button', { class: 'ghost small', text: '▶ Play these bars', onclick: () => { S.loop = false; App.updateTop(); App.play(N.from); } }),
      h('button', { class: 'ghost small', text: 'Delete', disabled: !nSel, title: 'Delete the selected notes (Delete key)', onclick: () => N.del() }),
      h('button', { class: 'ghost small', text: 'Ask Claude', title: 'Write to Claude about these notes', onclick: () => N.ask() }));
    N.renderKeys(L, ton); N.resize(); N.warm();
  },
  draw() {
    const L = N.L(), cv = N.cv, g = cv.getContext('2d'), dpr = devicePixelRatio || 1; if (!L) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const G = N.geo(), { W, H } = G, P = S.P, sc = N.scale();
    g.fillStyle = '#141418'; g.fillRect(0, 0, W, H);
    // rows
    const rowLabels = G.ton ? null : N.drumRows(L);
    for (let r = 0; r < G.rows; r++) {
      const y = G.y(r); let fill = r % 2 ? '#17171c' : '#19191f';
      if (G.ton) { const m = G.hi - r; fill = isBlack(m) ? '#141418' : '#1b1b21'; if (sc && sc.set.has(((m % 12) + 12) % 12)) fill = isBlack(m) ? '#1a1822' : '#201d29'; }
      g.fillStyle = fill; g.fillRect(LABW, y, W - LABW, G.rh);
      g.fillStyle = '#222229'; g.fillRect(LABW, y + G.rh - 0.5, W - LABW, 0.5);
      // labels
      g.fillStyle = '#18181c'; g.fillRect(0, y, LABW, G.rh);
      if (G.ton) {
        const m = G.hi - r, nm = App.noteName(m), isC = ((m % 12) + 12) % 12 === 0;
        if (G.rh >= 9 || isC) { g.fillStyle = isC ? '#ebe9f2' : (sc && sc.set.has(((m % 12) + 12) % 12) ? '#a9a6b6' : '#5d5b68'); g.font = `${isC ? 600 : 400} ${Math.min(11, G.rh - 1)}px ui-monospace, Menlo, monospace`; g.textBaseline = 'middle'; g.fillText(nm, 6, y + G.rh / 2); }
      } else { g.fillStyle = '#a9a6b6'; g.font = '11px ui-sans-serif, system-ui'; g.textBaseline = 'middle'; g.font = '10.5px ui-sans-serif, system-ui'; g.fillText(App.instLabel(rowLabels[r]).slice(0, 9), 4, y + G.rh / 2); }
    }
    // vertical grid
    const span = N.to - N.from, pxPerBar = (W - LABW) / span, top = N.el.roll.scrollTop;
    for (let s = Math.ceil(N.from * 16); s <= N.to * 16; s++) {
      const t = s / 16, x = Math.round(G.x(t)) + 0.5, bar = s % 16 === 0, beat = s % 4 === 0;
      if (!bar && !beat && pxPerBar < 90) continue; if (!bar && pxPerBar < 26) continue;
      g.fillStyle = bar ? '#34343e' : beat ? '#26262e' : '#1f1f26'; g.fillRect(x, TOPH, 1, H - TOPH);
    }
    for (const s of P.sections) if (s.start > N.from && s.start < N.to) { const x = G.x(s.start); g.fillStyle = 'rgba(167,139,250,.6)'; g.fillRect(x, 0, 1.5, H); }
    const header = () => {
      g.fillStyle = '#141418'; g.fillRect(0, top, W, TOPH); g.fillStyle = '#26262e'; g.fillRect(0, top + TOPH - 1, W, 1);
      g.font = '10px ui-monospace, Menlo, monospace'; g.textBaseline = 'top';
      for (let b = Math.ceil(N.from); b < N.to; b++) { const x = G.x(b); g.fillStyle = '#8d8b99'; g.fillText(String(b + 1), x + 3, top + 4); }
      g.font = '10px ui-sans-serif, system-ui';
      for (const s of P.sections) if (s.start > N.from && s.start < N.to) { const x = G.x(s.start); g.fillStyle = 'rgba(167,139,250,.9)'; g.fillRect(x, top, 1.5, TOPH); const tw = g.measureText(s.name).width; g.fillStyle = '#141418'; g.fillRect(x + 24, top + 2, tw + 4, 13); g.fillStyle = '#c4b5fd'; g.fillText(s.name, x + 26, top + 4); }
      g.fillStyle = '#18181c'; g.fillRect(0, top, LABW, TOPH);
    };
    // notes
    const its = N.items(), dr = N.drag;
    for (const it of its) {
      let t = it.t, row = G.rowOf(it), len = it.len, moving = false;
      if (dr && dr.moved && N.sel.has(it.key)) {
        moving = true;
        if (dr.mode === 'move') { t = Math.max(0, t + dr.dt); if (G.ton) row -= dr.dm; }
        if (dr.mode === 'size') len = Math.max(0.0625, len + dr.dt);
      }
      const x = G.x(t), y = G.y(row) + 1, w = G.ton ? Math.max(4, G.x(t + len) - x - 1) : Math.max(6, Math.min(14, G.x(t + 0.0625) - x)), hh = G.rh - 2;
      const selc = N.sel.has(it.key);
      for (const dt of it.echoes) { g.fillStyle = L.color + '30'; g.fillRect(G.x(t + dt), y, w, hh); }
      g.globalAlpha = Math.max(0.45, Math.min(1, 0.45 + it.gain * 0.55)) * (moving ? 0.85 : 1);
      g.fillStyle = L.color; N.rr(g, x, y, w, hh, Math.min(4, hh / 2)); g.fill();
      g.globalAlpha = 1;
      if (selc) { g.strokeStyle = '#ffffff'; g.lineWidth = 1.5; N.rr(g, x, y, w, hh, Math.min(4, hh / 2)); g.stroke(); }
      if (G.ton && w > 22 && hh >= 9) { g.fillStyle = '#121016'; g.font = `600 ${Math.min(hh > 20 ? 12.5 : 11, hh - 2)}px ui-monospace, Menlo, monospace`; g.textBaseline = 'middle'; g.fillText(App.noteName(it.m - (moving && dr.mode === 'move' ? -dr.dm : 0)), x + 4, y + hh / 2 + 0.5); }
    }
    if (dr && dr.mode === 'band' && dr.moved) { g.strokeStyle = '#a78bfa'; g.fillStyle = 'rgba(167,139,250,.12)'; const x = Math.min(dr.x0, dr.x1), y = Math.min(dr.y0, dr.y1); g.fillRect(x, y, Math.abs(dr.x1 - dr.x0), Math.abs(dr.y1 - dr.y0)); g.strokeRect(x + 0.5, y + 0.5, Math.abs(dr.x1 - dr.x0), Math.abs(dr.y1 - dr.y0)); }
    header();
    if (!its.length) { g.fillStyle = '#5d5b68'; g.font = '12px ui-sans-serif, system-ui'; g.textBaseline = 'middle'; g.fillText('No notes in these bars. Double-click to add one.', LABW + 14, TOPH + (H - TOPH) / 2); }
    N._G = G; N._items = its; N.playhead(App.pos(), true);
  },
  rr(g, x, y, w, hh, r) { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + hh, r); g.arcTo(x + w, y + hh, x, y + hh, r); g.arcTo(x, y + hh, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); },
  playhead(pos) {
    if (S.tab !== 'notes' || !N._G) return; const G = N._G;
    if (!N.phc) { N.phc = h('div', { style: 'position:absolute;top:0;width:2px;background:#fff;opacity:.8;pointer-events:none;left:-10px' }); N.el.roll.append(N.phc); }
    N.phc.style.height = G.H + 'px';
    N.phc.style.left = (pos >= N.from && pos <= N.to ? G.x(pos) : -10) + 'px';
  },
  // ---------- mouse ----------
  hit(x, y) {
    const G = N._G; if (!G) return null; const its = N._items || [];
    for (let i = its.length - 1; i >= 0; i--) {
      const it = its[i], x0 = G.x(it.t), w = G.ton ? Math.max(4, G.x(it.t + it.len) - x0 - 1) : Math.max(6, Math.min(14, G.x(it.t + 0.0625) - x0)), y0 = G.y(G.rowOf(it));
      if (x >= x0 - 2 && x <= x0 + w + 2 && y >= y0 && y <= y0 + G.rh) return { it, edge: G.ton && x >= x0 + w - 6 && w > 10 };
    }
    return null;
  },
  xy(e) { const r = N.cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; },
  onHover(e) { if (N.drag) return; const [x, y] = N.xy(e), ht = N.hit(x, y); N.cv.style.cursor = ht ? (ht.edge ? 'ew-resize' : 'grab') : 'crosshair'; },
  onDown(e) {
    if (e.button !== 0) return; const [x, y] = N.xy(e), ht = N.hit(x, y), G = N._G; if (!G || x < LABW || y - N.el.roll.scrollTop < TOPH) return;
    if (ht) {
      if (e.shiftKey) { N.sel.has(ht.it.key) ? N.sel.delete(ht.it.key) : N.sel.add(ht.it.key); }
      else if (!N.sel.has(ht.it.key)) { N.sel.clear(); N.sel.add(ht.it.key); }
      N.audition(ht.it);
      N.drag = { mode: ht.edge ? 'size' : 'move', x0: x, y0: y, t0: G.t(x), r0: G.rowAt(y), dt: 0, dm: 0, moved: false };
    } else {
      if (!e.shiftKey) N.sel.clear();
      N.drag = { mode: 'band', x0: x, y0: y, x1: x, y1: y, moved: false, base: new Set(N.sel) };
    }
    N.render();
    const mv = ev => {
      const [x2, y2] = N.xy(ev), d = N.drag; if (!d) return;
      if (Math.abs(x2 - d.x0) + Math.abs(y2 - d.y0) > 3) d.moved = true;
      if (d.mode === 'band') { d.x1 = x2; d.y1 = y2; N.bandSelect(d); }
      else { const raw = G.t(x2) - d.t0; d.dt = Math.round(raw / N.snap) * N.snap; d.dm = d.mode === 'move' && G.ton ? d.r0 - G.rowAt(y2) : 0; }
      N.draw();
    };
    const up = () => { removeEventListener('mousemove', mv); removeEventListener('mouseup', up); const d = N.drag; N.drag = null;
      if (d && d.moved && d.mode !== 'band' && (d.dt || d.dm)) N.applyDrag(d); else N.render(); };
    addEventListener('mousemove', mv); addEventListener('mouseup', up);
  },
  bandSelect(d) {
    const G = N._G, x0 = Math.min(d.x0, d.x1), x1 = Math.max(d.x0, d.x1), y0 = Math.min(d.y0, d.y1), y1 = Math.max(d.y0, d.y1);
    N.sel = new Set(d.base);
    for (const it of N._items) { const xa = G.x(it.t), xb = G.ton ? G.x(it.t + it.len) : xa + 8, ya = G.y(G.rowOf(it)), yb = ya + G.rh; if (xb >= x0 && xa <= x1 && yb >= y0 && ya <= y1) N.sel.add(it.key); }
  },
  onDbl(e) {
    const [x, y] = N.xy(e); if (x < LABW || N.hit(x, y)) return; const G = N._G, L = N.L(); if (!L) return;
    const t = Math.max(0, Math.floor(G.t(x) / N.snap) * N.snap), r = G.rowAt(y);
    if (G.ton) N.add(t, G.hi - r); else { const inst = N.drumRows(L)[r]; if (inst) N.add(t, null, inst); }
  },
  // every note you hear in this panel goes through its lane the way the beat plays it at that bar
  audition(it) { const e = it.e, a = structuredClone(e.a); if (it.k >= 0) a.notes = [it.m]; App.audition(N.lane, [{ i: e.i, a, fx: e.fx, p: e.p }], S.playing ? App.pos() : it.t); },
  // ---------- edits ----------
  selected() { return (N._items || []).filter(it => N.sel.has(it.key)); },
  applyDrag(d) {
    const L = N.L(), its = N.selected(); if (!its.length) return;
    const bs = S.P.barSec, before = its.map(it => App.noteName(it.m)), single = its.length === 1;
    App.edit(d.mode === 'size' ? 'Change note length' : 'Move notes', () => {
      const W = App.w(L.id), byId = new Map(W.events.map(e => [e.id, e]));
      const moved = new Set();
      for (const it of its) {
        const e = byId.get(it.e.id); if (!e) continue;
        if (d.mode === 'size') { const len = Math.max(0.0625, it.len + d.dt); const old = e.a.dur; e.a.dur = +(len * bs).toFixed(4); if (e.a.hold != null && old) e.a.hold = +(e.a.hold * e.a.dur / old).toFixed(4); if (e.a.glide != null) e.a.glide = Math.min(e.a.glide, e.a.dur * 0.9); continue; }
        if (!moved.has(e.id)) { e.t = +Math.max(0, Math.min(S.P.bars - 0.0625, e.t + d.dt)).toFixed(5); moved.add(e.id); }
        if (d.dm) N.shiftPitch(e, it.k, d.dm);
      }
    }).then(ok => {
      if (!ok) return; N.sel = new Set(its.map(it => it.key));
      const what = d.mode === 'size' ? (single ? `Made ${before[0]} ${d.dt > 0 ? 'longer' : 'shorter'}` : `Changed ${its.length} note lengths`)
        : d.dm && single ? `Moved ${before[0]} to ${App.noteName(its[0].m + d.dm)}` + (d.dt ? ` and ${d.dt > 0 ? 'later' : 'earlier'}` : '')
        : d.dm ? `Moved ${its.length} notes ${Math.abs(d.dm)} semitone${Math.abs(d.dm) > 1 ? 's' : ''} ${d.dm > 0 ? 'up' : 'down'}` : `Moved ${its.length > 1 ? its.length + ' notes' : before[0] || 'a hit'} ${d.dt > 0 ? 'later' : 'earlier'}`;
      const ts = its.map(it => it.t); N.log(what, Math.min(...ts) + Math.min(0, d.dt), Math.max(...ts) + Math.max(0, d.dt) + 0.25);
      N.render();
    });
  },
  shiftPitch(e, k, dm) {
    if (k >= 0 && e.a.notes) e.a.notes[k] = e.a.notes[k] + dm;
    else if (e.a.m != null) { e.a.m += dm; if (e.a.from_m != null) e.a.from_m += dm; if (e.a.glide_from != null) e.a.glide_from += dm; }
  },
  setPitch(it, m) {
    const L = N.L(), old = App.noteName(it.m);
    App.edit('Change note', () => { const e = App.w(L.id).events.find(x => x.id === it.e.id); if (e) N.shiftPitch(e, it.k, m - it.m); })
      .then(ok => { if (ok) { N.log(`Changed ${old} to ${App.noteName(m)}`, it.t, it.t + Math.max(0.25, it.len)); N.render(); } });
  },
  // what one key plays: the lane's nearest note moved to that pitch, with the octave layers the beat stacks on it
  keyEvents(L, m) {
    const tp = N.template(L, N.from);
    if (!tp) { const i = L.inst, a = Object.assign({}, D.CATALOG[i]?.def || {}); if (D.CATALOG[i]?.chord) a.notes = [m]; else a.m = m; return { evs: [{ i, a, p: [[0, 'M', 'B', 1]] }], t: N.from }; }
    const p0 = App.pitches(tp)[0], dm = m - p0;
    const layers = tp.a.notes ? [] : L.events.filter(e => e !== tp && !e.clip && App.tonal(e.i) && Math.abs(e.t - tp.t) < 0.01 && e.a.m != null && !e.a.notes && (((e.a.m - p0) % 12) + 12) % 12 === 0);
    const mv = e => { const a = structuredClone(e.a); if (a.notes) a.notes = [m]; else { a.m += dm; if (a.from_m != null) a.from_m += dm; if (a.glide_from != null) a.glide_from += dm; } return { i: e.i, a, fx: e.fx, p: e.p }; };
    return { evs: [tp, ...layers].map(mv), t: tp.t };
  },
  // render the keyboard's notes ahead of time so taps sound instantly
  warm() {
    const L = N.L(); if (!L || !App.laneTonal(L) || S.playing) return; const tok = N._warm = {}, lo = N.keyOct, hi = lo + 29;
    (async () => {
      await new Promise(r => setTimeout(r, 350));
      for (let m = lo; m <= hi; m++) {
        if (N._warm !== tok || S.playing || N.L() !== L) return; const k = N.keyEvents(L, m);
        try { await App.E.auditionBuffer(S.P, L.id, k.evs, k.t); } catch (e) { return; }
        await new Promise(r => setTimeout(r, 10));
      }
    })();
  },
  template(L, t, inst, chordFirst) {
    if (chordFirst && L.events.some(e => e.a && e.a.notes)) return N.template(L, t, L.events.find(e => e.a && e.a.notes).i);
    let best = null, bd = 1e9;
    for (const e of L.events) { if (e.clip) continue; if (inst && e.i !== inst) continue; if (!inst && !App.tonal(e.i)) continue; const d = Math.abs(e.t - t); if (d < bd) { bd = d; best = e; } }
    return best;
  },
  newEvent(L, t, m, inst) {
    const tp = N.template(L, t, inst), i = inst || (tp ? tp.i : L.inst);
    const a = tp ? structuredClone(tp.a) : Object.assign({}, D.CATALOG[i]?.def || {});
    if (m != null) { if (a.notes) a.notes = [m]; else { const dm = m - (a.m ?? m); a.m = m; if (a.from_m != null) a.from_m += dm; if (a.glide_from != null) a.glide_from += dm; } }
    for (const k of Object.keys(a)) if (a[k] === undefined) delete a[k];
    const p = tp ? tp.p.filter(x => x[0] === 0).map(x => x.slice()) : [[0, 'M', 'B', 1]];
    return { id: App.newId(), t: +t.toFixed(5), i, a, p: p.length ? p : [[0, 'M', 'B', 1]] };
  },
  add(t, m, inst, chord) {
    const L = N.L(); if (!L) return; let ev;
    if (chord) { const ct = N.template(L, t, null, true); ev = N.newEvent(L, t, chord[0], ct ? ct.i : inst); if (ev.a.notes) ev.a.notes = chord.slice(); else ev = null; }
    if (!ev) ev = N.newEvent(L, t, chord ? chord[0] : m, inst);
    App.edit('Add note', () => { App.w(L.id).events.push(ev); }).then(ok => {
      if (!ok) return; N.sel = new Set([ev.a.notes ? ev.id + '#0' : ev.id]); App.audition(L.id, [ev], t);
      N.log(chord ? `Added a chord ${chord.map(App.noteName).join(' ')}` : m != null ? `Added ${App.noteName(m)}` : `Added a ${App.instLabel(ev.i).toLowerCase()} hit`, t, t + 0.25); N.render();
    });
  },
  del() {
    const L = N.L(), its = N.selected(); if (!L || !its.length) return;
    const names = its.map(it => it.m != null ? App.noteName(it.m) : App.instLabel(it.e.i)), ts = its.map(it => it.t);
    App.edit('Delete notes', () => {
      const W = App.w(L.id), chordDel = new Map();
      for (const it of its) if (it.k >= 0) { if (!chordDel.has(it.e.id)) chordDel.set(it.e.id, new Set()); chordDel.get(it.e.id).add(it.k); }
      const whole = new Set(its.filter(it => it.k < 0).map(it => it.e.id));
      W.events = W.events.filter(e => {
        if (whole.has(e.id)) return false;
        if (chordDel.has(e.id)) { const ks = chordDel.get(e.id); e.a.notes = e.a.notes.filter((_, k) => !ks.has(k)); return e.a.notes.length > 0; }
        return true;
      });
    }).then(ok => { if (!ok) return; N.sel.clear(); N.log(its.length === 1 ? `Deleted ${names[0]}` : `Deleted ${its.length} notes`, Math.min(...ts), Math.max(...ts) + 0.25); N.render(); });
  },
  transposeSel(dm) {
    const L = N.L(), its = N.selected(); if (!L || !its.length || !App.laneTonal(L)) return;
    App.edit('Transpose notes', () => { const W = App.w(L.id), by = new Map(W.events.map(e => [e.id, e])); for (const it of its) { const e = by.get(it.e.id); if (e) N.shiftPitch(e, it.k, dm); } })
      .then(ok => { if (!ok) return; const ts = its.map(it => it.t); N.log(its.length === 1 ? `Moved ${App.noteName(its[0].m)} to ${App.noteName(its[0].m + dm)}` : `Moved ${its.length} notes ${Math.abs(dm)} ${dm > 0 ? 'up' : 'down'}`, Math.min(...ts), Math.max(...ts) + 0.25);
        if (its.length === 1) { const it = its[0], e = structuredClone(it.e); N.shiftPitch(e, it.k, dm); if (it.k >= 0) e.a.notes = [it.m + dm]; App.audition(L.id, [e], it.t); } N.render(); });
  },
  nudgeSel(dt) {
    const L = N.L(), its = N.selected(); if (!L || !its.length) return;
    App.edit('Move notes', () => { const W = App.w(L.id), seen = new Set(); for (const it of its) { const e = W.events.find(x => x.id === it.e.id); if (e && !seen.has(e.id)) { seen.add(e.id); e.t = +Math.max(0, e.t + dt).toFixed(5); } } })
      .then(ok => { if (ok) { const ts = its.map(it => it.t); N.log(`Moved ${its.length > 1 ? its.length + ' notes' : 'a note'} ${dt > 0 ? 'later' : 'earlier'}`, Math.min(...ts), Math.max(...ts) + 0.25); N.render(); } });
  },
  log(what, from, to) { const L = N.L(); App.addChange({ by: 'you', kind: 'notes', lane: L.id, what, from: Math.max(0, from), to: Math.min(S.P.bars, Math.max(from + 0.25, to)), why: 'Edited by hand in Notes & keys.' }); },
  ask() {
    const L = N.L(); if (!L) return; const its = N.selected();
    let txt = `${L.name} ${App.barsTxt(N.from, N.to)}: `;
    if (its.length) txt += (its.length > 12 ? its.length + ' selected notes' : its.map(it => (it.m != null && App.laneTonal(L) ? App.noteName(it.m) : App.instLabel(it.e.i)) + ' at ' + App.barBeat(it.t)).join(', ')) + '. ';
    if (N.taps.length) txt += 'I tapped ' + N.taps.join(' ') + '. ';
    App.Claude.prefill(txt);
  },
  // ---------- keyboard ----------
  renderKeys(L, ton) {
    const box = N.el.keys; box.replaceChildren();
    const info = h('div', { class: 'tapinfo' });
    N.bigNote = h('div', { class: 'big', text: N.taps.length ? N.taps[N.taps.length - 1] : '' });
    const hint = !ton ? 'Tap a pad (or keys 1-9) to hear each drum the way the beat plays it.' : N.sel.size === 1 ? 'One note is selected: tap a key or fret to change it to that note. Esc lets go.' : N.inputMode(L) === 'guitar' ? 'Tap a fret to pluck it. White dots are the shape you strum (Q). Rings mark the notes in these bars.' : 'Tap the keys or type A W S E D F T G Y H U J K (Z X change octave).';
    N.tapLine = h('div', { class: 'taps', text: N.taps.length ? 'Tapped: ' + N.taps.join(' ') : hint, title: hint });
    const recBtn = h('button', { class: 'ghost small toggle' + (N.rec ? ' on' : ''), text: '● Rec', title: 'While the beat plays, taps are written into this lane at the playhead', onclick: () => { N.rec = !N.rec; recBtn.classList.toggle('on', N.rec); } });
    info.append(N.bigNote, N.tapLine, h('div', { class: 'row', style: 'display:flex;gap:6px;align-items:center;flex:none' },
      ton && N.inputMode(L) === 'piano' ? h('button', { class: 'icon tiny', text: 'oct −', onclick: () => { N.keyOct = Math.max(12, N.keyOct - 12); N.render(); } }) : null,
      ton && N.inputMode(L) === 'piano' ? h('button', { class: 'icon tiny', text: 'oct +', onclick: () => { N.keyOct = Math.min(96, N.keyOct + 12); N.render(); } }) : null,
      recBtn,
      h('button', { class: 'ghost small', text: 'Clear', onclick: () => { N.taps = []; N.bigNote.textContent = ''; N.tapLine.textContent = 'Tapped: -'; } }),
      h('button', { class: 'ghost small', text: 'Send to Claude', onclick: () => N.ask() })));
    let left;
    const mode = ton ? N.inputMode(L) : null;
    if (ton) info.prepend(h('div', { class: 'modesw', title: 'How to play this lane' }, ['piano', 'guitar'].map(md => h('button', { class: md === mode ? 'on' : '', text: md === 'piano' ? 'Piano' : 'Guitar', onclick: () => { N.modes[L.id] = md; N.render(); } }))));
    if (mode === 'guitar') left = N.fretboard(L);
    else if (ton) {
      const kb = h('div', { class: 'kb' }); N.kb = kb; const lo = N.keyOct, hi = lo + (document.getElementById('left').classList.contains('notesbig') ? 36 : 29), sc = N.scale();
      const whites = []; for (let m = lo; m <= hi; m++) if (!isBlack(m)) whites.push(m);
      const ww = 100 / whites.length; N.keyEls = {};
      whites.forEach((m, i) => { const q = QWERTY[m - lo]; const k = h('div', { class: 'w' + (sc && sc.set.has(m % 12) ? ' inkey' : '') + (sc && m % 12 === sc.root ? ' root' : ''), style: `left:${i * ww}%;width:${ww}%`, 'data-m': m, text: App.noteName(m) }); if (q) k.prepend(h('span', { class: 'qk', text: q.toUpperCase() })); kb.append(k); N.keyEls[m] = k; });
      for (let m = lo; m <= hi; m++) if (isBlack(m)) { const i = whites.indexOf(m - 1); if (i < 0) continue; const q = QWERTY[m - lo]; const k = h('div', { class: 'b' + (sc && sc.set.has(m % 12) ? ' inkey' : ''), style: `left:${(i + 1) * ww - ww * 0.3}%;width:${ww * 0.6}%`, 'data-m': m, text: App.noteName(m) }); if (q) k.prepend(h('span', { class: 'qk', text: q.toUpperCase() })); kb.append(k); N.keyEls[m] = k; }
      kb.addEventListener('pointerdown', e => { const k = e.target.closest('[data-m]'); if (!k) return; e.preventDefault(); N.tap(+k.dataset.m); k.classList.add('down'); setTimeout(() => k.classList.remove('down'), 160); });
      left = kb;
    } else {
      const rows = N.drumRows(L), pads = h('div', { class: 'pads' }); N.padEls = {};
      rows.forEach((inst, i) => { const p = h('div', { class: 'pad', 'data-inst': inst }, h('span', { text: App.instLabel(inst) }), h('small', { text: 'key ' + (i + 1) })); p.addEventListener('pointerdown', e => { e.preventDefault(); N.tapDrum(inst); }); pads.append(p); N.padEls[inst] = p; });
      left = pads;
    }
    box.append(left, info);
  },
  modes: {},
  isGuitar(L) { const t = L.events.filter(e => App.tonal(e.i)); return t.length ? t.filter(e => D.CATALOG[e.i] && D.CATALOG[e.i].cat === 'Guitar').length > t.length / 2 : (D.CATALOG[L.inst] || {}).cat === 'Guitar'; },
  inputMode(L) { return N.modes[L.id] || (N.isGuitar(L) ? 'guitar' : 'piano'); },
  // a real guitar neck: 6 strings, 15 frets, note names on every fret, the beat's notes marked
  fretboard(L) {
    const sc = N.scale(), its = N.items(), used = new Set(its.map(it => it.m)), sel = new Set(N.selected().map(it => it.m));
    if (!N.shape || N.shape.length !== 6) N.shape = [0, 0, 0, 0, 0, 0];
    const fb = h('div', { class: 'fb', style: `--lc:${L.color};grid-template-columns:30px 0.75fr ${Array.from({ length: FRETS }, (_, i) => Math.pow(0.955, i).toFixed(3) + 'fr').join(' ')}` });
    N.fbCells = {};
    fb.append(h('div', { class: 'hd', text: '' }), h('div', { class: 'hd', text: 'open' }));
    for (let f = 1; f <= FRETS; f++) fb.append(h('div', { class: 'hd' + (INLAY.includes(f) ? ' inlay' : '') + (f === 12 ? ' inlay inlay2' : ''), text: String(f) }));
    for (let s = 0; s < 6; s++) {
      const lab = h('button', { class: 'sl' + (N.shape[s] == null ? ' mute' : ''), text: STRING_NAMES[s], title: `${App.noteName(TUNING[s])} string. Click to leave it out of the strum.`, onclick: () => { N.shape[s] = N.shape[s] == null ? 0 : null; N.render(); } });
      fb.append(lab);
      for (let f = 0; f <= FRETS; f++) {
        const m = TUNING[s] + f, pc = ((m % 12) + 12) % 12;
        const c = h('div', { class: 'c' + (f === 0 ? ' open' : '') + (sc && sc.set.has(pc) ? ' inkey' : '') + (used.has(m) ? ' used' : '') + (sel.has(m) ? ' sel' : '') + (N.shape[s] === f ? ' fretted' : ''),
          style: `--sw:${(0.8 + s * 0.35).toFixed(2)}px`, 'data-s': s, 'data-f': f, title: `${App.noteName(m)} · ${STRING_NAMES[s]} string fret ${f}` }, h('span', { text: App.noteName(m) }));
        fb.append(c); N.fbCells[s + ':' + f] = c;
      }
    }
    fb.addEventListener('pointerdown', e => {
      const c = e.target.closest('.c'); if (!c) return; e.preventDefault();
      const s = +c.dataset.s, f = +c.dataset.f; N.pluck(s, f);
    });
    const tools = h('div', { class: 'fbtools' },
      h('button', { class: 'ghost small', text: 'Strum ↓', title: 'Strum the held shape from the low string up (Q)', onclick: () => N.strum(1) }),
      h('button', { class: 'ghost small', text: 'Strum ↑', title: 'Strum from the high string down', onclick: () => N.strum(-1) }),
      h('button', { class: 'ghost small', text: 'Open strings', onclick: () => { N.shape = [0, 0, 0, 0, 0, 0]; N.render(); } }),
      sel.size ? h('button', { class: 'ghost small', text: 'Hold selected notes', title: 'Put the selected notes on the neck as a shape you can strum', onclick: () => { N.shapeFrom([...sel]); N.render(); } }) : null);
    return h('div', {}, fb, tools);
  },
  pluck(s, f) {
    const m = TUNING[s] + f; N.shape[s] = f;
    for (const [k, el] of Object.entries(N.fbCells || {})) { const [ks, kf] = k.split(':').map(Number); if (ks === s) el.classList.toggle('fretted', kf === f); }
    const el = N.fbCells && N.fbCells[s + ':' + f]; if (el) { el.classList.add('down'); setTimeout(() => el.classList.remove('down'), 180); }
    const lab = el && el.parentNode && el.parentNode.querySelectorAll('.sl')[s]; if (lab) lab.classList.remove('mute');
    N.tap(m, `${STRING_NAMES[s]} string fret ${f}`);
  },
  // place notes on the neck the way a guitarist would: each on its own string, in the tightest hand position
  shapeFrom(ms) {
    ms = [...new Set(ms)].sort((a, b) => a - b).slice(0, 6); let best = null;
    const go = (i, used, frets) => {
      if (i === ms.length) { const fr = frets.filter(f => f > 0), span = fr.length ? Math.max(...fr) - Math.min(...fr) : 0, low = fr.length ? Math.min(...fr) : 0, score = span * 10 + low;
        if (span <= 4 && (!best || score < best.score)) best = { score, map: used.slice() }; return; }
      for (let s = 5; s >= 0; s--) { if (used[s] != null) continue; const f = ms[i] - TUNING[s]; if (f < 0 || f > FRETS) continue; if (i && s >= used.lastS) continue;
        used[s] = f; const prev = used.lastS; used.lastS = s; go(i + 1, used, frets.concat(f)); used.lastS = prev; used[s] = null; }
    };
    const u = [null, null, null, null, null, null]; u.lastS = 6; go(0, u, []);
    N.shape = best ? best.map.slice(0, 6) : N.shape; if (!best) App.toast('Those notes do not fit one hand position');
  },
  strum(dir) {
    const L = N.L(); if (!L) return; const strs = [5, 4, 3, 2, 1, 0].filter(s => N.shape[s] != null); if (!strs.length) return;
    if (dir < 0) strs.reverse(); const ms = strs.map(s => TUNING[s] + N.shape[s]), bs = S.P.barSec;
    const names = ms.map(App.noteName); N.taps.push('[' + names.join(' ') + ']'); if (N.taps.length > 16) N.taps.shift();
    N.bigNote.textContent = names.join(' '); N.tapLine.textContent = 'Tapped: ' + N.taps.join(' ');
    const ct = N.template(L, N.from, null, true), at = S.playing ? App.pos() : (ct ? ct.t : N.from);
    let evs;
    if (ct && ct.a.notes) { const a = structuredClone(ct.a); a.notes = ms; a.strum = STRUM_GAP; evs = [{ i: ct.i, a, fx: ct.fx, p: ct.p }]; }
    else evs = ms.flatMap((m, k) => N.keyEvents(L, m).evs.map(e => Object.assign({}, e, { p: e.p.map(p => [p[0] + k * STRUM_GAP / bs, p[1], p[2], p[3]]) })));
    App.audition(L.id, evs, at);
    strs.forEach((s, k) => setTimeout(() => { const el = N.fbCells && N.fbCells[s + ':' + N.shape[s]]; if (el) { el.classList.add('down'); setTimeout(() => el.classList.remove('down'), 160); } }, k * STRUM_GAP * 1000));
    if (N.rec && S.playing && !S.ab) { const t = Math.round(App.pos() / N.snap) * N.snap; if (ct && ct.a.notes) N.add(t, null, null, ms); else ms.forEach(m => N.add(t, m)); }
  },
  tap(m, where) {
    const L = N.L(); if (!L) return; const name = App.noteName(m);
    if (where) N.bigNote.textContent = name + ' · ' + where;
    N.taps.push(name); if (N.taps.length > 16) N.taps.shift(); if (!where) N.bigNote.textContent = name; N.tapLine.textContent = 'Tapped: ' + N.taps.join(' ');
    const sel = N.selected();
    if (sel.length === 1 && sel[0].m != null && App.laneTonal(L)) { N.setPitch(sel[0], m); }
    const k = N.keyEvents(L, m); App.audition(L.id, k.evs, S.playing ? App.pos() : k.t);
    if (N.rec && S.playing && !S.ab) { const t = Math.round(App.pos() / N.snap) * N.snap; N.add(t, m); }
  },
  tapDrum(inst) {
    const L = N.L(); const tp = N.template(L, N.from, inst); if (tp) App.audition(L.id, [tp], S.playing ? App.pos() : tp.t); else App.preview(inst, {}, 1);
    const p = N.padEls && N.padEls[inst]; if (p) { p.classList.add('down'); setTimeout(() => p.classList.remove('down'), 140); }
    N.taps.push(App.instLabel(inst)); if (N.taps.length > 16) N.taps.shift(); N.bigNote.textContent = App.instLabel(inst); N.tapLine.textContent = 'Tapped: ' + N.taps.join(' ');
    if (N.rec && S.playing && !S.ab) { const t = Math.round(App.pos() / N.snap) * N.snap; N.add(t, null, inst); }
  },
  key(e) {
    if (S.tab !== 'notes' || e.metaKey || e.ctrlKey || e.altKey) return; const L = N.L(); if (!L) return;
    if (e.key === 'Delete' || e.key === 'Backspace') { if (N.sel.size) { e.preventDefault(); N.del(); } return; }
    if (e.key === 'Escape') { N.sel.clear(); N.render(); return; }
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { if (N.sel.size) { e.preventDefault(); N.transposeSel((e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 12 : 1)); } return; }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { if (N.sel.size) { e.preventDefault(); N.nudgeSel((e.key === 'ArrowRight' ? 1 : -1) * N.snap); } return; }
    if (e.repeat) return;
    const ton = App.laneTonal(L), k = e.key.toLowerCase();
    if (ton && k === 'q' && N.inputMode(L) === 'guitar') { N.strum(1); return; }
    if (ton) {
      if (k === 'z') { N.keyOct = Math.max(12, N.keyOct - 12); N.render(); return; } if (k === 'x') { N.keyOct = Math.min(96, N.keyOct + 12); N.render(); return; }
      const i = QWERTY.indexOf(k); if (i < 0) return; const m = N.keyOct + i; N.tap(m); const el = N.keyEls && N.keyEls[m]; if (el) el.classList.add('down'); N.down.add(m);
    } else { const i = parseInt(k, 10); const rows = N.drumRows(L); if (i >= 1 && i <= rows.length) N.tapDrum(rows[i - 1]); }
  },
  keyUp(e) { const i = QWERTY.indexOf(e.key.toLowerCase()); if (i < 0) return; const m = N.keyOct + i; const el = N.keyEls && N.keyEls[m]; if (el) el.classList.remove('down'); N.down.delete(m); },
};
})();
