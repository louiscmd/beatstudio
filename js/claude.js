// Claude as the producer: reads the arrangement, edits it through tools, explains every change.
(function () {
const App = window.App, S = App.S, $ = App.$, h = App.h, D = App.D;
const MAXN = 160;

// ---------- helpers ----------
const toT = (bar, beat = 1) => { const b = Number(bar), bt = Number(beat ?? 1); if (!isFinite(b) || b < 1) throw new Error('bar must be a number from 1'); if (!isFinite(bt) || bt < 1 || bt >= 5) throw new Error('beat must be between 1 and 4.99'); return (b - 1) + (bt - 1) / 4; };
const posOf = t => { const bar = Math.floor(t + 1e-6); return { bar: bar + 1, beat: +((t - bar) * 4 + 1).toFixed(3) }; };
const parseN = s => { if (typeof s === 'number') return s; const v = D.parseNote(String(s).trim().replace('♯', '#').replace('♭', 'b')); if (v == null) throw new Error(`Bad note name "${s}". Use names like F3 or Ab4`); return v; };
const laneOf = id => { const L = App.lane(id) || S.P.lanes.find(l => l.name.toLowerCase() === String(id).toLowerCase()); if (!L) throw new Error(`No lane "${id}". Lanes: ${S.P.lanes.map(l => l.id).join(', ')}`); return L; };
const need = (x, f) => { if (!x || !String(x).trim()) throw new Error(`Add "${f}" so Louis sees what you did and why`); };
const range = (a, b) => { const from = toT(a), to = toT(b) + 1; if (to <= from) throw new Error('to_bar must be at least from_bar'); if (from >= S.P.bars) throw new Error(`The beat has ${S.P.bars} bars`); return [from, Math.min(to, S.P.bars)]; };

const Claude = App.Claude = {
  msgs: [], busy: false, group: null,
  init() {
    // inside claude.ai the page asks Claude through the platform; on its own site (Vercel) through /api/claude
    Claude.sampleP = ((window.claude && claude.use) ? claude.use('sample').catch(() => null) : Promise.resolve(null))
      .then(s => (s ? ((Claude.mode = 'platform'), s) : Claude.apiProbe()));
    $('#clForm').onsubmit = e => { e.preventDefault(); Claude.send(); };
    $('#clInput').onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); Claude.send(); } };
    $('#clStop').onclick = () => { if (Claude.abort) Claude.abort.abort(); };
    $('#clNew').onclick = () => { if (Claude.busy) return; Claude.msgs = []; App.Store.saveChat(S.pid, []); Claude.render(); };
    Claude.sampleP.then(s => { Claude.sample = s; if (!s) { $('#clStatus').textContent = Claude.apiNote || 'Claude is not available in this view'; $('#clSend').disabled = true; } });
  },
  // ---------- Claude through the site's own server (/api/claude) ----------
  pass() { try { return localStorage.getItem('cbs-pass') || ''; } catch (e) { return Claude._pass || ''; } },
  setPass(v) { Claude._pass = v; try { v ? localStorage.setItem('cbs-pass', v) : localStorage.removeItem('cbs-pass'); } catch (e) { /* kept in memory */ } },
  async apiProbe() {
    try {
      const r = await fetch('api/claude', { method: 'GET', headers: { accept: 'application/json' } });
      if (!r.ok || !(r.headers.get('content-type') || '').includes('json')) return null;
      const d = await r.json();
      if (!d.configured) { Claude.apiNote = 'Claude needs ANTHROPIC_API_KEY and STUDIO_PASSWORD set on the server'; return null; }
      Claude.mode = 'api'; Claude.renderPass(); return Claude.apiSample;
    } catch (e) { return null; }
  },
  renderPass(msg) {
    let row = $('#clPass');
    if (Claude.mode !== 'api' || (Claude.pass() && !msg)) { if (row) row.remove(); return; }
    if (!row) { row = h('div', { id: 'clPass', class: 'cl-row' }); $('#clForm').prepend(row); }
    const inp = h('input', { type: 'password', placeholder: 'Studio password', autocomplete: 'current-password', style: 'flex:1;background:var(--raised);border:1px solid var(--line);border-radius:8px;padding:6px 9px;color:var(--text)' });
    const save = () => { if (!inp.value) return; Claude.setPass(inp.value); Claude.renderPass(); $('#clStatus').textContent = 'Unlocked'; };
    inp.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); save(); } };
    row.replaceChildren(inp, h('button', { type: 'button', class: 'ghost small', text: 'Unlock Claude', onclick: save }));
    if (msg) $('#clStatus').textContent = msg;
  },
  // same contract as the platform's sample(): runs the tool loop here, one server call per step
  async apiSample(input, { tools = [], onText, signal } = {}) {
    const defs = tools.map(t => ({ name: t.name, description: t.description, input_schema: t.inputSchema || { type: 'object', properties: {} } }));
    const msgs = (typeof input === 'string' ? [{ role: 'user', content: input }] : input).map(m => ({ role: m.role, content: m.content }));
    let shown = '', last = '';
    for (let step = 0; step < 16; step++) {
      const r = await fetch('api/claude', { method: 'POST', signal, headers: { 'content-type': 'application/json', 'x-studio-password': Claude.pass() }, body: JSON.stringify({ messages: msgs, tools: defs }) });
      const d = await r.json().catch(() => ({}));
      if (r.status === 401) { Claude.setPass(''); Claude.renderPass('Wrong password. Enter it again.'); throw { code: 'bad_password', message: 'Wrong studio password' }; }
      if (r.status === 429) throw { code: 'rate_limited', message: 'Too many requests' };
      if (!r.ok) throw { code: 'api', message: (d.error && (d.error.message || d.error)) || ('Server answered ' + r.status) };
      const blocks = d.content || [];
      last = blocks.filter(b => b.type === 'text').map(b => b.text).join('\n').trim();
      if (last) { shown = shown ? shown + '\n' + last : last; onText && onText({ text: shown }); }
      msgs.push({ role: 'assistant', content: blocks });
      const uses = blocks.filter(b => b.type === 'tool_use');
      if (d.stop_reason !== 'tool_use' || !uses.length) return { text: last || shown, truncated: d.stop_reason === 'max_tokens' };
      const results = [];
      for (const u of uses) {
        const t = tools.find(x => x.name === u.name);
        try { if (!t) throw new Error('Unknown tool ' + u.name); const out = await t.execute(u.input || {}); results.push({ type: 'tool_result', tool_use_id: u.id, content: JSON.stringify(out ?? { ok: true }) }); }
        catch (e) { results.push({ type: 'tool_result', tool_use_id: u.id, content: String((e && e.message) || e), is_error: true }); }
      }
      msgs.push({ role: 'user', content: results });
    }
    return { text: last || shown || 'I stopped after many steps. Tell me if you want me to keep going.' };
  },
  async load(pid) { Claude.msgs = (await App.Store.loadChat(pid)) || []; Claude.render(); Claude.renderContext(); },
  async clear() { Claude.msgs = []; await App.Store.saveChat(S.pid, []); Claude.render(); },
  prefill(t) { const i = $('#clInput'); if ($('#work').classList.contains('noclaude')) $('#work').classList.remove('noclaude'); i.value = t; i.focus(); i.setSelectionRange(t.length, t.length); },
  renderContext() {
    if (!S.P) return; const box = $('#clContext'), r = S.sel.range, L = S.sel.lane && App.lane(S.sel.lane);
    const chip = (txt, on, clear) => h('span', { class: 'ctx' + (on ? ' on' : '') }, txt, clear ? h('button', { text: '×', title: 'Clear', onclick: clear }) : null);
    box.replaceChildren(...[
      r ? chip((S.sel.sec != null ? S.P.sections[S.sel.sec].name + ' · ' : '') + App.barsTxt(r[0], r[1]), true, () => { S.sel.sec = null; S.sel.range = null; App.selChanged(); }) : chip('Whole beat', false),
      L ? chip('Lane: ' + L.name, true, () => App.selectLane(null)) : null,
      h('span', { class: 'ctx', text: r ? 'Claude stays inside the selection' : 'Select a section to keep changes there' })].filter(Boolean));
    Claude.renderSuggest();
  },
  renderSuggest() {
    const r = S.sel.range, L = S.sel.lane && App.lane(S.sel.lane), box = $('#clSuggest');
    let s;
    if (Claude.msgs.length > 2) s = [];
    else if (r && L) s = [`Simplify ${L.name} here`, `Make ${L.name} lower so my voice has room`, `Bring ${L.name} in one bar later`];
    else if (r) s = ['Make this part hit harder', 'Strip this part down to keys and 808', 'Make this part build up into the next one'];
    else if (L) s = [`Why is ${L.name} there?`, `Make ${L.name} simpler`, `Show me the notes of ${L.name} in the hook`];
    else s = ['Explain how this beat is built', 'Where does my voice have the most room?', 'Make the intro more spacious'];
    box.replaceChildren(...s.map(t => h('button', { text: t, onclick: () => { $('#clInput').value = t; Claude.send(); } })));
  },
  render() {
    const log = $('#clLog'); log.replaceChildren();
    if (!Claude.msgs.length) log.append(h('div', { class: 'welcome' },
      h('div', {}, h('b', { text: S.P ? S.P.name : 'Your beat' }), ' is loaded with every instrument as real notes.'),
      h('div', { style: 'margin-top:8px', text: 'Tell me what to change in normal words. I only touch what you ask for and I stay inside the section you select. Every change gets a card with where it happens and why so you can hear it or undo it.' })));
    for (const m of Claude.msgs) log.append(Claude.bubble(m));
    log.scrollTop = log.scrollHeight; Claude.renderSuggest();
  },
  bubble(m) {
    if (m.role === 'user') return h('div', { class: 'msg user', text: m.text });
    const b = h('div', { class: 'msg claude' + (m.err ? ' err' : '') }, h('div', { class: 'who', text: 'Claude' }));
    const body = h('div', { text: m.text || '' }); if (!m.text && m.pending) body.append(h('span', { class: 'thinking', text: 'Thinking…' }));
    b.append(body); m._body = body;
    if (m.tools && m.tools.length) b.append(...m.tools.map(t => h('div', { class: 'toolline', text: '· ' + t })));
    const cs = (m.changes || []).map(id => S.changes.find(c => c.id === id)).filter(Boolean);
    if (cs.length) b.append(h('div', { class: 'chgs' }, cs.map(App.Changes.card)));
    return b;
  },
  // ---------- context for the model ----------
  overview() {
    const P = S.P, r = S.sel.range, Lsel = S.sel.lane && App.lane(S.sel.lane);
    const lines = [];
    lines.push(`Beat: ${P.name}. ${P.bpm} BPM. Key ${P.key}. ${P.bars} bars of 4 beats (one bar = ${P.barSec.toFixed(2)} s).`);
    if (P.swing) lines.push(`Swing: ${P.swing} on 16ths.`);
    lines.push(`About: ${P.about}`); lines.push(`Harmony: ${P.harmony}`);
    lines.push('Sections: ' + P.sections.map(s => `${s.name} ${App.barsTxt(s.start, s.end)}`).join(' | '));
    lines.push('Lanes (id: name, sounds, where it plays, why):');
    for (const L of P.lanes) {
      const insts = [...new Set(L.events.map(e => e.i || 'clip'))];
      const pl = App.placements(L).map(p => `${App.barsTxt(p.start, p.end)}${p.inArrow === 'build' ? ' building to bar ' + p.buildTo : ''}${p.outArrow === 'fade' && p.end < P.bars ? ' fading from bar ' + (p.fadeFrom + 1) : ''}`).join(', ') || 'silent';
      const ps = L.events.flatMap(App.pitches); const rg = ps.length ? ` range ${App.noteName(Math.min(...ps))}-${App.noteName(Math.max(...ps))}` : '';
      const st = [S.mute[L.id] ? 'muted' : '', S.solo[L.id] ? 'solo' : '', (L.params.volume ?? 1) !== 1 ? 'volume ' + L.params.volume : '', (L.params.brightness ?? 1) !== 1 ? 'brightness ' + L.params.brightness : '', (L.params.reverb ?? 1) !== 1 ? 'reverb ' + L.params.reverb : ''].filter(Boolean).join(' ');
      const lv = L.levels && Object.keys(L.levels).length ? ' level changes on bars ' + Object.keys(L.levels).map(k => `${+k + 1}:${L.levels[k]}`).slice(0, 12).join(' ') : '';
      lines.push(`- ${L.id}: ${L.name} [${L.role}] ${insts.map(App.instLabel).join('+')} (${insts.join(',')})${rg}. Plays ${pl}.${st ? ' ' + st + '.' : ''}${lv} Why: ${L.why}`);
    }
    lines.push(r ? `SELECTION: ${S.sel.sec != null ? 'section "' + P.sections[S.sel.sec].name + '" ' : ''}${App.barsTxt(r[0], r[1])}. Keep every edit inside it unless Louis clearly asks for other bars.` : 'SELECTION: none (whole beat).');
    if (Lsel) lines.push(`Selected lane: ${Lsel.id} (${Lsel.name}).`);
    const ns = App.Notes.selected ? App.Notes.selected() : [];
    if (ns.length && App.Notes.lane) lines.push(`Notes selected in Notes & keys (${App.Notes.lane}): ` + ns.slice(0, 24).map(it => `${it.key} ${it.m != null ? App.noteName(it.m) : App.instLabel(it.e.i)} at bar ${posOf(it.t).bar} beat ${posOf(it.t).beat}`).join('; '));
    const mine = S.changes.filter(c => c.by === 'you').slice(0, 6);
    if (mine.length) lines.push('Louis\'s latest hand edits: ' + mine.map(c => `${c.what} (${c.lane ? (App.lane(c.lane) || {}).name + ' ' : ''}${App.barsTxt(c.from, c.to)})`).join('; '));
    return lines.join('\n');
  },
  prompt(userText) {
    return `You are Claude, the producer inside Claude Beat Studio, working on Louis's beat. You change the beat only through the tools. Louis is the artist and sings with a deep voice.

How you work:
- Change only what Louis asks for. Leave every other lane and bar alone.
- If a section or bar range is selected keep all edits inside it. Only set allow_outside: true when Louis clearly asks for other bars.
- Keep the beat's own style and sounds. Never turn it into another genre. Keep the low mids (about 80-300 Hz) open for his voice. He likes builds that rise and hard parts that hit without changing the vibe.
- Look before you edit: call get_notes for the bars you are about to change.
- Bars and beats are 1-based like the studio shows them. Bar 1 beat 1 is the start. Beat 2.5 is the 8th note after beat 2. Note names: C4 = middle C (midi 60).
- Every edit tool needs what (a short title), why and effect, written for Louis in plain words.
- To bring a part in later, take it out, or fade it, use set_level on bars (0 = silent). To change notes use edit_notes, add_notes, transpose, copy_bars or clear_bars.
- If the request is unclear or would hurt the vibe ask one short question instead of editing.
- You cannot hear the audio. Reason from the notes, the harmony and the arrangement.
- When you are done reply in 1-4 short sentences: what changed, where (bars) and how it will feel. Use very few commas. No lists unless there are many separate changes. If you only explain something keep it short and concrete.

Current project:
${Claude.overview()}

Louis says: ${userText}`;
  },
  // ---------- tools ----------
  tools() {
    const P = () => S.P, R = () => S.sel.range;
    const guard = (from, to, allow) => { const r = R(); if (r && !allow && (from < r[0] - 1e-6 || to > r[1] + 1e-6)) throw new Error(`That touches ${App.barsTxt(from, to)} which is outside the selection (${App.barsTxt(r[0], r[1])}). Stay inside it or set allow_outside only if Louis asked for those bars.`); };
    const record = (L, what, from, to, why, effect) => { const c = App.addChange({ by: 'claude', lane: L ? L.id : null, laneName: L ? L.name : null, what, from, to, why, effect }); Claude.group.changes.push(c.id); Claude.group.ranges.push({ lane: L ? L.id : null, from, to }); return c; };
    const line = t => { const m = Claude.cur; if (m) { (m.tools = m.tools || []).push(t); Claude.refreshCur(); } };
    const noteRow = (L, e, k, m) => { const p = posOf(e.t), a = e.a || {}; const r = { id: k >= 0 ? e.id + '#' + k : e.id, bar: p.bar, beat: p.beat };
      if (App.tonal(e.i)) { r.note = App.noteName(m).replace('♯', '#').replace('♭', 'b'); r.len_beats = +(((a.dur ?? 0.25) / P().barSec) * 4).toFixed(2); }
      r.sound = e.i; const g = e.p.filter(x => String(x[2])[0] !== 'S'); r.gain = g.length ? +Math.max(...g.map(x => x[3])).toFixed(2) : 1; if (e.p.some(x => x[0] > 0)) r.echo = true; return r; };
    const meta = { what: { type: 'string', description: 'Short title of the change for Louis' }, why: { type: 'string', description: 'Why this change, in plain words' }, effect: { type: 'string', description: 'How it will sound or feel' }, allow_outside: { type: 'boolean', description: 'Only true when Louis asked for bars outside the selection' } };
    const laneP = { type: 'string', description: 'Lane id from the overview' };
    const find = (L, id) => { const [eid, ks] = String(id).split('#'); const e = L.events.find(x => x.id === eid); if (!e) throw new Error(`No note ${id} in ${L.name}. Call get_notes again.`); return [e, ks != null ? +ks : -1]; };
    return [
      { name: 'get_notes', description: 'List the notes or drum hits of one lane in a bar range with ids, bar, beat, note name, length in beats, sound and gain. Use before editing.',
        inputSchema: { type: 'object', properties: { lane: laneP, from_bar: { type: 'number' }, to_bar: { type: 'number' } }, required: ['lane', 'from_bar', 'to_bar'] },
        execute: ({ lane, from_bar, to_bar }) => {
          const L = laneOf(lane), [a, b] = range(from_bar, to_bar), out = [];
          for (const e of L.events) { if (e.t < a - 1e-6 || e.t >= b || e.clip) continue; const ps = App.pitches(e); if (ps.length && App.tonal(e.i)) ps.forEach((m, k) => out.push(noteRow(L, e, e.a.notes ? k : -1, m))); else out.push(noteRow(L, e, -1)); }
          out.sort((x, y) => x.bar - y.bar || x.beat - y.beat);
          line(`read ${L.name} ${App.barsTxt(a, b)}`);
          return { lane: L.id, name: L.name, sounds: [...new Set(L.events.map(e => e.i))], count: out.length, notes: out.slice(0, MAXN), more: Math.max(0, out.length - MAXN) };
        } },
      { name: 'edit_notes', description: 'Change existing notes by id: set a new note name, shift by semitones, move to another bar/beat, change length in beats, scale gain, or delete.',
        inputSchema: { type: 'object', properties: { lane: laneP, changes: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, note: { type: 'string' }, semitones: { type: 'number' }, to_bar: { type: 'number' }, to_beat: { type: 'number' }, len_beats: { type: 'number' }, gain: { type: 'number', description: 'Multiplier for loudness, 1 = same' }, delete: { type: 'boolean' } }, required: ['id'] } }, ...meta }, required: ['lane', 'changes', 'what', 'why', 'effect'] },
        execute: inp => {
          need(inp.what, 'what'); need(inp.why, 'why'); need(inp.effect, 'effect');
          const L0 = laneOf(inp.lane); let lo = 1e9, hi = -1;
          const plan = inp.changes.map(c => { const [e, k] = find(L0, c.id); const nt = c.to_bar != null ? toT(c.to_bar, c.to_beat ?? 1) : e.t; lo = Math.min(lo, e.t, nt); hi = Math.max(hi, e.t + 0.25, nt + 0.25); return { c, id: e.id, k }; });
          guard(lo, hi, inp.allow_outside);
          const L = App.w(L0.id), dels = new Map();
          for (const { c, id, k } of plan) {
            const e = L.events.find(x => x.id === id); if (!e) continue;
            if (c.delete) { if (!dels.has(id)) dels.set(id, new Set()); dels.get(id).add(k); continue; }
            if (c.note != null || c.semitones) { const cur = k >= 0 ? e.a.notes[k] : e.a.m; if (cur != null) { const target = c.note != null ? parseN(c.note) : cur + c.semitones; App.Notes.shiftPitch(e, k, target - cur); } }
            if (c.to_bar != null) e.t = +toT(c.to_bar, c.to_beat ?? 1).toFixed(5);
            if (c.len_beats != null && e.a) { const old = e.a.dur; e.a.dur = +(Math.max(0.0625, c.len_beats / 4) * P().barSec).toFixed(4); if (e.a.hold != null && old) e.a.hold = +(e.a.hold * e.a.dur / old).toFixed(4); if (e.a.glide != null) e.a.glide = Math.min(e.a.glide, e.a.dur * 0.9); }
            if (c.gain != null) { const g = Math.max(0, Math.min(4, +c.gain)); e.p = e.p.map(x => [x[0], x[1], x[2], +(x[3] * g).toFixed(4)]); }
          }
          if (dels.size) L.events = L.events.filter(e => { const ks = dels.get(e.id); if (!ks) return true; if (ks.has(-1) || !e.a.notes) return false; e.a.notes = e.a.notes.filter((_, i) => !ks.has(i)); return e.a.notes.length > 0; });
          record(L, inp.what, lo, hi, inp.why, inp.effect); line(`edited ${plan.length} note${plan.length > 1 ? 's' : ''} in ${L.name}`);
          return { ok: true, edited: plan.length };
        } },
      { name: 'add_notes', description: 'Add notes or drum hits to a lane. Each note uses the sound and settings of the nearest existing note in that lane (or the given sound).',
        inputSchema: { type: 'object', properties: { lane: laneP, notes: { type: 'array', items: { type: 'object', properties: { bar: { type: 'number' }, beat: { type: 'number' }, note: { type: 'string', description: 'For pitched lanes, e.g. F3' }, sound: { type: 'string', description: 'Instrument id, needed for drums when the lane has several' }, len_beats: { type: 'number' }, gain: { type: 'number' } }, required: ['bar'] } }, ...meta }, required: ['lane', 'notes', 'what', 'why', 'effect'] },
        execute: inp => {
          need(inp.what, 'what'); need(inp.why, 'why'); need(inp.effect, 'effect');
          const L0 = laneOf(inp.lane), ts = inp.notes.map(n => toT(n.bar, n.beat ?? 1)), lo = Math.min(...ts), hi = Math.max(...ts) + 0.25;
          guard(lo, hi, inp.allow_outside);
          const L = App.w(L0.id), ton = App.laneTonal(L);
          inp.notes.forEach((n, i) => {
            const inst = n.sound || null; if (inst && !D.CATALOG[inst]) throw new Error('Unknown sound ' + inst);
            const m = n.note != null ? parseN(n.note) : null; if (ton && m == null && !(inst && !App.tonal(inst))) throw new Error(`Note ${i + 1} needs a note name for ${L.name}`);
            const ev = App.Notes.newEvent(L, ts[i], m, inst || (ton ? null : (L.events.find(e => !e.clip) || {}).i || L.inst));
            if (n.len_beats != null && ev.a.dur != null) ev.a.dur = +(Math.max(0.0625, n.len_beats / 4) * P().barSec).toFixed(4);
            if (n.gain != null) ev.p = ev.p.map(x => [x[0], x[1], x[2], +(x[3] * Math.max(0, Math.min(4, n.gain))).toFixed(4)]);
            L.events.push(ev);
          });
          record(L, inp.what, lo, hi, inp.why, inp.effect); line(`added ${inp.notes.length} to ${L.name}`);
          return { ok: true, added: inp.notes.length };
        } },
      { name: 'transpose', description: 'Shift every note of a lane in a bar range by semitones (12 = one octave).',
        inputSchema: { type: 'object', properties: { lane: laneP, from_bar: { type: 'number' }, to_bar: { type: 'number' }, semitones: { type: 'number' }, ...meta }, required: ['lane', 'from_bar', 'to_bar', 'semitones', 'what', 'why', 'effect'] },
        execute: inp => {
          need(inp.what, 'what'); need(inp.why, 'why'); need(inp.effect, 'effect');
          const L0 = laneOf(inp.lane), [a, b] = range(inp.from_bar, inp.to_bar); guard(a, b, inp.allow_outside);
          const L = App.w(L0.id); let n = 0; const dm = Math.round(inp.semitones);
          for (const e of L.events) if (e.t >= a - 1e-6 && e.t < b && App.tonal(e.i)) { if (e.a.notes) e.a.notes = e.a.notes.map(x => x + dm); else App.Notes.shiftPitch(e, -1, dm); n++; }
          record(L, inp.what, a, b, inp.why, inp.effect); line(`moved ${n} notes in ${L.name} ${dm > 0 ? 'up' : 'down'} ${Math.abs(dm)}`);
          return { ok: true, moved: n };
        } },
      { name: 'clear_bars', description: 'Delete every note or hit of a lane that starts inside a bar range.',
        inputSchema: { type: 'object', properties: { lane: laneP, from_bar: { type: 'number' }, to_bar: { type: 'number' }, ...meta }, required: ['lane', 'from_bar', 'to_bar', 'what', 'why', 'effect'] },
        execute: inp => {
          need(inp.what, 'what'); need(inp.why, 'why'); need(inp.effect, 'effect');
          const L0 = laneOf(inp.lane), [a, b] = range(inp.from_bar, inp.to_bar); guard(a, b, inp.allow_outside);
          const L = App.w(L0.id), before = L.events.length; L.events = L.events.filter(e => !(e.t >= a - 1e-6 && e.t < b));
          record(L, inp.what, a, b, inp.why, inp.effect); line(`cleared ${before - L.events.length} in ${L.name}`);
          return { ok: true, removed: before - L.events.length };
        } },
      { name: 'copy_bars', description: 'Copy the notes of a lane from one bar range to another start bar. replace=true clears the destination first.',
        inputSchema: { type: 'object', properties: { lane: laneP, from_bar: { type: 'number' }, to_bar: { type: 'number' }, dest_bar: { type: 'number' }, replace: { type: 'boolean' }, ...meta }, required: ['lane', 'from_bar', 'to_bar', 'dest_bar', 'what', 'why', 'effect'] },
        execute: inp => {
          need(inp.what, 'what'); need(inp.why, 'why'); need(inp.effect, 'effect');
          const L0 = laneOf(inp.lane), [a, b] = range(inp.from_bar, inp.to_bar), d = toT(inp.dest_bar), len = b - a, end = Math.min(P().bars, d + len);
          guard(d, end, inp.allow_outside);
          const L = App.w(L0.id); if (inp.replace) L.events = L.events.filter(e => !(e.t >= d - 1e-6 && e.t < end));
          const src = L.events.filter(e => e.t >= a - 1e-6 && e.t < b && !e.clip), add = [];
          for (const e of src) { const t = e.t - a + d; if (t >= P().bars) continue; const c = structuredClone(e); c.id = App.newId(); c.t = +t.toFixed(5); add.push(c); }
          L.events.push(...add);
          record(L, inp.what, d, end, inp.why, inp.effect); line(`copied ${add.length} in ${L.name} to bar ${inp.dest_bar}`);
          return { ok: true, copied: add.length };
        } },
      { name: 'set_level', description: 'Set the loudness of a lane per bar: 0 = silent, 1 = normal, up to 2. Use level_end for a ramp across the range (fade in or out). Use it to bring a part in later, drop it out, or build it up.',
        inputSchema: { type: 'object', properties: { lane: laneP, from_bar: { type: 'number' }, to_bar: { type: 'number' }, level: { type: 'number' }, level_end: { type: 'number' }, ...meta }, required: ['lane', 'from_bar', 'to_bar', 'level', 'what', 'why', 'effect'] },
        execute: inp => {
          need(inp.what, 'what'); need(inp.why, 'why'); need(inp.effect, 'effect');
          const L0 = laneOf(inp.lane), [a, b] = range(inp.from_bar, inp.to_bar); guard(a, b, inp.allow_outside);
          const L = App.w(L0.id); L.levels = L.levels || {}; const n = Math.round(b - a), l0 = Math.max(0, Math.min(2, inp.level)), l1 = inp.level_end != null ? Math.max(0, Math.min(2, inp.level_end)) : l0;
          for (let i = 0; i < n; i++) { const v = +(n > 1 ? l0 + (l1 - l0) * i / (n - 1) : l0).toFixed(3); const bar = Math.floor(a) + i; if (Math.abs(v - 1) < 1e-3) delete L.levels[bar]; else L.levels[bar] = v; }
          record(L, inp.what, a, b, inp.why, inp.effect); line(`${L.name} level ${l0}${l1 !== l0 ? '→' + l1 : ''} on ${App.barsTxt(a, b)}`);
          return { ok: true };
        } },
      { name: 'set_sound', description: 'Change a whole lane: volume (0-2), brightness (0.2-1, lower is darker), reverb amount (0-2). Affects the whole beat so it needs allow_outside when a section is selected.',
        inputSchema: { type: 'object', properties: { lane: laneP, volume: { type: 'number' }, brightness: { type: 'number' }, reverb: { type: 'number' }, ...meta }, required: ['lane', 'what', 'why', 'effect'] },
        execute: inp => {
          need(inp.what, 'what'); need(inp.why, 'why'); need(inp.effect, 'effect');
          const L0 = laneOf(inp.lane); guard(0, P().bars, inp.allow_outside);
          const L = App.w(L0.id);
          if (inp.volume != null) L.params.volume = Math.max(0, Math.min(2, inp.volume));
          if (inp.brightness != null) L.params.brightness = Math.max(0.2, Math.min(1, inp.brightness));
          if (inp.reverb != null) L.params.reverb = Math.max(0, Math.min(2, inp.reverb));
          record(L, inp.what, 0, P().bars, inp.why, inp.effect); line(`${L.name} sound settings`);
          return { ok: true, params: L.params };
        } },
      { name: 'replace_instrument', description: 'Swap the sound of a lane (or only one of its sounds) for another instrument from list_instruments. Notes and timing stay. Affects the whole lane.',
        inputSchema: { type: 'object', properties: { lane: laneP, instrument: { type: 'string' }, only_sound: { type: 'string' }, ...meta }, required: ['lane', 'instrument', 'what', 'why', 'effect'] },
        execute: inp => {
          need(inp.what, 'what'); need(inp.why, 'why'); need(inp.effect, 'effect');
          const L = laneOf(inp.lane); guard(0, P().bars, inp.allow_outside);
          const r = App.Lib.replace(L.id, inp.instrument, inp.only_sound, 'claude', inp.why, inp.effect);
          const c = S.changes[0]; c.what = inp.what; Claude.group.changes.push(c.id); Claude.group.ranges.push({ lane: L.id, from: 0, to: P().bars }); line(`${L.name} → ${App.instLabel(inp.instrument)}`);
          return r;
        } },
      { name: 'add_lane', description: 'Add a new empty lane with an instrument. Then fill it with add_notes.',
        inputSchema: { type: 'object', properties: { name: { type: 'string' }, instrument: { type: 'string' }, role: { type: 'string' }, ...meta }, required: ['name', 'instrument', 'what', 'why', 'effect'] },
        execute: inp => {
          need(inp.what, 'what'); need(inp.why, 'why'); need(inp.effect, 'effect');
          const lane = App.Lib.addLane(inp.instrument, inp.name, 'claude', inp.role, inp.why);
          S.tx.touched.add(lane.id); record(lane, inp.what, R() ? R()[0] : 0, R() ? R()[1] : P().bars, inp.why, inp.effect); line(`new lane ${lane.name}`);
          return { ok: true, lane: lane.id };
        } },
      { name: 'remove_lane', description: 'Remove a whole lane from the beat. Only when Louis asks for it.',
        inputSchema: { type: 'object', properties: { lane: laneP, ...meta }, required: ['lane', 'what', 'why', 'effect'] },
        execute: inp => {
          need(inp.what, 'what'); need(inp.why, 'why'); need(inp.effect, 'effect');
          const L = laneOf(inp.lane); guard(0, P().bars, inp.allow_outside);
          App.Lib.removeLane(L.id, 'claude', inp.why, inp.effect); const c = S.changes[0]; c.what = inp.what; Claude.group.changes.push(c.id); line(`removed ${L.name}`);
          return { ok: true };
        } },
      { name: 'list_instruments', description: 'All instruments the studio can play, with ids for replace_instrument, add_lane and add_notes.',
        inputSchema: { type: 'object', properties: {} },
        execute: () => Object.entries(D.CATALOG).map(([id, c]) => ({ id, label: c.label, category: c.cat, pitched: !!c.tonal })) },
    ];
  },
  refreshCur: App.debounce(() => { const m = Claude.cur; if (!m || !m._el) return; const nb = Claude.bubble(m); m._el.replaceWith(nb); m._el = nb; $('#clLog').scrollTop = 1e9; }, 60),
  async send() {
    const inp = $('#clInput'), text = inp.value.trim(); if (!text || Claude.busy || !S.P) return;
    const sample = Claude.sample || await Claude.sampleP; if (!sample) { App.toast(Claude.apiNote || 'Claude is not available in this view'); return; }
    if (Claude.mode === 'api' && !Claude.pass()) { Claude.renderPass('Enter the studio password first'); return; }
    if (S.tx) { App.toast('Finish the current edit first'); return; }
    inp.value = ''; Claude.busy = true; $('#clSend').disabled = true; $('#clStop').hidden = false; $('#clStatus').textContent = 'Working…';
    const hist = Claude.msgs.filter(m => !m.err && m.text).slice(-8).map(m => ({ role: m.role === 'user' ? 'user' : 'assistant', content: m.text }));
    while (hist.length && hist[0].role !== 'user') hist.shift();
    const um = { role: 'user', text }, cm = { role: 'claude', text: '', pending: true, tools: [], changes: [] };
    Claude.msgs.push(um, cm); Claude.render(); cm._el = $('#clLog').lastElementChild; Claude.cur = cm;
    S.highlight = null; Claude.group = { changes: [], ranges: [] };
    App.begin('Claude: ' + text.slice(0, 48)); S.tx.claude = true;
    Claude.abort = new AbortController();
    let failed = null;
    try {
      const res = await sample([...hist, { role: 'user', content: Claude.prompt(text) }], {
        tools: Claude.tools(), modelTier: 'default', cache: false, signal: Claude.abort.signal,
        onText: ({ text: t }) => { cm.text = t === 'Thinking...' ? '' : t; Claude.refreshCur(); },
      });
      cm.text = (res && res.text) || cm.text || (Claude.group.changes.length ? 'Done.' : '');
    } catch (e) {
      failed = e;
      if (Claude.abort.signal.aborted || (e && e.name === 'AbortError')) cm.text = (cm.text || '') + (cm.text ? '\n' : '') + 'Stopped.';
      else if (e && e.code === 'rate_limited') { cm.text = 'Too many requests right now. Try again in a minute.'; cm.err = true; }
      else if (e && e.code === 'not_granted') { cm.text = 'Claude was not allowed to run here.'; cm.err = true; }
      else if (e && e.code === 'bad_password') { cm.text = 'Wrong studio password. Enter it again above the message box.'; cm.err = true; }
      else { cm.text = (e && e.text) || ('Something went wrong: ' + (e && (e.message || e.code) || e)); cm.err = !e || !e.text; }
    }
    cm.pending = false; cm.changes = Claude.group.changes.slice(); Claude.cur = null;
    const changed = await App.commit();
    if (changed) {
      S.highlight = { ranges: Claude.group.ranges.slice() }; App.TL.render();
      for (const r of Claude.group.ranges) { const row = document.querySelector(`#lanes .lane[data-lane="${CSS.escape(r.lane || '')}"]`); if (row) row.classList.add('flash'); }
      if (Claude.group.ranges.length) App.TL.scrollTo(Math.min(...Claude.group.ranges.map(r => r.from)));
    } else if (cm.changes.length && failed) cm.changes = [];
    Claude.busy = false; $('#clSend').disabled = false; $('#clStop').hidden = true; $('#clStatus').textContent = cm.changes.length ? `${cm.changes.length} change${cm.changes.length > 1 ? 's' : ''} · Undo reverts them all` : '';
    Claude.render(); App.Store.saveChat(S.pid, Claude.msgs);
  },
};
})();
