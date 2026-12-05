// Saving: your edits and the chat per beat, private to you (db when available, otherwise this browser).
(function () {
const App = window.App, S = App.S, $ = App.$;
const PART = 180000;
const b64 = buf => { const u = new Uint8Array(buf); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = s => { const bin = atob(s), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; };
async function pack(obj) {
  const s = JSON.stringify(obj);
  if (window.CompressionStream) { try { const st = new Blob([s]).stream().pipeThrough(new CompressionStream('gzip')); return { enc: 'gz', z: b64(await new Response(st).arrayBuffer()) }; } catch (e) { /* fall through */ } }
  return { enc: 'raw', z: s };
}
async function unpack(enc, z) {
  if (enc === 'gz') { const st = new Blob([unb64(z)]).stream().pipeThrough(new DecompressionStream('gzip')); return JSON.parse(await new Response(st).text()); }
  return JSON.parse(z);
}
const ls = { get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }, set(k, v) { try { localStorage.setItem(k, v); return true; } catch (e) { return false; } }, del(k) { try { localStorage.removeItem(k); } catch (e) { /* */ } } };

const Store = App.Store = {
  db: null, uid: null, mode: 'local', writing: false, again: false,
  async init() {
    try {
      if (window.claude && claude.use) {
        const [db, user] = await Promise.all([claude.use('db'), claude.use('user')]);
        const id = user ? await user.id() : null;
        if (db && id) { Store.db = db; Store.uid = id; Store.mode = 'db'; }
      }
    } catch (e) { Store.db = null; }
    if (!Store.db) { Store.mode = ls.set('cbs-test', '1') ? 'local' : 'none'; ls.del('cbs-test'); }
  },
  ref(name) { return Store.db.collection('data/users/' + Store.uid).doc(name); },
  lastProject() { return ls.get('cbs-last'); },
  status(kind) {
    const el = $('#saveStatus'); el.className = 'save';
    if (Store.mode === 'none') { el.textContent = 'Not saved here'; el.title = 'This view cannot keep your edits. Export to keep them.'; return; }
    const where = Store.mode === 'db' ? 'Saved to your account' : 'Saved in this browser';
    if (kind === 'clean') { el.textContent = 'Original'; el.title = 'No edits yet'; }
    if (kind === 'ok') { el.classList.add('ok'); el.textContent = 'Saved'; el.title = where; }
    if (kind === 'busy') { el.classList.add('busy'); el.textContent = 'Saving…'; el.title = ''; }
    if (kind === 'err') { el.classList.add('err'); el.textContent = 'Not saved'; el.title = 'The last save failed. It will retry on the next edit.'; }
  },
  async readPacked(name) {
    if (Store.mode === 'db') {
      const snap = await Store.ref(name).get(); if (!snap.exists) return null; const d = snap.data();
      let z = d.z; for (let i = 1; i < (d.parts || 1); i++) { const p = await Store.ref(`${name}-${d.sid}-p${i}`).get(); if (!p.exists) throw new Error('missing part'); z += p.data().z; }
      return unpack(d.enc, z);
    }
    if (Store.mode === 'local') { const raw = ls.get('cbs-' + name); if (!raw) return null; const d = JSON.parse(raw); return unpack(d.enc, d.z); }
    return null;
  },
  async writePacked(name, obj) {
    const { enc, z } = await pack(obj);
    if (Store.mode === 'db') {
      const sid = Date.now().toString(36), parts = Math.max(1, Math.ceil(z.length / PART));
      for (let i = 1; i < parts; i++) await Store.ref(`${name}-${sid}-p${i}`).set({ z: z.slice(i * PART, (i + 1) * PART) });
      const old = await Store.ref(name).get().catch(() => null);
      await Store.ref(name).set({ v: 1, enc, sid, parts, z: z.slice(0, PART), savedAt: new Date().toISOString() });
      if (old && old.exists) { const o = old.data(); for (let i = 1; i < (o.parts || 1); i++) await Store.ref(`${name}-${o.sid}-p${i}`).delete().catch(() => {}); }
      return;
    }
    if (Store.mode === 'local' && !ls.set('cbs-' + name, JSON.stringify({ enc, z }))) throw new Error('This browser is out of space');
  },
  async removePacked(name) {
    if (Store.mode === 'db') { const old = await Store.ref(name).get().catch(() => null); if (old && old.exists) { const o = old.data(); for (let i = 1; i < (o.parts || 1); i++) await Store.ref(`${name}-${o.sid}-p${i}`).delete().catch(() => {}); } await Store.ref(name).delete().catch(() => {}); }
    else ls.del('cbs-' + name);
  },
  async load(pid) {
    ls.set('cbs-last', pid);
    try { const d = await Store.readPacked('proj-' + pid); return d && d.lanes ? d : null; }
    catch (e) { console.warn('load failed', e); App.toast('Your saved edits could not be read. Showing the original.'); return null; }
  },
  dirty() { if (Store.mode === 'none' || !S.P) return; Store.status('busy'); Store._deb(); },
  async save() {
    if (Store.writing) { Store.again = true; return; }
    Store.writing = true; const pid = S.pid, P = S.P;
    const state = { v: 1, pid, lanes: P.lanes, sections: P.sections, bpm: P.bpm, barSec: P.barSec, nextId: P.nextId, changes: S.changes.slice(0, 120) };
    try { await Store.writePacked('proj-' + pid, state); if (pid === S.pid) Store.status('ok'); }
    catch (e) { console.warn('save failed', e); Store.status('err'); if (e && e.code === 'quota_exceeded') App.toast('Storage is full. Export your beat to keep it.'); }
    Store.writing = false; if (Store.again) { Store.again = false; Store.save(); }
  },
  async clear(pid) { try { await Store.removePacked('proj-' + pid); } catch (e) { /* */ } },
  async loadChat(pid) { try { const d = await Store.readPacked('chat-' + pid); return d && d.msgs ? d.msgs : []; } catch (e) { return []; } },
  saveChat: App.debounce(async (pid, msgs) => {
    if (Store.mode === 'none') return;
    const clean = msgs.slice(-40).map(m => ({ role: m.role, text: m.text, changes: m.changes, err: m.err, tools: m.tools }));
    try { if (clean.length) await Store.writePacked('chat-' + pid, { msgs: clean }); else await Store.removePacked('chat-' + pid); } catch (e) { console.warn('chat save failed', e); }
  }, 800),
};
Store._deb = App.debounce(() => Store.save(), 1500);
})();
