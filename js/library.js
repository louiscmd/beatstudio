// Instrument library (browse, preview, add, replace) and the lane popover with its explanation and placements.
(function () {
const App = window.App, S = App.S, $ = App.$, h = App.h, D = App.D;
const CATS = ['All', 'Keys', 'Pads', 'Lead', 'Guitar', 'Bass', 'Drums', 'FX'];
const PALETTE = ['#a78bfa', '#7dd3fc', '#5eead4', '#fbbf24', '#f9a8d4', '#86efac', '#fdba74', '#c4b5fd', '#93c5fd', '#fca5a5', '#bef264', '#67e8f9'];
const DEF_PITCH = { Keys: 60, Pads: 60, Lead: 69, Guitar: 55, Bass: 36 };
const ARW = { enter: '↑ enters', build: '↗ builds', exit: '↓ exits', fade: '↘ fades' };

const median = a => { const s = a.slice().sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };
const rms = out => { const x = out.L, n = Math.min(x.length, 44100 * 1.2); let s = 0; for (let i = 0; i < n; i++) s += x[i] * x[i]; return Math.sqrt(s / Math.max(1, n)); };
const rootMidi = () => { const m = /^([A-G][b#]?)/.exec(String(S.P.key || 'C')); return m ? D.parseNote(m[1] + '3') : 48; };

const Lib = App.Lib = {
  cat: 'All',
  init() { Lib.box = $('#tab-library'); },
  render() {
    const top = h('div', { class: 'lib-top' }, CATS.map(c => h('button', { class: 'chip' + (Lib.cat === c ? ' on' : ''), text: c, onclick: () => { Lib.cat = c; Lib.render(); } })),
      Lib.targetEl = h('span', { class: 'target' }));
    Lib.grid = h('div', { class: 'lib-grid' });
    Lib.box.replaceChildren(h('div', { class: 'lib' }, top, Lib.grid));
    Lib.renderUsed(); Lib.renderTarget();
  },
  renderTarget() {
    if (!Lib.targetEl) return; const L = S.sel.lane && App.lane(S.sel.lane);
    Lib.targetEl.textContent = L ? 'Selected lane: ' + L.name : 'Select a lane to replace its sound';
    Lib.renderUsed();
  },
  renderUsed() {
    if (!Lib.grid || !S.P) return; const L = S.sel.lane && App.lane(S.sel.lane);
    const used = {}; for (const l of S.P.lanes) for (const i of new Set(l.events.map(e => e.i))) (used[i] = used[i] || []).push(l.name);
    const ids = Object.keys(D.CATALOG).filter(k => Lib.cat === 'All' || D.CATALOG[k].cat === Lib.cat);
    Lib.grid.replaceChildren(...ids.map(id => {
      const c = D.CATALOG[id];
      return h('div', { class: 'card' },
        h('div', { class: 'top' }, h('button', { class: 'pv', text: '▶', title: 'Preview', onclick: () => Lib.preview(id) }),
          h('div', {}, h('div', { class: 'nm', text: c.label }), h('div', { class: 'ct', text: c.cat + (c.tonal ? ' · pitched' : '') }))),
        used[id] ? h('div', { class: 'used', text: 'In this beat: ' + used[id].join(', ') }) : null,
        h('div', { class: 'acts' },
          h('button', { class: 'ghost small', disabled: !L || L.inst === 'clip', text: L ? 'Use for ' + L.name : 'Replace…', title: L ? `Swap ${L.name}'s sound to ${c.label}. Its notes stay.` : 'Select a lane first', onclick: () => Lib.replace(L.id, id, null, 'you') }),
          h('button', { class: 'ghost small', text: '+ New lane', title: 'Add an empty lane with this sound, then tap or draw its notes', onclick: () => Lib.addLane(id, null, 'you') })));
    }));
  },
  pitchFor(id) {
    const L = S.sel.lane && App.lane(S.sel.lane), cat = D.CATALOG[id].cat;
    const ps = L ? L.events.flatMap(App.pitches) : []; let m = ps.length ? Math.round(median(ps)) : (DEF_PITCH[cat] ?? 60);
    if (cat === 'Bass' && m > 52) m -= 24; if (cat !== 'Bass' && m < 40) m += 24; return m;
  },
  preview(id) {
    const c = D.CATALOG[id], a = Object.assign({}, c.def);
    if (c.tonal) { const m = Lib.pitchFor(id); if (c.chord) a.notes = [m, m + 7, m + 12]; else a.m = m; }
    App.preview(id, a, 1);
  },
  // swap a lane's sound, keeping its notes; level matched by ear-ish (RMS of a typical note)
  replace(laneId, inst, onlySound, by, why, effect) {
    const L = App.lane(laneId); if (!L) throw new Error('No lane ' + laneId);
    const c = D.CATALOG[inst]; if (!c) throw new Error('Unknown instrument ' + inst);
    const evs = L.events.filter(e => !e.clip && (!onlySound || e.i === onlySound)); if (!evs.length && L.events.length) throw new Error('No ' + onlySound + ' notes in ' + L.name);
    const oldLabel = [...new Set(evs.map(e => App.instLabel(e.i)))].join(' + ') || App.instLabel(L.inst);
    const ps = evs.flatMap(App.pitches), med = ps.length ? Math.round(median(ps)) : rootMidi();
    let ratio = 1;
    try {
      const ref = evs.find(e => App.pitches(e).includes(med)) || evs[0];
      if (ref) {
        const na = Object.assign({}, c.def); if (c.tonal) { if (c.chord) na.notes = [med]; else na.m = med; } if (ref.a && ref.a.dur && na.dur != null) na.dur = ref.a.dur;
        const oa = Object.assign({}, ref.a); ratio = Math.max(0.05, Math.min(20, rms(D.render(ref.i, oa)) / Math.max(1e-6, rms(D.render(inst, na)))));
      }
    } catch (e) { ratio = 1; }
    const convert = e => {
      if (e.clip || (onlySound && e.i !== onlySound)) return [e];
      const p = e.p.map(x => [x[0], x[1], x[2], +(x[3] * ratio).toFixed(4)]);
      const base = Object.assign({}, c.def); for (const k of Object.keys(base)) if (base[k] === null) delete base[k];
      if (e.a && e.a.dur != null && base.dur != null) base.dur = e.a.dur;
      if (!c.tonal) return [{ id: e.id, t: e.t, i: inst, a: base, p }];
      let pit = App.pitches(e); if (!pit.length) pit = [rootMidi()];
      if (D.CATALOG[inst].cat === 'Bass') pit = [Math.min(...pit)];
      if (c.chord) return [{ id: e.id, t: e.t, i: inst, a: Object.assign(base, { notes: pit.slice() }), p }];
      return pit.map((m, k) => ({ id: k ? App.newId() : e.id, t: e.t, i: inst, a: Object.assign({}, base, { m }), p: p.map(x => x.slice()) }));
    };
    const run = () => { const W = App.w(laneId); W.events = W.events.flatMap(convert); if (!onlySound) W.inst = inst; };
    const rec = () => App.addChange({ by, lane: laneId, what: `${L.name}: ${oldLabel} → ${c.label}`, from: 0, to: S.P.bars,
      why: why || 'Swapped from the instrument library.', effect: effect || 'Same notes and timing with a new sound. Level matched to the old one.' });
    if (S.tx && S.tx.claude) { run(); rec(); return { lane: laneId, from: oldLabel, to: c.label, level_ratio: +ratio.toFixed(2) }; }
    App.edit(`Replace ${L.name} sound`, run).then(ok => { if (ok) { rec(); App.toast(`${L.name} now plays ${c.label}`); } });
    return null;
  },
  addLane(inst, name, by, role, why) {
    const c = D.CATALOG[inst]; if (!c) throw new Error('Unknown instrument ' + inst);
    const P = S.P; let base = (name || c.label).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'lane', id = base, k = 2;
    while (P.lanes.some(l => l.id === id)) id = base + '-' + k++;
    const used = new Set(P.lanes.map(l => l.color)), color = PALETTE.find(x => !used.has(x)) || PALETTE[P.lanes.length % PALETTE.length];
    const rev = P.reverbs && P.reverbs[0] ? P.reverbs[0].id : null, chain = {};
    if (c.hpf) chain.hp = [c.hpf, 2]; if (c.lpf) chain.lp = [c.lpf, 2]; if (rev && c.cat !== 'Bass' && c.cat !== 'Drums') chain.send = { [rev]: 0.25 };
    const lane = { id, name: name || c.label, role: role || c.cat, inst, color, why: why || 'Added by you from the instrument library.', chain, params: { volume: 1, reverb: 1, brightness: 1 }, events: [] };
    const run = () => { P.lanes = P.lanes.concat([lane]); };
    if (S.tx && S.tx.claude) { run(); return lane; }
    App.edit('Add lane ' + lane.name, run).then(ok => {
      if (!ok) return; App.addChange({ by: 'you', lane: id, what: `Added a new lane: ${lane.name}`, from: 0, to: P.bars, why: lane.why, effect: 'Empty for now. Tap or draw its notes in Notes & keys.' });
      App.selectLane(id); App.setBig(true); App.Notes.openAt(id, S.sel.range ? S.sel.range[0] : 0); App.toast(`${lane.name} added. Double-click in the roll or press Rec and tap.`);
    });
    return lane;
  },
  removeLane(id, by, why, effect) {
    const L = App.lane(id); if (!L) throw new Error('No lane ' + id);
    const run = () => { S.P.lanes = S.P.lanes.filter(l => l.id !== id); };
    const rec = () => App.addChange({ by, laneName: L.name, what: `Removed ${L.name}`, from: 0, to: S.P.bars, why: why || 'Removed by hand.', effect: effect || 'That part is gone from the whole beat. Undo brings it back.' });
    if (S.tx && S.tx.claude) { run(); rec(); return; }
    App.edit('Remove ' + L.name, run).then(ok => { if (ok) { rec(); if (S.sel.lane === id) App.selectLane(null); App.closePop(); } });
  },
  // ---------- lane popover ----------
  lanePop(L, anchor, block) {
    const P = S.P, insts = [...new Set(L.events.map(e => e.i || 'clip'))];
    const sl = (label, key, min, max, step, fmt) => {
      const v = L.params[key] ?? 1, out = h('output', { text: fmt(v) });
      const inp = h('input', { type: 'range', min, max, step, value: v });
      inp.oninput = () => { out.textContent = fmt(+inp.value); if (key === 'volume' && App.E.G && App.E.G.lanes[L.id]) { const g = App.E.G.lanes[L.id]; g.vol.gain.value = g.base / (L.params.volume ?? 1) * +inp.value; } };
      inp.onchange = () => { const val = +inp.value; App.edit(`${L.name} ${label.toLowerCase()}`, () => { S.tx.light = key === 'volume'; App.w(L.id).params[key] = val; })
        .then(ok => { if (ok) App.addChange({ by: 'you', kind: 'param-' + key, lane: L.id, what: `${L.name} ${label.toLowerCase()} ${fmt(val)}`, from: 0, to: P.bars, why: 'Set by hand in the lane panel.' }); const NL = App.lane(L.id); if (NL) L = NL; }); };
      return h('div', { class: 'slider' }, h('span', { text: label }), inp, out);
    };
    const db = v => (v <= 0.001 ? '-∞' : (20 * Math.log10(v) >= 0 ? '+' : '') + (20 * Math.log10(v)).toFixed(1)) + ' dB';
    const pl = App.placements(L);
    const chs = S.changes.filter(c => c.lane === L.id).slice(0, 3);
    const node = h('div', {},
      h('h3', {}, h('span', { class: 'ldot', style: `background:${L.color}` }), L.name, h('button', { class: 'x', text: '×', onclick: () => App.closePop() })),
      h('div', { class: 'sub', text: `${L.role} · ${insts.map(App.instLabel).join(' + ')}` }),
      h('div', { class: 'sect' }, h('div', { class: 'lbl', text: 'Sound' }),
        h('div', { style: 'display:flex;gap:6px;flex-wrap:wrap' }, insts.filter(i => i !== 'clip').map(i => h('button', { class: 'ghost small', text: '▶ ' + App.instLabel(i), onclick: () => { const A = S.act[L.id], pk = A ? A.perBar.indexOf(Math.max(...A.perBar)) : 0; let e = null, bd = 1e9; for (const x of L.events) if (x.i === i && Math.abs(x.t - pk) < bd) { bd = Math.abs(x.t - pk); e = x; } e ? App.audition(L.id, [e], e.t) : App.preview(i, {}, 1); } })))),
      h('div', { class: 'sect' }, h('div', { class: 'lbl', text: 'Where it plays' }),
        pl.length ? pl.map(p => h('div', { class: 'place' + (block && block.start === p.start ? ' on' : '') }, h('span', { class: 'r', text: App.barsTxt(p.start, p.end) }), h('span', { text: p.secs.join(', ') }),
          h('span', { class: 'a', text: `${ARW[p.inArrow]}${p.inArrow === 'build' ? ' to bar ' + p.buildTo : ''} · ${p.end >= P.bars ? 'to the end' : ARW[p.outArrow]}` }))) : h('div', { class: 'a', text: 'Silent for now. Add notes in Notes & keys.' })),
      h('div', { class: 'sect' }, h('div', { class: 'lbl', text: 'Why it is here' }), h('div', { class: 'why', text: L.why || '-' })),
      chs.length ? h('div', { class: 'sect' }, h('div', { class: 'lbl', text: 'Latest changes' }), chs.map(c => h('div', { class: 'place' }, h('span', { class: 'r', text: App.barsTxt(c.from, c.to) }), h('span', { text: c.what })))) : null,
      h('div', { class: 'sect' }, h('div', { class: 'lbl', text: 'Mix' }),
        sl('Volume', 'volume', 0, 2, 0.01, db), sl('Brightness', 'brightness', 0.2, 1, 0.01, v => Math.round(v * 100) + '%'), sl('Reverb', 'reverb', 0, 2, 0.01, v => Math.round(v * 100) + '%')),
      h('div', { class: 'acts' },
        h('button', { class: 'ghost small toggle' + (S.solo[L.id] ? ' on' : ''), text: 'Solo', onclick: e => { App.setMuteSolo('solo', L.id); e.target.classList.toggle('on', !!S.solo[L.id]); } }),
        h('button', { class: 'ghost small toggle' + (S.mute[L.id] ? ' on' : ''), text: 'Mute', onclick: e => { App.setMuteSolo('mute', L.id); e.target.classList.toggle('on', !!S.mute[L.id]); } }),
        h('button', { class: 'ghost small', text: 'Edit notes', onclick: () => { App.closePop(); App.setBig(true); App.Notes.openAt(L.id, block ? block.start : (S.sel.range ? S.sel.range[0] : 0)); } }),
        h('button', { class: 'ghost small', text: 'Replace sound', onclick: () => { App.closePop(); App.showTab('library'); const c = App.cat(L.inst).cat; Lib.cat = CATS.includes(c) ? c : 'All'; Lib.render(); } }),
        h('button', { class: 'ghost small', text: 'Ask Claude', onclick: () => { App.closePop(); App.Claude.prefill(`${L.name}${S.sel.range ? ' in ' + App.barsTxt(S.sel.range[0], S.sel.range[1]) : ''}: `); } }),
        h('button', { class: 'ghost small', style: 'color:#fca5a5', text: 'Remove lane', onclick: e => App.menu(e.target, [{ note: `Remove ${L.name} from the whole beat? Undo can bring it back.` }, { label: 'Remove ' + L.name, danger: true, fn: () => Lib.removeLane(L.id, 'you') }, { label: 'Keep it', fn: () => {} }]), 'data-menu': '1' })));
    App.pop(anchor, node, L.id);
  },
};
})();
