// Timeline: sections, ruler, colored instrument lanes with blocks and enter/exit/build/fade arrows, playhead.
(function () {
const App = window.App, S = App.S, $ = App.$, h = App.h;
const HEAD = () => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--head-w')) || 196;
const hexA = (hex, a) => { const n = parseInt(hex.slice(1), 16); return `rgba(${n >> 16 & 255},${n >> 8 & 255},${n & 255},${a})`; };
const ARROW = { enter: ['↑', 'enters'], build: ['↗', 'builds'], exit: ['↓', 'exits'], fade: ['↘', 'fades out'] };

const TL = App.TL = {
  init() {
    $('#zoomIn').onclick = () => TL.zoom(1.5); $('#zoomOut').onclick = () => TL.zoom(1 / 1.5); $('#zoomFit').onclick = () => { TL.fit(); TL.render(); };
    $('#tlScroll').addEventListener('wheel', e => { if (e.ctrlKey || e.metaKey) { e.preventDefault(); TL.zoom(e.deltaY < 0 ? 1.15 : 1 / 1.15, e.clientX); } }, { passive: false });
    // ruler: click to jump, drag to select a range of bars
    $('#ruler').addEventListener('mousedown', e => {
      const x0 = e.clientX, b0 = TL.barAt(e.clientX); let moved = false;
      const mv = ev => { if (Math.abs(ev.clientX - x0) > 4) { moved = true; const b1 = TL.barAt(ev.clientX); const a = Math.floor(Math.min(b0, b1)), b = Math.ceil(Math.max(b0, b1)); App.setRange([Math.max(0, a), Math.min(S.P.bars, Math.max(a + 1, b))]); } };
      const up = ev => { removeEventListener('mousemove', mv); removeEventListener('mouseup', up); if (!moved) App.seek(TL.barAt(ev.clientX)); };
      addEventListener('mousemove', mv); addEventListener('mouseup', up);
    });
  },
  barAt(clientX) { const r = $('#tlInner').getBoundingClientRect(); return Math.max(0, Math.min(S.P.bars, (clientX - r.left - HEAD()) / S.ppb)); },
  fit() { const w = $('#tlScroll').clientWidth - HEAD() - 14; S.ppb = Math.max(5, w / S.P.bars); },
  zoom(f, clientX) {
    const sc = $('#tlScroll'), anchorBar = clientX != null ? TL.barAt(clientX) : (sc.scrollLeft + sc.clientWidth / 2 - HEAD()) / S.ppb;
    const px = clientX != null ? clientX - sc.getBoundingClientRect().left : sc.clientWidth / 2;
    S.ppb = Math.max(4, Math.min(120, S.ppb * f)); TL.render(); sc.scrollLeft = HEAD() + anchorBar * S.ppb - px;
  },
  scrollTo(bar) { const sc = $('#tlScroll'), x = HEAD() + bar * S.ppb; if (x < sc.scrollLeft + HEAD() || x > sc.scrollLeft + sc.clientWidth - 40) sc.scrollLeft = x - HEAD() - 40; },
  render() {
    if (!S.P) return;
    $('#tlInner').style.width = (HEAD() + S.P.bars * S.ppb + 16) + 'px';
    TL.drawSections(); TL.drawRuler(); TL.renderLanes(); TL.drawSelection(); TL.playhead(App.pos());
  },
  drawSections() {
    const P = S.P, strip = $('#secStrip'); strip.replaceChildren();
    P.sections.forEach((s, i) => {
      const d = h('div', { class: 'sec' + (S.sel.sec === i ? ' sel' : ''), title: `${s.name}: ${App.barsTxt(s.start, s.end)}. Click to select, double-click to rename, drag the right edge to resize.`,
        style: `left:${s.start * S.ppb + 1}px;width:${Math.max(6, (s.end - s.start) * S.ppb - 3)}px` }, h('span', { text: s.name }));
      d.onclick = e => { if (e.detail > 1) return; App.selectSection(i); };
      d.ondblclick = () => TL.rename(i, d);
      if (i < P.sections.length - 1) { const g = h('div', { class: 'grip' }); g.onmousedown = e => TL.resizeSection(i, e); g.onclick = e => e.stopPropagation(); d.append(g); }
      strip.append(d);
    });
  },
  rename(i, d) {
    const s = S.P.sections[i], inp = h('input', { value: s.name, maxlength: 28 });
    d.replaceChildren(inp); inp.focus(); inp.select();
    const done = async ok => { const v = inp.value.trim(); inp.onblur = null; if (ok && v && v !== s.name) { await App.edit('Rename section', () => { S.tx.meta = true; S.P.sections[i].name = v; }); App.addChange({ by: 'you', what: `Renamed section to "${v}"`, from: s.start, to: s.end }); } TL.drawSections(); App.Claude.renderContext(); };
    inp.onkeydown = e => { if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); e.stopPropagation(); };
    inp.onblur = () => done(true);
  },
  resizeSection(i, e) {
    e.preventDefault(); e.stopPropagation();
    if (S.tx) { App.toast('Claude is still editing. Wait a moment.'); return; }
    const P = S.P; App.begin('Resize section'); S.tx.meta = true;
    const a = P.sections[i], b = P.sections[i + 1], orig = a.end;
    const mv = ev => { const bar = Math.round(TL.barAt(ev.clientX)); const v = Math.max(a.start + 1, Math.min(b.end - 1, bar)); a.end = v; b.start = v; TL.drawSections(); };
    const up = async () => { removeEventListener('mousemove', mv); removeEventListener('mouseup', up);
      if (a.end === orig) { S.tx = null; return; }
      await App.commit(); if (S.sel.sec === i || S.sel.sec === i + 1) App.selectSection(S.sel.sec, false);
      App.addChange({ by: 'you', what: `Moved the border between ${a.name} and ${b.name} to bar ${a.end + 1}`, from: a.start, to: b.end, why: 'Section labels only. The music did not move.' }); };
    addEventListener('mousemove', mv); addEventListener('mouseup', up);
  },
  drawRuler() {
    const P = S.P, r = $('#ruler'); r.replaceChildren();
    const step = [1, 2, 4, 8, 16].find(k => k * S.ppb >= 26) || 16;
    for (let b = 0; b <= P.bars; b += step) r.append(h('div', { class: 'tick' + (b % (step * 2) === 0 || step >= 4 ? ' major' : ''), style: `left:${b * S.ppb}px`, text: b < P.bars ? String(b + 1) : '' }));
    const lr = App.loopRange(); if (lr) r.append(h('div', { class: 'loopband', style: `left:${lr[0] * S.ppb}px;width:${(lr[1] - lr[0]) * S.ppb}px` }));
  },
  renderLanes() {
    const box = $('#lanes'), P = S.P; box.replaceChildren(); TL.heads = {};
    const gridBg = `repeating-linear-gradient(90deg, rgba(255,255,255,.045) 0 1px, transparent 1px ${4 * S.ppb}px)`;
    for (const L of P.lanes) {
      const row = h('div', { class: 'lane', 'data-lane': L.id });
      const head = TL.head(L); row.append(head);
      const track = h('div', { class: 'ltrack', style: `background:${gridBg}` });
      const A = S.act[L.id] || App.activity(L);
      for (const B of A.blocks) track.append(TL.block(L, A, B));
      track.ondblclick = e => { if (e.target === track) { App.selectLane(L.id); const b = TL.barAt(e.clientX); App.setBig(true); App.Notes.openAt(L.id, b); } };
      row.append(track); box.append(row);
    }
    TL.renderHeads();
  },
  head(L) {
    const insts = [...new Set(L.events.map(e => e.i || 'clip'))].map(App.instLabel);
    const head = h('div', { class: 'lhead', 'data-pop': '1', title: 'Click for details' },
      h('span', { class: 'ldot', style: `background:${L.color}` }),
      h('div', { class: 'lname' }, h('div', { class: 'n', text: L.name }), h('div', { class: 's', text: insts.join(' · ') || App.instLabel(L.inst) + ' (empty)' })),
      h('div', { class: 'lbtns' },
        h('button', { class: 'ms m', text: 'M', title: 'Mute', onclick: e => { e.stopPropagation(); App.setMuteSolo('mute', L.id); } }),
        h('button', { class: 'ms s', text: 'S', title: 'Solo', onclick: e => { e.stopPropagation(); App.setMuteSolo('solo', L.id); } })));
    head.onclick = () => { App.selectLane(L.id); App.Lib.lanePop(L, head); };
    TL.heads[L.id] = head; return head;
  },
  renderHeads() {
    const anySolo = S.P.lanes.some(l => S.solo[l.id]);
    document.querySelectorAll('#lanes .lane').forEach(row => {
      const id = row.dataset.lane, audible = !S.mute[id] && (!anySolo || S.solo[id]);
      row.classList.toggle('sel', S.sel.lane === id); row.classList.toggle('muted', !audible);
      row.querySelector('.ms.m').classList.toggle('on', !!S.mute[id]); row.querySelector('.ms.s').classList.toggle('on', !!S.solo[id]);
    });
  },
  block(L, A, B) {
    const P = S.P, x = B.start * S.ppb, w = Math.max(3, (B.end - B.start) * S.ppb - 2), RES = 4;
    const hi = S.highlight && S.highlight.ranges.some(r => (!r.lane || r.lane === L.id) && r.from < B.end && r.to > B.start);
    const d = h('div', { class: 'blk' + (hi ? ' changed' : ''), 'data-pop': '1', style: `left:${x + 1}px;width:${w}px;background:${hexA(L.color, 0.13)};border:1px solid ${hexA(L.color, 0.45)}` });
    // intensity shape
    const n = (B.end - B.start) * RES, H = 30; let path = `M0 ${H}`;
    for (let k = 0; k < n; k++) { const v = A.v[B.start * RES + k], xx = (k + 0.5) / n * 100; path += ` L${xx.toFixed(2)} ${(H - v * (H - 3)).toFixed(2)}`; }
    path += ` L100 ${H} Z`;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('viewBox', `0 0 100 ${H}`); svg.setAttribute('preserveAspectRatio', 'none');
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', path); p.setAttribute('fill', hexA(L.color, 0.5)); svg.append(p); d.append(svg);
    const secName = bar => { const i = App.secAt(bar); return i >= 0 ? P.sections[i].name : ''; };
    const inA = ARROW[B.inArrow], outA = ARROW[B.outArrow];
    const inTitle = B.inArrow === 'build' ? `${L.name} builds from bar ${B.start + 1} to ${B.buildTo} (${secName(B.start)})` : `${L.name} enters at bar ${B.start + 1} (${secName(B.start)})`;
    const outTitle = B.outArrow === 'fade' ? `${L.name} fades out from bar ${B.fadeFrom + 1} to ${B.end}` : (B.end >= P.bars ? `${L.name} plays to the end` : `${L.name} stops after bar ${B.end} (${secName(B.end - 1)})`);
    if (w > 14 || B.start > 0) d.append(h('span', { class: 'arrow in', style: `color:${L.color}`, title: inTitle, text: inA[0] }));
    if (w > 26 && B.end < P.bars) d.append(h('span', { class: 'arrow out', style: `color:${L.color}`, title: outTitle, text: outA[0] }));
    d.title = `${L.name}: ${App.barsTxt(B.start, B.end)}. Click for details, double-click to edit the notes.`;
    d.onclick = e => { if (e.detail > 1) return; App.selectLane(L.id); App.Lib.lanePop(L, d, B); };
    d.ondblclick = e => { App.selectLane(L.id); const b = TL.barAt(e.clientX); App.setBig(true); App.Notes.openAt(L.id, b); };
    return d;
  },
  drawSelection() {
    const ov = $('#selOverlay'), r = S.sel.range;
    document.querySelectorAll('#secStrip .sec').forEach((d, i) => d.classList.toggle('sel', S.sel.sec === i));
    if (!r) { ov.style.display = 'none'; $('#selHint').textContent = 'Whole beat'; }
    else { ov.style.display = 'block'; ov.style.left = (HEAD() + r[0] * S.ppb) + 'px'; ov.style.width = ((r[1] - r[0]) * S.ppb) + 'px';
      $('#selHint').textContent = (S.sel.sec != null ? S.P.sections[S.sel.sec].name + ' · ' : '') + App.barsTxt(r[0], r[1]); }
    TL.drawRuler();
  },
  playhead(pos) {
    const ph = $('#playhead'); ph.style.left = (HEAD() + pos * S.ppb) + 'px';
    if (S.playing && !TL._userScroll) { const sc = $('#tlScroll'), x = HEAD() + pos * S.ppb; if (x > sc.scrollLeft + sc.clientWidth - 30 || x < sc.scrollLeft + HEAD()) sc.scrollLeft = x - HEAD() - 20; }
  },
};
})();
