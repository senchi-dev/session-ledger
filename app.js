'use strict';
/* Session Ledger — a local-first trading journal.
   Trades and screenshots are written to this browser first (IndexedDB), so it works offline.
   When you sign in from Settings, every change is also copied to your own Supabase database. */

// ───────────────────────── helpers ─────────────────────────
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = v => {
  if (v === '' || v == null) return null;
  const n = +String(v).trim().replace(/^(-?\d+),(\d+)$/, '$1.$2');   // accepts 31218,5 as well as 31218.5
  return isNaN(n) ? null : n;
};
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const sgn = v => v > 0 ? '+' : v < 0 ? '−' : '';
const fmtR = (r, d = 2) => r == null ? '—' : sgn(r) + Math.abs(r).toFixed(d) + 'R';
const fmtUsd = v => v == null ? '—' : sgn(v) + '$' + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtPct = v => v == null || !isFinite(v) ? '—' : Math.round(v * 100) + '%';
const cls = v => v == null ? '' : v > 1e-9 ? 'pos' : v < -1e-9 ? 'neg' : '';
const pad2 = n => String(n).padStart(2, '0');
const isoDay = d => d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
const today = () => isoDay(new Date());
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const weekday = d => d ? WD[new Date(d + 'T12:00:00').getDay()] : '';
const fmtDate = d => d ? new Date(d + 'T12:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
// within a trading day the evening trades (18:00 ET on) come before the morning ones
const byTime = (a, b) => (a.date || '').localeCompare(b.date || '') || (sessMin(a.time) ?? -1) - (sessMin(b.time) ?? -1);
const plural = (n, w) => `${n} ${n === 1 ? w : /[^aeiou]y$/.test(w) ? w.slice(0, -1) + 'ies' : w + 's'}`;

// ───────────────────────── vocabulary ─────────────────────────
const ACCTS = { backtest: 'Backtest', demo: 'Demo', live: 'Live' };
const PROFILES = { '18': '18:00 reversal', london: '1:00 reversal', nyrev: '8:00 reversal', other: 'No clear profile' };
const PROFILE_ORDER = [...Object.keys(PROFILES), 'nymanip'];
const profLabel = k => PROFILES[k] || { nymanip: 'NY manipulation' }[k] || '';
const BIAS = { bull: 'Bullish', bear: 'Bearish', none: 'Neutral' };
const PREV_DIR = { up: 'Up-close', down: 'Down-close' };
const PREV_TYPE = { manip: 'Manipulation', closure: 'Closure through', inside: 'Inside / neither' };
const PREV_SIDE = { high: 'The high', low: 'The low' };
const PREV_CLOSE = { upper: 'Upper third', middle: 'Middle', lower: 'Lower third' };
const SMT_OPTS = ['ES', 'NQ', 'YM', 'None'];
const INVAL = { no: 'No, it held', both: 'Yes, on both pairs', one: 'Yes, on one pair only' };
const ENTRY_TF = ['1H', '30m', '15m', '5m', '4m', '3m'];
const RULE_BREAKS = ['Against the read in force', 'Profile not confirmed', 'No impulse leg', 'Invalid opposing candles', 'Overextended closure', 'Not the leading pair', 'Other'];
const STOP_MGMT = { held: 'Left where placed', tightened: 'Moved closer', be: 'Moved to break-even', trailed: 'Trailed', widened: 'Moved away' };
const EXIT_WHY = ['Partial at target', 'Final target', 'Trailed out', 'Break-even stop', 'Stopped out', 'Manual', 'Time exit'];
const LOG_KIND = { read: 'Read', inval: 'Invalidated', flip: 'New read', entry: 'Entry', manage: 'Managed', exit: 'Exit', note: 'Note' };
const LOG_HAS_DIR = k => k === 'read' || k === 'flip';
const READ_REL = ['With the initial read', 'After the read flipped', 'No initial bias'];
const has = v => v != null && String(v).trim() !== '';
const PRE_DONE = [
  d => d.prevType && (d.prevType === 'inside' || d.prevSide), d => d.bias, d => d.profile,
  d => (d.smt || []).length, d => has(d.draw) || has(d.planTarget) || d.noDraw,
];
// a trade is valid when its own "followed my rules" says so; trades logged before that fall back on their day's answer
const sessFollowed = s => {
  const v = (s.trades || []).length ? s.trades.map(t => t.followed ?? s.followed) : [s.followed];
  return v.every(x => x === true || x === false) ? v.every(Boolean) : null;
};
const POST_DONE = [d => d.actual, d => d.biasOk, d => d.drawHit, d => d.invalidated, d => sessFollowed(d) !== null, d => has(d.lesson)];
// no valid framework (a neutral daily read): bias and draw can't be graded, so they're skipped and left out of the stats.
// The framework comes from the daily alone; a day with no clear profile still has one, only the profile call goes ungraded.
const NO_FRAME = d => d.bias === 'none';
const postDone = d => NO_FRAME(d) ? [countDone([POST_DONE[0], POST_DONE[4], POST_DONE[5]], d), 3] : [countDone(POST_DONE, d), 6];
const price = v => num(String(v ?? '').replace(/[,\s]/g, ''));   // prices are typed as 30,461.7
const ROOM = ['2R or more to the draw', 'Less than 2R to the draw'];
const countDone = (checks, d) => checks.filter(fn => fn(d)).length;
const CHECKS = [
  ['bias', 'Bias checklist done'], ['cisd15', '15m CISD confirmed'], ['sig5', '5m continuation signature'],
  ['room', '2R of room to the draw'], ['open', '9:30 did what I demanded'],
];
const MISTAKES = ['Moved stop away', 'Ignored exit rule', 'Entered early', 'Chased', 'Oversized', 'Revenge trade', 'Traded into news', 'Outside my window', 'No stop loss', 'FOMO'];
const NOTRADE_REASONS = ['No bias', 'High-impact news', '9:30 didn’t deliver', 'Profile invalid', 'Setup came too late', 'Pairs disagreed', 'No room for 2R', 'Other'];
const IMG_LABELS = ['Daily framework / Bias', '7H profiles', 'Structure · 4H', 'Structure · 1H', 'Structure · 30m', 'Structure · 15m', 'Structure · 5m', 'Structure · 4m', 'Structure · 3m', 'Entry'];
const IMG_OLD = { 'HTF / daily': 'Daily framework / Bias', 'Setup / profile': '7H profiles', 'Structure': 'Structure · 1H' };
const imgLabel = l => IMG_OLD[l] || l;
const IMG_DEFAULT = ['Daily framework / Bias', '7H profiles', 'Structure · 1H'];
const imgRank = l => { const i = IMG_LABELS.indexOf(imgLabel(l)); return i < 0 ? IMG_LABELS.length : i; };
const sortImgs = list => list.map((x, i) => [x, i]).sort((a, b) => imgRank(a[0].label) - imgRank(b[0].label) || a[1] - b[1]).map(a => a[0]);
const BUCKETS = ['Pre-open', '9:30–10:30', '10:30–12:00', 'After 12:00'];
const Q = {
  goodWin: ['What would you improve with your execution on this trade?', 'How could you have managed this trade to increase the profit?', 'What can you do to repeat this type of trade in the future?'],
  badWin: ['Where did you deviate from your plan or approach, and why?', 'How could this flawed win have been avoided in the future?', 'What specifically was done incorrectly in this trade despite the outcome?'],
  goodLoss: ['Was there any logical way to avoid this loss in the moment?', 'What specifically was done well in this trade despite the outcome?', 'Were emotions controlled after this losing trade was realized?'],
  badLoss: ['Where did you deviate from your plan or approach, and why?', 'What were the warning signs that led into this losing trade?', 'Did your response to the outcome of this trade impact following trades?'],
  ntGood: ['What conditions were missing that prevented a valid setup?', 'What reinforced your confidence to remain inactive today?', 'Did avoiding unnecessary risk protect your mental clarity or capital?'],
  ntMissed: ['What specifically caused you to miss the valid opportunity?', 'Was the setup identified in real time or only recognized afterward?', 'What process improvement would have allowed execution?'],
};
const Q_LABEL = { goodWin: 'Good win', badWin: 'Bad win (rules broken)', goodLoss: 'Good loss', badLoss: 'Bad loss (rules broken)', ntGood: 'Good pass', ntMissed: 'Missed a valid trade' };

// ───────────────────────── storage ─────────────────────────
// ?demo opens a separate sandbox: own database, own prefs, no cloud sync, so a visitor can never touch the real journal
const DEMO = new URLSearchParams(location.search).has('demo');

const DB = (() => {
  let db;
  const req = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const store = (s, mode = 'readonly') => db.transaction(s, mode).objectStore(s);
  return {
    open: () => new Promise((res, rej) => {
      const r = indexedDB.open(DEMO ? 'session-ledger-demo' : 'session-ledger', 1);
      r.onupgradeneeded = () => {
        const d = r.result;
        d.createObjectStore('trades', { keyPath: 'id' });
        d.createObjectStore('images', { keyPath: 'id' }).createIndex('tradeId', 'tradeId');
        d.createObjectStore('meta', { keyPath: 'k' });
      };
      r.onsuccess = () => { db = r.result; res(); };
      r.onerror = () => rej(r.error);
    }),
    all: s => req(store(s).getAll()),
    keys: s => req(store(s).getAllKeys()),
    get: (s, k) => req(store(s).get(k)),
    // quiet = true writes locally without queueing the change for the cloud copy
    put: async (s, v, quiet) => { await req(store(s, 'readwrite').put(v)); if (!quiet) Cloud.mark(s, s === 'meta' ? v.k : v.id, 'put'); },
    del: async (s, k, quiet) => { await req(store(s, 'readwrite').delete(k)); if (!quiet) Cloud.mark(s, k, 'del'); },
    async clear(s) { for (const k of await this.keys(s)) await this.del(s, k); },
    imagesOf: id => req(store('images').index('tradeId').getAll(id)),
  };
})();

const prefs = (() => {
  let p = {};
  try { p = JSON.parse(localStorage.getItem(DEMO ? 'sl-prefs-demo' : 'sl-prefs') || '{}') || {}; } catch (e) { p = {}; }
  return {
    get: (k, d) => (p[k] == null ? d : p[k]),
    set: (k, v) => { p[k] = v; try { localStorage.setItem(DEMO ? 'sl-prefs-demo' : 'sl-prefs', JSON.stringify(p)); } catch (e) { /* storage unavailable */ } },
  };
})();

const DEFAULT_SETTINGS = {
  accountSize: 10000, riskPct: 1, testTarget: 50, expTarget: 0.3, lastBackup: null,
  instruments: [
    { name: 'US100.cash', ppl: 1 }, { name: 'US500.cash', ppl: 1 }, { name: 'US30.cash', ppl: 1 },
    { name: 'NQ', ppl: 20 }, { name: 'MNQ', ppl: 2 }, { name: 'ES', ppl: 50 }, { name: 'MES', ppl: 5 },
  ],
};
const S = { sessions: [], trades: [], settings: { ...DEFAULT_SETTINGS } };   // trades: one row per trade, derived from sessions
const F = Object.assign({ acct: 'all', period: 'all', instr: 'all', ver: 'all', valid: 'all' }, prefs.get('filters', {}));

async function loadAll() {
  await DB.open();
  const m = await DB.get('meta', 'settings');
  S.settings = Object.assign({}, DEFAULT_SETTINGS, m ? m.v : {});
  await reloadAll();
}
const saveSettings = () => DB.put('meta', { k: 'settings', v: S.settings });

// Outlook analyses live in settings.outlooks (id → entry, or { id, deleted, updated } once deleted), never among the
// sessions, so no statistic sees them and older copies of the app just carry the key along. Newest `updated` wins per entry.
function mergeOutlooks(a, b) {
  const out = { ...(a || {}) };
  for (const [id, o] of Object.entries(b || {})) if (o && (!out[id] || (o.updated || 0) > (out[id].updated || 0))) out[id] = o;
  return out;
}
const outlooksAhead = (mine, theirs) => Object.entries(mine || {}).some(([id, o]) => !(theirs || {})[id] || (o.updated || 0) > (theirs[id].updated || 0));

// ───────────────────────── sessions ─────────────────────────
// One stored record per trading session: the day's read and review once, and the trades taken in it.
// Records written before this held one trade or one no-trade day each; toSessions() groups them by day.
const TRADE_KEYS = ['time', 'instrument', 'dir', 'entryTf', 'entry', 'stop', 'target', 'exit', 'size', 'riskUsd', 'pnl', 'rOverride', 'exits', 'stopMgmt', 'mistakes', 'takeAgain', 'review', 'checks', 'emotion', 'followed', 'broke', 'ledPair', 'readDir', 'skip'];
const DAY_KEYS = ['prevType', 'prevSide', 'prevDir', 'prevClose', 'bias', 'conf', 'profile', 'smt', 'inval', 'draw', 'planEntry', 'planStop', 'planPartial', 'planTarget',
  'actual', 'biasOk', 'drawHit', 'failSign', 'failTime', 'followed', 'lesson', 'reasons', 'missed', 'took', 'invalidated', 'invalWhy', 'noDraw', 'unfolded'];
function toSessions(records) {
  const groups = new Map();
  [...records].sort((a, b) => byTime(a, b) || String(a.id).localeCompare(String(b.id))).forEach(r => {
    const k = [r.date, r.acct, r.sample ? 'sample' : ''].join('|');
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  });
  return [...groups.values()].map(rs => {
    const s = { v: 2, id: rs[0].id, date: rs[0].date, acct: rs[0].acct, trades: [], log: [], images: [], review: {}, created: Math.min(...rs.map(r => r.created || Date.now())) };
    if (rs[0].sample) s.sample = true;
    for (const k of DAY_KEYS) { const r = rs.find(x => has(x[k])); if (r) s[k] = r[k]; }
    for (const r of rs) {
      s.log.push(...(r.log || []));
      s.images.push(...(r.images || []));
      if (has(r.notes)) s.notes = [s.notes, r.notes].filter(has).join('\n\n');
      if (r.kind === 'trade') {
        const t = { id: r.id };
        TRADE_KEYS.forEach(k => { if (r[k] !== undefined) t[k] = r[k]; });
        s.trades.push(t);
      } else if (Object.keys(r.review || {}).length) s.review = r.review;
    }
    return { session: s, merged: rs.map(r => r.id) };
  });
}
// one row per trade carrying its session's read, or one row for a session without a trade
function rowsOf(s) {
  const { trades, ...day } = s;
  if (!(trades || []).length) return [{ ...day, kind: 'notrade', sid: s.id }];
  return trades.map((t, i) => ({ ...day, ...t, kind: 'trade', sid: s.id, n: i + 1, of: trades.length }));
}
const rebuild = () => { S.trades = S.sessions.flatMap(rowsOf); };
const asTrade = (s, t) => ({ ...s, ...t, kind: 'trade' });
const findSession = id => S.sessions.find(s => s.id === id) || S.sessions.find(s => (s.trades || []).some(t => t.id === id));
async function reloadAll() {
  let recs = await DB.all('trades');
  const old = recs.filter(r => r.v !== 2);
  if (old.length) {
    for (const { session, merged } of toSessions(old)) {
      await DB.put('trades', session, session.sample);
      for (const id of merged) if (id !== session.id) await DB.del('trades', id, session.sample);
    }
    recs = await DB.all('trades');
  }
  S.sessions = recs;
  rebuild();
}

// ───────────────────────── cloud copy ─────────────────────────
// The publishable key is meant to be public: row-level security limits every row to its owner.
const CLOUD_CFG = { url: 'https://cgvmysnxdawyjzcleito.supabase.co', key: 'sb_publishable_CZtlCTLeeBsMFg9HZjAiig_rsJDJhwp', bucket: 'ledger-shots' };

const Cloud = (() => {
  let sb = null, user = null, busy = false, again = false, timer = null, error = '';
  let outbox = {};                                   // 'trades:<id>' | 'images:<id>' | 'settings' → { op, ts }
  let st = { uid: null, seeded: false, cursor: {}, lastSync: null };
  const configured = () => !DEMO && !!(CLOUD_CFG.url && CLOUD_CFG.key && window.supabase);
  const saveOutbox = () => DB.put('meta', { k: 'outbox', v: outbox }, true);
  const saveState = () => DB.put('meta', { k: 'cloud', v: st }, true);
  const path = id => `${user.id}/${id}`;
  const ok = r => { if (r.error) throw r.error; return r.data; };
  const status = () => ({ configured: configured(), user, busy, error, pending: Object.keys(outbox).length, lastSync: st.lastSync, online: navigator.onLine });

  function paint() {
    const c = status(), pill = $('#sync');
    if (pill) {
      pill.hidden = !c.configured;
      const state = !c.user ? 'off' : c.busy ? 'busy' : (c.error || c.pending) ? 'wait' : 'ok';
      pill.dataset.state = state;
      const label = { off: 'Not synced', busy: 'Syncing', wait: `${c.pending} waiting`, ok: 'Synced' }[state];
      pill.innerHTML = `<i aria-hidden="true"></i><span>${label}</span>`;
      pill.title = cloudLine(c);
    }
    const line = $('#cloud-status');
    if (line && c.user) line.textContent = cloudLine(c);
  }

  async function fetchSince(table, since) {
    const out = [];
    for (let from = 0; ; from += 1000) {
      let q = sb.from(table).select('*');
      if (since) q = q.gt('updated_at', since);
      const rows = ok(await q.order('updated_at').range(from, from + 999));
      out.push(...rows);
      if (rows.length < 1000) break;
    }
    if (out.length) st.cursor[table] = out[out.length - 1].updated_at;
    return out;
  }

  // Remote → local. A change still waiting in the outbox wins over the remote copy.
  async function pull() {
    const seen = { trades: new Set(), images: new Set(), settings: false };
    let changed = false;
    for (const r of await fetchSince('ledger_trades', st.cursor.ledger_trades)) {
      seen.trades.add(r.id);
      if (outbox['trades:' + r.id]) continue;
      if (r.deleted) await DB.del('trades', r.id, true); else await DB.put('trades', r.data, true);
      changed = true;
    }
    for (const r of await fetchSince('ledger_images', st.cursor.ledger_images)) {
      seen.images.add(r.id);
      if (outbox['images:' + r.id]) continue;
      if (r.deleted) { await DB.del('images', r.id, true); continue; }
      const local = await DB.get('images', r.id);
      if (local && local.label === r.label) continue;
      const blob = local ? local.blob : ok(await sb.storage.from(CLOUD_CFG.bucket).download(path(r.id)));
      await DB.put('images', { id: r.id, tradeId: r.trade_id, label: r.label, created: r.created, blob }, true);
      changed = true;
    }
    for (const r of await fetchSince('ledger_settings', st.cursor.ledger_settings)) {
      seen.settings = true;
      // outlooks merge entry by entry, so neither a pending local change nor an older app that rewrote the row loses one
      const local = S.settings.outlooks, remote = (r.data || {}).outlooks;
      if (outbox.settings) S.settings.outlooks = mergeOutlooks(local, remote);
      else {
        S.settings = Object.assign({}, DEFAULT_SETTINGS, r.data, { outlooks: mergeOutlooks(local, remote) });
        if (outlooksAhead(S.settings.outlooks, remote)) { outbox.settings = { op: 'put', ts: Date.now() }; await saveOutbox(); again = true; }
      }
      await DB.put('meta', { k: 'settings', v: S.settings }, true);
      changed = true;
    }
    if (changed) {
      await reloadAll();
      if (!/^#\/?(new|edit|outlook\/)/.test(location.hash)) route();   // never redraw over a form or an analysis being written
    }
    return seen;
  }

  // Local → remote, one queued change at a time; a change is dropped from the queue only once it is stored.
  async function push() {
    for (const [key, item] of Object.entries(outbox)) {
      const cut = key.indexOf(':'), store = cut < 0 ? key : key.slice(0, cut), id = key.slice(cut + 1);
      const row = { user_id: user.id, id };
      if (store === 'settings') {
        const cur = ok(await sb.from('ledger_settings').select('data').eq('user_id', user.id).maybeSingle());
        if (cur && cur.data && cur.data.outlooks) {   // keep outlooks written by another device since the last pull
          S.settings.outlooks = mergeOutlooks(S.settings.outlooks, cur.data.outlooks);
          await DB.put('meta', { k: 'settings', v: S.settings }, true);
        }
        ok(await sb.from('ledger_settings').upsert({ user_id: user.id, data: S.settings }, { onConflict: 'user_id' }));
      } else if (store === 'trades') {
        const t = item.op === 'del' ? null : await DB.get('trades', id);
        if (item.op === 'del' || !t) ok(await sb.from('ledger_trades').upsert({ ...row, data: null, deleted: true }, { onConflict: 'user_id,id' }));
        else if (!t.sample) ok(await sb.from('ledger_trades').upsert({ ...row, data: t, deleted: false }, { onConflict: 'user_id,id' }));
      } else if (store === 'images') {
        const im = item.op === 'del' ? null : await DB.get('images', id);
        if (im) {
          ok(await sb.storage.from(CLOUD_CFG.bucket).upload(path(id), im.blob, { upsert: true, contentType: im.blob.type || 'image/jpeg' }));
          ok(await sb.from('ledger_images').upsert({ ...row, trade_id: im.tradeId, label: im.label, created: im.created, deleted: false }, { onConflict: 'user_id,id' }));
        } else {
          await sb.storage.from(CLOUD_CFG.bucket).remove([path(id)]);
          ok(await sb.from('ledger_images').upsert({ ...row, deleted: true }, { onConflict: 'user_id,id' }));
        }
      }
      if (outbox[key] && outbox[key].ts === item.ts) delete outbox[key];
      await saveOutbox();
      paint();
    }
  }

  // First sync on this browser: take what the database has, then queue whatever only exists here.
  async function seed() {
    const seen = await pull(), ts = Date.now();
    for (const t of await DB.all('trades')) if (!t.sample && !seen.trades.has(t.id)) outbox['trades:' + t.id] = { op: 'put', ts };
    for (const id of await DB.keys('images')) if (!seen.images.has(id)) outbox['images:' + id] = { op: 'put', ts };
    if (!seen.settings) outbox.settings = { op: 'put', ts };
    st.seeded = true;
    await saveOutbox(); await saveState();
  }

  async function sync() {
    if (!sb || !user) return;
    if (!navigator.onLine) return paint();
    if (busy) { again = true; return; }
    busy = true; error = ''; paint();
    try {
      if (st.uid !== user.id) { st = { uid: user.id, seeded: false, cursor: {}, lastSync: null }; outbox = {}; }
      if (!st.seeded) await seed();
      await push();
      await pull();
      st.lastSync = Date.now();
      await saveState();
    } catch (e) {
      console.error('Cloud sync', e);
      error = e.message || String(e);
    } finally {
      busy = false; paint();
      if (again) { again = false; schedule(); }
    }
  }
  const schedule = () => { clearTimeout(timer); timer = setTimeout(sync, 1200); };

  return {
    status, sync,
    async init() {
      if (!configured()) return;
      outbox = ((await DB.get('meta', 'outbox')) || {}).v || {};
      st = Object.assign(st, ((await DB.get('meta', 'cloud')) || {}).v);
      sb = window.supabase.createClient(CLOUD_CFG.url, CLOUD_CFG.key, { auth: { flowType: 'pkce' } });
      sb.auth.onAuthStateChange((ev, session) => {
        const was = user && user.id;
        user = session ? session.user : null;
        paint();
        if (location.hash === '#settings' && was !== (user && user.id)) viewSettings();
        if (user && (ev === 'SIGNED_IN' || ev === 'INITIAL_SESSION')) setTimeout(sync, 0);   // never call the client from inside its own callback
      });
      window.addEventListener('online', sync);
      window.addEventListener('offline', paint);
      document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - (st.lastSync || 0) > 60000) sync(); });
      paint();
    },
    // Called by DB on every local write. Before the first sync nothing is queued: seed() covers it.
    mark(store, id, op) {
      if (!configured() || !st.seeded) return;
      const key = store === 'meta' ? (id === 'settings' ? 'settings' : null) : `${store}:${id}`;
      if (!key) return;
      outbox[key] = { op, ts: Date.now() };
      saveOutbox(); paint(); schedule();
    },
    signIn: email => sb.auth.signInWithOtp({ email, options: { emailRedirectTo: location.origin + location.pathname } }),
    signOut: () => sb.auth.signOut(),
  };
})();

function cloudLine(c) {
  if (!c.user) return 'Not signed in. Entries are kept in this browser only.';
  if (c.busy) return 'Syncing…';
  const wait = c.pending ? `${plural(c.pending, 'change')} waiting` : '';
  if (c.error) return `Sync failed: ${c.error}${wait ? ' · ' + wait : ''}`;
  if (!c.online) return `Offline${wait ? ' · ' + wait : ''}`;
  if (wait) return wait;
  return c.lastSync ? `Up to date · last synced ${new Date(c.lastSync).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}` : 'Not synced yet';
}

// ───────────────────────── maths ─────────────────────────
// R of a single exit price, and the listed exits that carry both a size and a price
function exitR(t, x) {
  const e = num(t.entry), s = num(t.stop);
  const risk = e != null && s != null ? Math.abs(e - s) : 0;
  return risk && x != null ? (t.dir === 'short' ? e - x : x - e) / risk : null;
}
const exitRows = t => (t.exits || []).filter(x => num(x.pct) > 0 && num(x.price) != null);
const exitsPct = t => exitRows(t).reduce((a, x) => a + num(x.pct), 0);
const exitsAvg = t => { const p = exitsPct(t); return p ? exitRows(t).reduce((a, x) => a + num(x.pct) * num(x.price), 0) / p : null; };
// did the trade follow the pre-9:30 bias, or a read that replaced it during the session?
const toMin = v => { const m = /^(\d{1,2}):(\d{2})/.exec(v || ''); return m ? +m[1] * 60 + +m[2] : null; };
const sessMin = v => { const m = toMin(v); return m == null ? null : (m - 1080 + 1440) % 1440; };   // minutes since the 18:00 open, so overnight steps sort before the morning
// the direction in force when the trade was entered: the 9:30 read, then every timed read / new read logged up to the entry time
const readAt = t => {
  if (t.readDir) return t.readDir;   // set on the trade itself: bullish / bearish / neutral when it was entered
  let cur = t.bias || null; const e = sessMin(t.time);
  if (e == null) return cur;
  const steps = (t.log || []).filter(x => LOG_HAS_DIR(x.kind) && x.dir && sessMin(x.t) != null).sort((a, b) => sessMin(a.t) - sessMin(b.t));
  for (const x of steps) if (sessMin(x.t) <= e) cur = x.dir;
  return cur;
};
const FORCE = ['With the read in force', 'Against the read in force'];
const readForce = t => { const r = t.kind !== 'trade' ? null : readAt(t); return !r || r === 'none' ? null : (r === 'bull') === (t.dir !== 'short') ? FORCE[0] : FORCE[1]; };
const readRel = t => t.kind !== 'trade' || !t.bias ? null : t.bias === 'none' ? READ_REL[2] : (t.bias === 'bull') === (t.dir !== 'short') ? READ_REL[0] : READ_REL[1];

// R available from the entry to the pre-9:30 draw; null when the draw sits behind the entry (a flipped read)
function roomR(t) {
  const e = num(t.entry), s = num(t.stop), dr = price(t.draw);
  if (t.kind !== 'trade' || e == null || s == null || dr == null || e === s) return null;
  const r = (t.dir === 'short' ? e - dr : dr - e) / Math.abs(e - s);
  return r > 0 ? r : null;
}

const rUnitUsd = t => { const st = S.settings || {}, a = num(st.accountSize), pct = num(st.riskPct) ?? 1; return t && t.acct === 'live' && a && pct ? a * pct / 100 : null; };
function tradeR(t) {
  if (!t || t.kind !== 'trade') return null;
  const o = num(t.rOverride);
  if (o != null) return o;
  // live account: 1R = riskPct % of the account size (1% of $10,000 = $100), measured on the broker P&L
  const unit = rUnitUsd(t);
  if (unit) { const p = num(t.pnl); if (p != null && (!exitRows(t).length || Math.abs(exitsPct(t) - 100) <= 0.5)) return p / unit; }
  const rows = exitRows(t);
  if (rows.length) {
    if (Math.abs(exitsPct(t) - 100) > 0.5) return null;   // part of the position is still open, or the sizes don't add up
    const rs = rows.map(x => exitR(t, num(x.price)));
    return rs.some(r => r == null) ? null : rows.reduce((a, x, i) => a + num(x.pct) / 100 * rs[i], 0);
  }
  const e = num(t.entry), s = num(t.stop), x = num(t.exit);
  const pts = e != null && s != null ? Math.abs(e - s) : 0;
  if (x != null && pts) return (t.dir === 'short' ? e - x : x - e) / pts;
  // no exit price: the broker P&L is enough, measured against the dollars actually at risk
  const p = num(t.pnl), z = sizeOf(t), ppl = instrPPL(t.instrument);
  const atRisk = z && pts && ppl ? z * pts * ppl : num(t.riskUsd);
  return p != null && atRisk ? p / atRisk : null;
}
// lots that risk exactly the planned dollars over the stop distance, rounded down to the 0.01 lot step
function suggestedLots(t) {
  const e = num(t.entry), s = num(t.stop), ppl = instrPPL(t.instrument), risk = num(t.riskUsd);
  const pts = e != null && s != null ? Math.abs(e - s) : 0;
  return pts && risk && ppl ? Math.floor(risk / (pts * ppl) * 100) / 100 : null;
}
const sizeOf = t => num(t.size) ?? suggestedLots(t);
// the average exit implied by the broker P&L, for trades logged without an exit price
function pnlExit(t) {
  const p = num(t.pnl), e = num(t.entry), z = sizeOf(t), ppl = instrPPL(t.instrument);
  return p != null && e != null && z && ppl ? e + (t.dir === 'short' ? -1 : 1) * p / (z * ppl) : null;
}
const shownExit = t => exitRows(t).length ? exitsAvg(t).toFixed(2) : has(t.exit) ? t.exit : pnlExit(t) != null ? pnlExit(t).toFixed(2) : '';
function tradePnl(t) {
  if (!t || t.kind !== 'trade') return null;
  const p = num(t.pnl);
  if (p != null) return p;
  const r = tradeR(t), k = num(t.riskUsd);
  return r != null && k != null ? r * k : null;
}
const outcome = r => r == null ? 'open' : r > 0.1 ? 'win' : r < -0.1 ? 'loss' : 'be';
const instrPPL = name => (S.settings.instruments.find(i => i.name === name) || {}).ppl ?? null;

const LEVELS = ['Level 1 · NY after 9:30', 'Level 2 · NY before 9:30', 'Level 3 · London', 'Asia'];
function entryLevel(t) {   // the AM grading of an entry, read off its time alone
  const m = toMin(t.time); if (m == null) return null;
  return m >= 570 && m < 1020 ? LEVELS[0] : m >= 480 && m < 570 ? LEVELS[1] : m >= 60 && m < 480 ? LEVELS[2] : LEVELS[3];
}
function timeBucket(t) {
  if (!t.time) return null;
  const [h, m] = t.time.split(':').map(Number);
  const x = h * 60 + m;
  return x < 570 ? BUCKETS[0] : x < 630 ? BUCKETS[1] : x < 720 ? BUCKETS[2] : BUCKETS[3];
}

function stats(list) {
  // account = every closed trade (the equity curve and the net result tie to the broker balance);
  // closed = without the trades flagged "opened by mistake", which feed every other statistic
  const account = list.filter(t => t.kind === 'trade' && tradeR(t) != null).sort(byTime);
  const closed = account.filter(t => !t.skip);
  const rs = closed.map(tradeR);
  const n = rs.length;
  const wins = rs.filter(r => r > 0.1), losses = rs.filter(r => r < -0.1);
  const statR = rs.reduce((a, b) => a + b, 0);
  const ars = account.map(tradeR);
  const netR = ars.reduce((a, b) => a + b, 0);
  const gw = wins.reduce((a, b) => a + b, 0), gl = -losses.reduce((a, b) => a + b, 0);
  const pnls = account.map(tradePnl).filter(v => v != null);
  let cum = 0, peak = 0, maxDD = 0;
  const eq = account.map((t, i) => { cum += ars[i]; peak = Math.max(peak, cum); maxDD = Math.max(maxDD, peak - cum); return { t, r: ars[i], cum }; });
  const rated = closed.filter(t => t.followed === true || t.followed === false);
  let streak = null;
  for (let i = n - 1; i >= 0; i--) {
    const o = outcome(rs[i]);
    if (o === 'be') continue;
    if (!streak) streak = { type: o, n: 0 };
    if (o !== streak.type) break;
    streak.n++;
  }
  return {
    n, closed, netR, maxDD, eq, streak,
    wins: wins.length, losses: losses.length, be: n - wins.length - losses.length,
    winRate: n ? wins.length / n : null, exp: n ? statR / n : null, statR,
    avgWin: wins.length ? gw / wins.length : null, avgLoss: losses.length ? -gl / losses.length : null,
    pf: gl > 0 ? gw / gl : gw > 0 ? Infinity : null,
    pnl: pnls.length ? pnls.reduce((a, b) => a + b, 0) : null,
    adherence: rated.length ? rated.filter(t => t.followed).length / rated.length : null,
  };
}

function groupBy(closed, keyFn, order, labelFn = k => k) {
  const m = new Map();
  closed.forEach(t => [].concat(keyFn(t)).forEach(k => {
    if (k == null || k === '') return;
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(tradeR(t));
  }));
  const keys = order ? order.filter(k => m.has(k)) : [...m.keys()];
  return keys.map(k => {
    const rs = m.get(k), net = rs.reduce((a, b) => a + b, 0);
    return { key: k, label: labelFn(k), n: rs.length, netR: net, winRate: rs.filter(r => r > 0.1).length / rs.length };
  });
}

// how often the pre-session read was right, split by any key
function rateBy(list, keyFn, order, labelFn = k => k, okFn = t => t.biasOk === 'right') {
  const m = new Map();
  list.forEach(t => {
    const k = keyFn(t);
    if (k == null || k === '') return;
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(okFn(t));
  });
  const keys = order ? order.filter(k => m.has(k)) : [...m.keys()];
  return keys.map(k => { const a = m.get(k); return { key: k, label: labelFn(k), n: a.length, rate: a.filter(Boolean).length / a.length }; });
}
function readStats(list) {
  const graded = list.filter(t => !NO_FRAME(t) && (t.biasOk === 'right' || t.biasOk === 'wrong'));
  const called = list.filter(t => t.profile && t.actual);
  const rated = list.filter(t => sessFollowed(t) !== null);
  const drawn = list.filter(t => !NO_FRAME(t) && (t.drawHit === 'yes' || t.drawHit === 'no'));
  const rate = (a, fn) => a.length ? a.filter(fn).length / a.length : null;
  return {
    graded, called,
    bias: rate(graded, t => t.biasOk === 'right'),
    profile: rate(called, t => t.profile === t.actual),
    plan: rate(rated, t => sessFollowed(t)),
    byInval: rateBy(graded, t => t.invalidated, Object.keys(INVAL), k => INVAL[k]),
    draw: rate(drawn, t => t.drawHit === 'yes'),
    bySmt: rateBy(graded, t => !(t.smt || []).length ? null : t.smt.includes('None') ? 'No SMT' : 'SMT at the level', ['SMT at the level', 'No SMT']),
    byPrev: rateBy(graded, t => t.prevType, Object.keys(PREV_TYPE), k => PREV_TYPE[k]),
    byProfile: rateBy(called, t => t.profile, PROFILE_ORDER, profLabel, t => t.profile === t.actual),
    lessons: [...list].filter(t => has(t.lesson)).sort((a, b) => byTime(b, a)).slice(0, 6),
  };
}

function filtered() {
  let list = S.trades;
  if (F.acct !== 'all') list = list.filter(t => t.acct === F.acct);
  if (F.instr !== 'all') list = list.filter(t => t.kind === 'notrade' || t.instrument === F.instr);
  if (F.ver !== 'all') list = list.filter(t => versionOf(t.date) === +F.ver);
  if (F.valid !== 'all') list = list.filter(t => t.kind === 'trade' && t.followed === (F.valid === 'valid'));
  if (F.period !== 'all') {
    const d = new Date(); d.setDate(d.getDate() - Number(F.period));
    const from = isoDay(d);
    list = list.filter(t => (t.date || '') >= from);
  }
  return list;
}

const filteredSessions = () => { const ids = new Set(filtered().map(t => t.sid)); return S.sessions.filter(s => ids.has(s.id)); };

// ───────────────────────── UI atoms ─────────────────────────
const app = $('#app');
let cleanup = [];
const onLeave = fn => cleanup.push(fn);

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('show'), 2200);
}
function seg(name, opts, val, extra = '') {
  return `<div class="seg ${extra}" role="group" data-seg="${name}">${opts.map(([v, l]) =>
    `<button type="button" data-v="${esc(v)}" aria-pressed="${String(v) === String(val)}">${esc(l)}</button>`).join('')}</div>`;
}
function chips(name, opts, selected, extra = '') {
  return `<div class="chips" data-chips="${name}">${opts.map(o =>
    `<button type="button" class="chip ${extra}" data-v="${esc(o)}" aria-pressed="${selected.includes(o)}">${esc(o)}</button>`).join('')}</div>`;
}
const tag = (text, c = '') => `<span class="tag ${c}">${esc(text)}</span>`;
// editorial stat: big number, small grey label, hairline-divided (no box). data-count = counts up when the view is entered
const stat = (k, v, c = '', s = '') => `<div class="stat"><div class="k">${esc(k)}</div><div class="v mono ${c}" data-count>${v}</div><div class="s">${s || '&nbsp;'}</div></div>`;

// ── motion: only on entering a view, never on filter re-renders; off for reduced motion
const reducedMotion = () => window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
function countUp(root) {
  if (reducedMotion()) return;
  const re = /\d[\d,]*(?:\.\d+)?/g;
  const targets = [];
  $$('[data-count]', root).filter(el => root !== app || !el.closest('.reveal')).forEach(el => {   // blocks that reveal on scroll count when they appear
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) if (re.test(n.data)) { re.lastIndex = 0; targets.push([n, n.data]); }
  });
  if (!targets.length) return;
  const held = [...new Set(targets.map(([n]) => n.parentElement))].filter(Boolean);
  held.forEach(el => { el.style.minWidth = el.getBoundingClientRect().width + 'px'; });
  const fmt = (m, e) => {
    const dec = (m.split('.')[1] || '').length, v = parseFloat(m.replace(/,/g, '')) * e;
    return m.includes(',') ? v.toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec }) : v.toFixed(dec);
  };
  const t0 = performance.now(), dur = 700;
  const step = now => {
    const p = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - p, 3);   // ease-out cubic, no overshoot
    targets.forEach(([n, orig]) => { n.data = p === 1 ? orig : orig.replace(re, m => fmt(m, e)); });
    if (p < 1) requestAnimationFrame(step);
    else held.forEach(el => { el.style.minWidth = ''; });
  };
  targets.forEach(([n, orig]) => { n.data = orig.replace(re, m => fmt(m, 0)); });
  requestAnimationFrame(step);
}
function enterView() {
  if (reducedMotion()) return;
  app.classList.remove('view-in');
  void app.offsetWidth;   // restart the animation
  app.classList.add('view-in');
  clearTimeout(enterView._t);
  enterView._t = setTimeout(() => app.classList.remove('view-in'), 1200);   // later re-renders (filters, search) stay still
  countUp(app);
  reveal(app);
}
// blocks below the fold fade + rise once as they scroll in (once per view entry)
let revealIO = null;
function reveal(root) {
  if (revealIO) revealIO.disconnect();
  revealIO = null;
  const els = $$('.reveal', root);
  const play = el => { countUp(el); drawIn(el); };
  if (!('IntersectionObserver' in window)) { els.forEach(play); return; }
  revealIO = new IntersectionObserver((es, obs) => es.forEach(e => { if (e.isIntersecting) { obs.unobserve(e.target); e.target.classList.add('rv-in'); play(e.target); } }), { rootMargin: '0px 0px -8% 0px' });
  els.forEach(el => { el.classList.add('rv'); revealIO.observe(el); });
}
function drawIn(root) {
  $$('[data-draw]', root).forEach(p => {
    if (!p.getTotalLength || !p.animate) return;
    const L = p.getTotalLength(), dash = `${L} ${L}`;
    p.animate([{ strokeDasharray: dash, strokeDashoffset: L }, { strokeDasharray: dash, strokeDashoffset: 0 }], { duration: 700, easing: 'cubic-bezier(.22, .61, .36, 1)' });
  });
  $$('.chart .area, .chart .dot, .chart .last-v', root).forEach(x => x.animate && x.animate([{ opacity: 0 }, { opacity: 0, offset: .5 }, { opacity: 1 }], { duration: 900, easing: 'ease-out' }));
}

function filterBar() {
  const instrs = [...new Set(S.trades.map(t => t.instrument).filter(Boolean))];
  return seg('valid', [['all', 'All trades'], ['valid', 'Valid'], ['invalid', 'Invalid']], F.valid)
    + seg('acct', [['all', 'All'], ['backtest', 'Backtest'], ['demo', 'Demo'], ['live', 'Live']], F.acct)
    + seg('period', [['30', '30d'], ['90', '90d'], ['all', 'All time']], F.period)
    + (versions().length > 1 ? `<select class="sel" data-filter="ver" aria-label="Rule version"><option value="all">All versions</option>${versions().map(v => `<option value="${v.n}" ${String(F.ver) === String(v.n) ? 'selected' : ''}>Version ${v.n}</option>`).join('')}</select>` : '')
    + (instrs.length > 1 ? `<select class="sel" data-filter="instr" aria-label="Instrument"><option value="all">All instruments</option>${instrs.map(i => `<option ${F.instr === i ? 'selected' : ''}>${esc(i)}</option>`).join('')}</select>` : '');
}
function bindFilters(rerender) {
  $$('.filters [data-seg] button').forEach(b => b.addEventListener('click', () => {
    F[b.parentElement.dataset.seg] = b.dataset.v; prefs.set('filters', F); rerender();
  }));
  $$('.filters [data-filter]').forEach(s => s.addEventListener('change', () => { F[s.dataset.filter] = s.value; prefs.set('filters', F); rerender(); }));
}
function sampleBanner() {
  return S.trades.some(t => t.sample)
    ? `<div class="banner"><span>Sample data is loaded so you can see how everything works. It’s tagged and easy to remove.</span><button type="button" id="rm-sample">Remove sample data</button></div>`
    : '';
}
function bindSampleBanner(rerender) {
  const b = $('#rm-sample');
  if (!b) return;
  b.addEventListener('click', async () => {
    for (const x of S.sessions.filter(x => x.sample)) await DB.del('trades', x.id, true);
    S.sessions = S.sessions.filter(x => !x.sample);
    rebuild();
    toast('Sample data removed');
    rerender();
  });
}

// ───────────────────────── dashboard ─────────────────────────
function viewDashboard() {
  if (!S.sessions.length) return viewWelcome();
  const list = filtered();
  const st = stats(list);
  const rd = readStats(filteredSessions());   // the read is graded once per day, however many trades
  const nts = list.filter(t => t.kind === 'notrade');
  const month = prefs.get('calMonth', latestMonth(list));
  const pf = st.pf == null ? '—' : st.pf === Infinity ? '∞' : st.pf.toFixed(2);

  const due = checkpointDue();
  app.innerHTML = `
  ${sampleBanner()}
  ${due ? `<div class="banner"><span>${due} sessions on version ${activeVersion()}: time for a checkpoint.</span><a href="#review/checkpoint">Open the checkpoint</a></div>` : ''}
  <header class="page-head">
    <div><h1>Dashboard</h1><p class="sub">${plural(st.n, 'closed trade')}${F.valid === 'all' ? ' · ' + plural(nts.length, 'no-trade day') : ' · ' + F.valid + ' trades only'}</p></div>
    <div class="filters">${filterBar()}</div>
  </header>

  ${scoreboard(st, list)}

  <section class="stats" aria-label="Key statistics">
    <div class="stats-hero">
      ${stat('Net result', fmtR(st.netR), cls(st.netR), st.pnl != null ? `<span class="${cls(st.pnl)}">${fmtUsd(st.pnl)}</span>` : '')}
      ${stat('Win rate', fmtPct(st.winRate), '', `${st.wins}W · ${st.losses}L · ${st.be}BE`)}
      ${stat('Closed trades', String(st.n), '', F.valid === 'all' ? plural(nts.length, 'no-trade day') : F.valid + ' trades only')}
    </div>
    <div class="stats-sub">
      ${stat('Expectancy', fmtR(st.exp), cls(st.exp), 'average R per trade')}
      ${stat('Profit factor', pf, st.pf == null ? '' : st.pf >= 1 ? 'pos' : 'neg', 'gross win ÷ gross loss')}
      ${stat('Avg win / loss', `${st.avgWin == null ? '—' : '+' + st.avgWin.toFixed(1)} / ${st.avgLoss == null ? '—' : '−' + Math.abs(st.avgLoss).toFixed(1)}`, '', 'in R')}
      ${stat('Max drawdown', st.maxDD ? '−' + st.maxDD.toFixed(2) + 'R' : '0.00R', st.maxDD ? 'neg' : '', 'peak to trough')}
      ${stat('Rules followed', fmtPct(st.adherence), st.adherence == null ? '' : st.adherence >= .9 ? 'pos' : 'neg', 'target 90% or more')}
      ${stat('Current streak', st.streak ? `${st.streak.n} ${st.streak.type === 'win' ? 'W' : 'L'}` : '—', st.streak ? (st.streak.type === 'win' ? 'pos' : 'neg') : '', st.streak ? (st.streak.type === 'win' ? 'wins in a row' : 'losses in a row') : 'breakevens ignored')}
    </div>
  </section>

  <section class="ed-block reveal" aria-labelledby="eq-h">
    ${edHead('01', 'Equity', 'eq-h', `${plural(st.eq.length, 'trade')}${st.eq.length ? ' · ' + fmtDate(st.eq[0].t.date) + ' – ' + fmtDate(st.eq[st.eq.length - 1].t.date) : ''} · ${scopeLabel()}`)}
    <div class="eq-top"><div class="eq-big mono ${cls(st.netR)}" data-count>${st.n ? fmtR(st.netR) : '—'}</div><p class="eq-sub">cumulative R${st.maxDD ? ` · <span class="neg">−${st.maxDD.toFixed(2)}R</span> max drawdown` : ''}</p></div>
    <div class="chart eq-chart" id="eq"></div>
  </section>

  <section class="ed-block reveal" aria-labelledby="hm-h">${heatmap(list)}</section>

  <section class="row one">${ftmoCard()}</section>

  <section class="row three">
    <article class="card">${testCard(st)}</article>
    <article class="card">${calendar(list, month)}</article>
    <article class="card">${bars('By weekday', groupBy(st.closed, t => weekday(t.date), ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']))}</article>
  </section>

  <section class="row three">
    <article class="card">${readCard(rd)}</article>
    <article class="card">${rateBars('Bias accuracy by yesterday’s candle', rd.byPrev, 'which daily setups do you read best?')}
      <div class="rule-gap"></div>${rateBars('Bias accuracy with or without SMT', rd.bySmt)}
      <div class="rule-gap"></div>${rateBars('Bias right, by whether you called it invalidated', rd.byInval, 'does your invalidation call work?')}</article>
    <article class="card">${rateBars('Profile called correctly', rd.byProfile, 'expected profile vs what happened')}</article>
  </section>

  <section class="row three">
    <article class="card">${bars('By daily profile', groupBy(st.closed, t => t.profile, PROFILE_ORDER, profLabel))}
      <div class="rule-gap"></div>${bars('Initial read vs a flipped read', groupBy(st.closed, readRel, READ_REL))}
      <div class="rule-gap"></div>${bars('Direction vs the read in force at entry', groupBy(st.closed, readForce, FORCE), 'the read you set on each trade (older days: their timed steps)')}</article>
    <article class="card">${bars('By entry time (ET)', groupBy(st.closed, timeBucket, BUCKETS))}</article>
    <article class="card">${bars('By entry timeframe', groupBy(st.closed, t => t.entryTf, ENTRY_TF))}
      <div class="rule-gap"></div>${bars('By stop handling', groupBy(st.closed, t => t.stopMgmt, Object.keys(STOP_MGMT), k => STOP_MGMT[k]))}</article>
  </section>

  <section class="row three">
    <article class="card">${bars('Valid vs invalid trades', groupBy(st.closed, t => t.followed === true ? 'Valid' : t.followed === false ? 'Invalid' : null, ['Valid', 'Invalid']))}
      <div class="rule-gap"></div>${bars('Room at entry', groupBy(st.closed, t => { const r = roomR(t); return r == null ? null : r >= 2 ? ROOM[0] : ROOM[1]; }, ROOM))}</article>
    <article class="card">${bars('Cost of mistakes', groupBy(st.closed, t => t.mistakes || [], MISTAKES), 'net R per tag')}</article>
    <article class="card">${lessonsCard(rd.lessons)}</article>
  </section>

  <section class="row three">
    <article class="card">${bars('Traded the pair showing strength at entry', groupBy(st.closed, t => t.ledPair === 'yes' ? 'Stronger' : t.ledPair === 'no' ? 'Not stronger' : null, ['Stronger', 'Not stronger']))}</article>
    <article class="card">${bars('Which rule broke', groupBy(st.closed, t => t.broke || [], RULE_BREAKS), 'net R per rule')}</article>
    <article class="card">${bars('By session of the entry', groupBy(st.closed, entryLevel, LEVELS), 'level 1 = NY after 9:30')}</article>
  </section>

  <section class="row one">
    <article class="card">${recent(list)}</article>
  </section>`;

  renderTicker();   // follows the dashboard scope
  bindFtmo();
  bindFilters(viewDashboard);
  bindSampleBanner(viewDashboard);
  drawEquity($('#eq'), st.eq);
  bindCalendar(list);
  bindHeatmap();
  const onResize = debounce(() => { const el = $('#eq'); if (el) drawEquity(el, st.eq); }, 120);
  window.addEventListener('resize', onResize);
  onLeave(() => window.removeEventListener('resize', onResize));
}

function viewWelcome() {
  app.innerHTML = `
  <article class="card hero">
    <h1>Start your journal</h1>
    <p>Log every session, including the days you don’t trade. The statistics only become honest once the sample is big enough and the losses are in it too.</p>
    <ol>
      <li><strong>Backtest</strong> entries build your 50-trade system test.</li>
      <li><strong>Demo</strong> and <strong>Live</strong> stay separate, so real money is never mixed with replay results.</li>
      <li>Paste screenshots straight in with <span class="kbd">⌘V</span>: daily chart, profile, entry, result.</li>
    </ol>
    <div class="hero-actions">
      <a class="btn primary" href="#new">Log your first trade</a>
      <button class="btn" type="button" id="load-sample">Explore with sample data</button>
    </div>
    <p class="small muted" style="margin:18px 0 0">Your data is stored only in this browser. Export a backup from Settings regularly.</p>
  </article>`;
  $('#load-sample').addEventListener('click', loadSample);
}

async function loadSample() {
  const data = toSessions(sampleData()).map(x => x.session);
  for (const x of data) await DB.put('trades', x, true);
  S.sessions.push(...data);
  rebuild();
  F.acct = 'all'; F.period = 'all'; F.instr = 'all'; prefs.set('filters', F);
  prefs.set('calMonth', null);
  toast('Sample data loaded');
  route();
}

function latestMonth(list) {
  const last = [...list].sort(byTime).pop();
  return (last && last.date ? last.date : today()).slice(0, 7);
}

function testCard(st) {
  const T = S.settings.testTarget, E = S.settings.expTarget;
  const p = Math.min(1, st.n / T);
  let status, tone = '';
  if (st.n < T) status = `Collecting data: ${plural(T - st.n, 'trade')} to go before judging the system.`;
  else if (st.exp >= E) { status = 'Edge threshold met. Scale risk slowly.'; tone = 'pos'; }
  else if (st.exp > 0) { status = 'Positive but below target. Fix one thing, then retest.'; tone = 'warn'; }
  else { status = 'Negative expectancy. Rethink before risking money.'; tone = 'neg'; }
  return `
    <div class="card-h"><h2>System test</h2><span class="muted small">${scopeLabel()}</span></div>
    <div class="test-big mono">${st.n}<span class="muted">/${T}</span></div>
    <div class="progress" role="progressbar" aria-valuemin="0" aria-valuemax="${T}" aria-valuenow="${st.n}"><span style="width:${(p * 100).toFixed(1)}%"></span></div>
    <dl class="test-dl">
      <div><dt>Expectancy</dt><dd class="mono ${cls(st.exp)}">${fmtR(st.exp)}</dd></div>
      <div><dt>Target</dt><dd class="mono">+${E.toFixed(2)}R</dd></div>
    </dl>
    <p class="status ${tone}">${status}</p>`;
}

function bars(title, groups, note) {
  const head = `<div class="card-h"><h2>${esc(title)}</h2>${note ? `<span class="muted small">${esc(note)}</span>` : ''}</div>`;
  if (!groups.length) return head + '<p class="empty">No data yet.</p>';
  const max = Math.max(0.5, ...groups.map(g => Math.abs(g.netR)));
  return head + `<ul class="bars">${groups.map(g => {
    const w = (Math.abs(g.netR) / max * 50).toFixed(1);
    const pos = g.netR >= 0 ? `left:50%;width:${w}%` : `right:50%;width:${w}%`;
    return `<li><span class="b-label">${esc(g.label)}</span><span class="b-meta mono muted">${g.n} · ${fmtPct(g.winRate)}</span><span class="b-track"><span class="b-fill ${cls(g.netR)}" style="${pos}"></span></span><span class="b-val mono ${cls(g.netR)}">${fmtR(g.netR, 1)}</span></li>`;
  }).join('')}</ul>`;
}

function rateBars(title, groups, note) {
  const head = `<div class="card-h"><h2>${esc(title)}</h2></div>${note ? `<p class="card-note">${esc(note)}</p>` : ''}`;
  if (!groups.length) return head + '<p class="empty">Grade a few sessions to see this.</p>';
  return head + `<ul class="bars rate">${groups.map(g => `<li><span class="b-label">${esc(g.label)}</span><span class="b-meta mono muted">n ${g.n}</span>
    <span class="b-track"><span class="b-fill ${g.rate >= .5 ? 'pos' : 'neg'}" style="left:0;width:${(g.rate * 100).toFixed(1)}%"></span></span>
    <span class="b-val mono ${g.rate >= .5 ? 'pos' : 'neg'}">${fmtPct(g.rate)}</span></li>`).join('')}</ul>`;
}

function readCard(rd) {
  const tone = v => v == null ? '' : v >= .5 ? 'pos' : 'neg';
  return `<div class="card-h"><h2>Reading the day</h2><span class="muted small">${plural(rd.graded.length, 'graded session')}</span></div>
    <div class="test-big mono ${tone(rd.bias)}">${fmtPct(rd.bias)}</div>
    <p class="small muted" style="margin:-6px 0 0">of daily biases were right</p>
    <dl class="test-dl">
      <div><dt>Profile called</dt><dd class="mono ${tone(rd.profile)}">${fmtPct(rd.profile)}</dd></div>
      <div><dt>Draw reached</dt><dd class="mono ${tone(rd.draw)}">${fmtPct(rd.draw)}</dd></div>
      <div><dt>Rules followed</dt><dd class="mono ${rd.plan == null ? '' : rd.plan >= .9 ? 'pos' : 'neg'}">${fmtPct(rd.plan)}</dd></div>
    </dl>
    <p class="status">${rd.graded.length < 20 ? `Too early to judge: ${plural(20 - rd.graded.length, 'more session')} before these numbers mean much.` : 'Enough sessions to start trusting these splits.'}</p>`;
}

function lessonsCard(items) {
  return `<div class="card-h"><h2>Latest lessons</h2><span class="muted small">one sentence per session</span></div>
  ${items.length ? `<ul class="lessons">${items.map(t => `<li><a href="#trade/${t.id}">
    <span class="mono muted small">${fmtDate(t.date)}${t.biasOk ? ` · <span class="${t.biasOk === 'right' ? 'pos' : 'neg'}">bias ${t.biasOk}</span>` : ''}</span>
    <q>${esc(t.lesson)}</q></a></li>`).join('')}</ul>` : '<p class="empty">Lessons you write after each session show up here.</p>'}`;
}

// scoreboard: one bordered strip, four numbers read off the same scope as the stats
function scoreboard(st, list) {
  const days = [...dayAgg(list).entries()].filter(([, a]) => a.n);
  const won = days.filter(([, a]) => a.r > 0.1).length;
  const best = days.reduce((b, d) => (!b || d[1].r > b[1].r ? d : b), null);
  const cell = (k, v, c, sub) => `<div class="sb-c"><div class="k">${esc(k)}</div><div class="v ${c}" data-count>${v}</div><div class="s">${sub}</div></div>`;
  return `<section class="sb" aria-label="Scoreboard">
    ${cell('Trades', String(st.n), '', esc(scopeLabel()))}
    ${cell('Win days', days.length ? `${won}/${days.length}` : '—', '', days.length ? fmtPct(won / days.length) + ' of trading days' : 'no closed trades')}
    ${cell('Best day', best ? fmtR(best[1].r) : '—', best ? cls(best[1].r) : '', best ? fmtDate(best[0]) : '&nbsp;')}
    ${cell('Rules followed', fmtPct(st.adherence), st.adherence == null ? '' : st.adherence >= .9 ? 'pos' : 'neg', 'target 90% or more')}
  </section>`;
}
const scopeLabel = () => F.acct === 'all' ? 'all accounts' : ACCTS[F.acct].toLowerCase();
// editorial block header: 01 / Heading, hairline below, small grey uppercase meta on the right
const edHead = (n, title, id, meta) => `<header class="ed-head"><h2 id="${id}"><span class="ed-num mono">${n} /</span> ${esc(title)}</h2><span class="ed-meta">${esc(meta)}</span></header>`;
// per trading day (the session's date): net R of closed trades, closed / total trades, no-trade entries, the sessions behind it
function dayAgg(list) {
  const m = new Map();
  list.forEach(t => {
    if (!t.date) return;
    if (!m.has(t.date)) m.set(t.date, { r: 0, n: 0, k: 0, nt: 0, ids: [] });
    const d = m.get(t.date);
    const sid = t.sid || t.id;   // trade rows carry their own id; the session is what a day opens
    if (!d.ids.includes(sid)) d.ids.push(sid);
    if (t.kind === 'notrade') { d.nt++; return; }
    d.k++;
    const r = tradeR(t);
    if (r != null) { d.r += r; d.n++; }
  });
  return m;
}
// a day opens like a trades row: its session, or the Trades list filtered to that day when several sessions share it
function openDay(ds, ids) {
  if (ids.length === 1) { location.hash = '#trade/' + ids[0]; return; }
  prefs.set('tq', Object.assign(prefs.get('tq', {}), { day: ds }));
  location.hash = '#trades';
}

function calendar(list, ym) {
  const [y, m] = ym.split('-').map(Number);
  const first = new Date(y, m - 1, 1);
  const nDays = new Date(y, m, 0).getDate();
  const lead = (first.getDay() + 6) % 7;
  const agg = dayAgg(list.filter(t => t.date && t.date.startsWith(ym)));
  const vals = [...agg.values()];
  const maxA = Math.max(2, ...vals.map(v => Math.abs(v.r)));
  const tot = vals.reduce((a, v) => a + v.r, 0);
  const td = today();
  let cells = '';
  for (let i = 0; i < lead; i++) cells += '<span class="cal-cell blank"></span>';
  for (let d = 1; d <= nDays; d++) {
    const ds = `${ym}-${pad2(d)}`, a = agg.get(ds), dow = (lead + d - 1) % 7;
    let c = 'cal-cell', style = '', inner = `<span class="cal-d">${d}</span>`, attrs = 'tabindex="-1" disabled';
    if (dow > 4) c += ' wknd';
    if (a && a.n) {
      c += ' has ' + (a.r > 0.1 ? 'pos' : a.r < -0.1 ? 'neg' : 'flat');
      style = `--a:${(0.16 + 0.6 * Math.min(1, Math.abs(a.r) / maxA)).toFixed(2)}`;
      inner += `<span class="cal-r mono">${fmtR(a.r, 1)}</span>`;
      attrs = `aria-label="${fmtDate(ds)}: ${fmtR(a.r, 1)}"`;
    } else if (a && a.nt) {
      c += ' nt'; inner += '<span class="cal-r mono muted">pass</span>'; attrs = `aria-label="${fmtDate(ds)}: no-trade day"`;
    }
    if (ds === td) c += ' today';
    cells += `<button type="button" class="${c}" style="${style}" data-day="${ds}" ${attrs}>${inner}</button>`;
  }
  const label = first.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
  return `<div class="card-h"><h2>${label}</h2><div class="cal-nav"><span class="mono ${cls(tot)}">${fmtR(tot, 1)}</span><button type="button" class="icon-btn" data-cal="-1" aria-label="Previous month">‹</button><button type="button" class="icon-btn" data-cal="1" aria-label="Next month">›</button></div></div>
  <div class="cal-grid">${['M', 'T', 'W', 'T', 'F', 'S', 'S'].map(x => `<span class="cal-h">${x}</span>`).join('')}${cells}</div>`;
}
function bindCalendar(list) {
  $$('[data-cal]').forEach(b => b.addEventListener('click', () => {
    const [y, m] = prefs.get('calMonth', latestMonth(list)).split('-').map(Number);
    const d = new Date(y, m - 1 + Number(b.dataset.cal), 1);
    prefs.set('calMonth', d.getFullYear() + '-' + pad2(d.getMonth() + 1));
    viewDashboard();
  }));
  $$('.cal-cell[data-day]:not([disabled])').forEach(b => b.addEventListener('click', () => {
    prefs.set('tq', Object.assign(prefs.get('tq', {}), { day: b.dataset.day }));
    location.hash = '#trades';
  }));
}

// ── daily heatmap: weeks as columns, Mon–Fri rows (+ Sat / Sun rows only when such days exist in the window)
const HM_WEEKS = 26, HM_CAP = 3.4;
const addDay = (ds, n) => { const d = new Date(ds + 'T12:00:00'); d.setDate(d.getDate() + n); return isoDay(d); };
const dow0 = ds => (new Date(ds + 'T12:00:00').getDay() + 6) % 7;   // 0 = Monday
function heatmap(list) {
  const days = dayAgg(list), td = today();
  const lastDay = [...days.keys()].filter(d => d <= td).sort().pop() || td;   // the 26 weeks up to the latest entry
  const start = addDay(addDay(lastDay, -dow0(lastDay)), -(HM_WEEKS - 1) * 7), end = addDay(start, HM_WEEKS * 7 - 1);
  const rows = [0, 1, 2, 3, 4, ...[5, 6].filter(k => [...days.keys()].some(d => d >= start && d <= end && dow0(d) === k))];
  const RL = ['Mon', '', 'Wed', '', 'Fri', 'Sat', 'Sun'];
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  let head = '<span></span>', body = '', net = 0, nDays = 0;
  const monthOf = w => +addDay(start, w * 7).slice(5, 7);
  const starts = w => w > 0 && monthOf(w) !== monthOf(w - 1);
  for (let w = 0; w < HM_WEEKS; w++) {   // a label where a month starts; the partial first month only if the next start is 3+ weeks away
    const lab = starts(w) || (w === 0 && !starts(1) && !starts(2));
    head += `<span class="hm-m">${lab ? MON[monthOf(w) - 1] : ''}</span>`;
  }
  rows.forEach(k => {
    body += `<span class="hm-wd${k > 4 ? ' wk' : ''}">${RL[k]}</span>`;
    for (let w = 0; w < HM_WEEKS; w++) {
      const ds = addDay(start, w * 7 + k), a = days.get(ds);
      if (ds > td) { body += '<span class="hm-c future"></span>'; continue; }
      if (!a) { body += `<span class="hm-c${k > 4 ? ' wk' : ''}"></span>`; continue; }
      const traded = a.k > 0, o = !traded ? 'nt' : a.n === 0 ? 'open' : a.r > 0.1 ? 'win' : a.r < -0.1 ? 'loss' : 'flat';
      const amt = (0.3 + 0.7 * Math.min(Math.abs(a.r), HM_CAP) / HM_CAP).toFixed(2);
      const read = `${weekday(ds)} ${fmtDate(ds)} · ${traded ? (a.n ? fmtR(a.r) : 'open') + ' · ' + plural(a.k, 'trade') : 'no trade'}`;
      if (traded) { net += a.r; nDays++; }
      body += `<button type="button" class="hm-c ${o}${k > 4 ? ' wk' : ''}" style="--a:${amt}" data-day="${ds}" data-ids="${a.ids.join(' ')}" data-read="${esc(read)}" aria-label="${esc(read)}" tabindex="-1"></button>`;
    }
  });
  const sw = (c, a) => `<i class="hm-c ${c}" style="--a:${a}"></i>`;
  return `${edHead('02', 'Calendar', 'hm-h', `${fmtDate(start)} – ${fmtDate(lastDay)} · ${scopeLabel()}`)}
    <div class="hm-scroll"><div class="hm" style="--rows:${rows.length}" role="group" aria-label="Daily results, ${HM_WEEKS} weeks. Arrow keys move between days, Enter opens one.">${head}${body}</div></div>
    <div class="hm-foot">
      <p class="hm-read mono" aria-live="polite" data-idle="${esc(nDays ? `${plural(nDays, 'trading day')} · ${fmtR(net)} net` : 'No trades in these weeks')}">${esc(nDays ? `${plural(nDays, 'trading day')} · ${fmtR(net)} net` : 'No trades in these weeks')}</p>
      <div class="hm-legend" aria-hidden="true"><span>Loss</span>${sw('loss', 1)}${sw('loss', .55)}${sw('nt', 1)}<span>No trade</span>${sw('win', .55)}${sw('win', 1)}<span>Win</span><span class="muted">· darker = bigger R</span></div>
    </div>`;
}
function bindHeatmap() {
  const cells = $$('.hm button.hm-c').sort((a, b) => a.dataset.day.localeCompare(b.dataset.day));
  const read = $('.hm-read');
  if (!cells.length || !read) return;
  const idle = read.dataset.idle;
  cells[cells.length - 1].tabIndex = 0;   // one tab stop for the grid; arrows move within it
  const show = c => { read.textContent = c.dataset.read; };
  cells.forEach((c, i) => {
    c.addEventListener('mouseenter', () => show(c));
    c.addEventListener('mouseleave', () => { if (document.activeElement !== c) read.textContent = idle; });
    c.addEventListener('focus', () => { cells.forEach(x => { x.tabIndex = x === c ? 0 : -1; }); show(c); });
    c.addEventListener('blur', () => { read.textContent = idle; });
    c.addEventListener('click', () => openDay(c.dataset.day, c.dataset.ids.split(' ')));
    c.addEventListener('keydown', e => {
      const j = { ArrowLeft: i - 1, ArrowUp: i - 1, ArrowRight: i + 1, ArrowDown: i + 1, Home: 0, End: cells.length - 1 }[e.key];
      if (j == null) return;
      e.preventDefault();
      cells[Math.max(0, Math.min(cells.length - 1, j))].focus();
    });
  });
}

function recent(list) {
  const items = [...list].sort((a, b) => byTime(b, a)).slice(0, 7);
  return `<div class="card-h"><h2>Latest entries</h2><a class="link small" href="#trades">View all</a></div>
  ${items.length ? `<ul class="recent">${items.map(t => {
    const r = tradeR(t);
    const what = t.kind === 'notrade' ? 'No-trade day' : `${esc(t.instrument)} · ${t.dir === 'short' ? 'Short' : 'Long'}${t.profile ? ' · ' + esc(profLabel(t.profile)) : ''}`;
    return `<li><a href="#trade/${t.id}"><span class="mono muted">${fmtDate(t.date)}</span><span>${what}</span><span class="mono ${cls(r)}">${t.kind === 'notrade' ? '<span class="muted">pass</span>' : fmtR(r)}</span></a></li>`;
  }).join('')}</ul>` : '<p class="empty">Nothing logged in this filter.</p>'}`;
}

function niceStep(range) {
  const raw = range / 4, mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const n = raw / mag;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * mag;
}
function drawEquity(el, eq) {
  if (!el) return;
  el.onkeydown = el.onfocus = el.onblur = null;
  if (!eq.length) { el.removeAttribute('tabindex'); el.innerHTML = '<div class="empty-chart">Close your first trade to start the curve.</div>'; return; }
  const w = Math.max(280, el.clientWidth), h = el.clientHeight || 280, narrow = w < 520;
  const pl = narrow ? 38 : 46, pr = narrow ? 62 : 68, pt = 18, pb = 26;   // right room for the last-value label
  const series = [0, ...eq.map(p => p.cum)];   // point 0 = before the first trade
  let mn = Math.min(...series), mx = Math.max(...series);
  if (mx - mn < 1) { mx += .5; mn -= .5; }
  const padV = (mx - mn) * .08; mn -= padV; mx += padV;
  const N = series.length - 1;
  const X = i => pl + (w - pl - pr) * (N ? i / N : 1);
  const Y = v => pt + (mx - v) / (mx - mn) * (h - pt - pb);
  const f = v => v.toFixed(1);
  const step = niceStep(mx - mn);
  let grid = '';
  for (let v = Math.ceil(mn / step) * step; v <= mx + 1e-9; v += step) {
    const y = f(Y(v));
    grid += `<line class="${Math.abs(v) < 1e-9 ? 'zero' : 'grid'}" x1="${pl}" x2="${w - pr}" y1="${y}" y2="${y}"/><text class="ax" x="${pl - 8}" y="${+y + 3.5}" text-anchor="end">${(v > 0 ? '+' : '') + (+v.toFixed(2))}R</text>`;
  }
  const line = series.map((v, i) => `${i ? 'L' : 'M'}${f(X(i))},${f(Y(v))}`).join('');
  const zy = f(Y(0));
  const area = `${line}L${f(X(N))},${zy}L${f(X(0))},${zy}Z`;   // between the curve and zero, split by two clips: green above, red below
  const T = S.settings.testTarget, last = series[N];
  const test = T && N >= T ? `<line class="test" x1="${f(X(T))}" x2="${f(X(T))}" y1="${pt}" y2="${h - pb}"/><text class="ax test-l" x="${f(X(T) + 5)}" y="${pt + 8}">${T}-trade test</text>` : '';
  el.tabIndex = 0;
  el.setAttribute('role', 'group');
  el.setAttribute('aria-label', `Equity curve: ${fmtR(last)} over ${plural(N, 'trade')}. Arrow keys step through trades.`);
  el.innerHTML = `<svg viewBox="0 0 ${w} ${h}" aria-hidden="true">
    <clipPath id="eq-up"><rect x="0" y="0" width="${w}" height="${zy}"/></clipPath>
    <clipPath id="eq-down"><rect x="0" y="${zy}" width="${w}" height="${f(h - Y(0))}"/></clipPath>
    <path class="area up" d="${area}" clip-path="url(#eq-up)"/>
    <path class="area down" d="${area}" clip-path="url(#eq-down)"/>
    ${grid}
    ${test}
    <path class="line" d="${line}" data-draw/>
    <circle class="dot" cx="${f(X(N))}" cy="${f(Y(last))}" r="3.5"/>
    <text class="last-v ${cls(last)}" x="${f(X(N) + 8)}" y="${f(Y(last) + 4)}">${fmtR(last)}</text>
    <text class="ax" x="${pl}" y="${h - 6}">${fmtDate(eq[0].t.date)}</text>
    <text class="ax" x="${w - pr}" y="${h - 6}" text-anchor="end">${fmtDate(eq[N - 1].t.date)}</text>
    <line class="cursor" x1="0" x2="0" y1="${pt}" y2="${h - pb}" visibility="hidden"/>
    <circle class="cur-dot" r="4" visibility="hidden"/>
    <rect x="${pl}" y="0" width="${w - pl - pr}" height="${h}" fill="transparent" class="hit"/>
  </svg><div class="tip" hidden></div><p class="sr-only" aria-live="polite"></p>`;
  const tip = $('.tip', el), cur = $('.cursor', el), cd = $('.cur-dot', el), live = $('.sr-only', el);
  let at = N;
  const show = i => {
    at = Math.max(1, Math.min(N, i));
    const p = eq[at - 1], x = X(at), y = Y(series[at]);
    cur.setAttribute('x1', x); cur.setAttribute('x2', x); cur.setAttribute('visibility', 'visible');
    cd.setAttribute('cx', x); cd.setAttribute('cy', y); cd.setAttribute('visibility', 'visible');
    tip.hidden = false;
    tip.style.left = Math.max(80, Math.min(w - 80, x)) + 'px';
    tip.style.top = y + 'px';
    const txt = `Trade ${at} · ${fmtDate(p.t.date)} · ${fmtR(p.r)}`;
    tip.innerHTML = `${txt}<br>Total ${fmtR(p.cum)}`;
    live.textContent = `${txt}, total ${fmtR(p.cum)}`;
  };
  const out = () => { tip.hidden = true; cur.setAttribute('visibility', 'hidden'); cd.setAttribute('visibility', 'hidden'); };
  const move = ev => {
    const box = el.getBoundingClientRect();
    const x = (ev.touches ? ev.touches[0].clientX : ev.clientX) - box.left;
    show(Math.round((x - pl) / (w - pl - pr) * N));
  };
  const hit = $('.hit', el);
  hit.addEventListener('mousemove', move);
  hit.addEventListener('touchmove', move, { passive: true });
  hit.addEventListener('mouseleave', () => { if (document.activeElement !== el) out(); });
  el.onfocus = () => show(at);
  el.onblur = out;
  el.onkeydown = e => {
    const j = { ArrowLeft: at - 1, ArrowDown: at - 1, ArrowRight: at + 1, ArrowUp: at + 1, Home: 1, End: N, PageUp: at + 10, PageDown: at - 10 }[e.key];
    if (j == null) return;
    e.preventDefault();
    show(j);
  };
}
function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }

// ───────────────────────── trades list ─────────────────────────
function viewTrades() {
  const q = Object.assign({ text: '', out: 'all', day: '', prof: '', shots: false }, prefs.get('tq', {}));
  const mode = prefs.get('tview', 'list') === 'gallery' ? 'gallery' : 'list';
  let list = filtered();
  if (q.day) list = list.filter(t => t.date === q.day);
  if (q.out !== 'all') list = list.filter(t => q.out === 'notrade' ? t.kind === 'notrade' : t.kind === 'trade' && outcome(tradeR(t)) === q.out);
  if (q.text) {
    const s = q.text.toLowerCase();
    list = list.filter(t => [t.instrument, t.notes, profLabel(t.profile), t.lesson, t.failSign, t.planEntry, t.planStop, t.planPartial, t.planTarget, t.draw, t.unfolded, ...(t.log || []).map(x => x.text), ...(t.mistakes || []), ...(t.reasons || []), ...Object.values(t.review || {})]
      .join(' ').toLowerCase().includes(s));
  }
  list = [...list].sort((a, b) => byTime(b, a));
  const profs = mode === 'gallery' ? PROFILE_ORDER.filter(k => list.some(t => t.profile === k)) : [];
  if (mode === 'gallery') {   // quick chips: only in the gallery, on fields entries already have
    if (q.prof && profs.includes(q.prof)) list = list.filter(t => t.profile === q.prof);
    if (q.shots) list = list.filter(t => (t.images || []).length);
  }
  const active = ['valid', 'acct', 'period', 'ver', 'instr'].filter(k => String(F[k]) !== 'all').length
    + [q.text, q.out !== 'all', q.day, mode === 'gallery' && q.prof && profs.includes(q.prof), mode === 'gallery' && q.shots].filter(Boolean).length;
  const quick = mode === 'gallery' ? `<div class="chips g-chips" role="group" aria-label="Quick filters">
    <button type="button" class="chip" data-q="prof" data-v="" aria-pressed="${!q.prof || !profs.includes(q.prof)}">Any profile</button>
    ${profs.map(k => `<button type="button" class="chip" data-q="prof" data-v="${esc(k)}" aria-pressed="${q.prof === k}">${esc(profLabel(k))}</button>`).join('')}
    <button type="button" class="chip" data-q="shots" aria-pressed="${!!q.shots}">With screenshots</button></div>` : '';

  app.innerHTML = `
  ${sampleBanner()}
  <header class="page-head">
    <div><h1>Trades</h1><p class="sub">${list.length} entr${list.length === 1 ? 'y' : 'ies'}${q.day ? ` on ${fmtDate(q.day)} <button type="button" class="chip-x" id="clear-day">clear day</button>` : ''}</p></div>
    <div class="head-r"><div class="seg" role="group" aria-label="Layout">${[['list', 'List'], ['gallery', 'Gallery']].map(([v, l]) => `<button type="button" data-tview="${v}" aria-pressed="${mode === v}">${l}</button>`).join('')}</div><a class="btn" href="#import">Import from MT5</a></div>
  </header>
  <div class="fbar" role="group" aria-label="Filter entries">
    <input class="search" type="search" id="tq" placeholder="Search entries…" title="Searches notes, tags, instrument and review answers" value="${esc(q.text)}" aria-label="Search entries">
    <div class="filters">${filterBar()}</div>
    <div class="fb-out">${seg('out', [['all', 'All'], ['win', 'Wins'], ['loss', 'Losses'], ['be', 'Breakeven'], ['notrade', 'No-trade']], q.out)}</div>
    <div class="fb-end"><span class="fb-count mono${active ? ' on' : ''}" title="${plural(active, 'active filter')}"><span aria-hidden="true">${active}</span><span class="sr-only">${plural(active, 'active filter')}</span></span><button type="button" class="btn small ghost" id="f-reset" ${active ? '' : 'disabled'}>Reset filters</button></div>
  </div>
  ${quick}
  ${list.length ? (mode === 'gallery' ? tradeGallery(list) : tradeTable(list)) : `<div class="card"><p class="empty" style="margin:0 0 12px">No entries match these filters.</p><a class="btn" href="#new">Log an entry</a></div>`}`;

  bindFilters(viewTrades);
  bindSampleBanner(viewTrades);
  const save = patch => { prefs.set('tq', Object.assign(q, patch)); };
  const s = $('#tq');
  s.addEventListener('input', debounce(() => { save({ text: s.value }); viewTrades(); const n = $('#tq'); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }, 250));
  $$('.fb-out [data-seg="out"] button').forEach(b => b.addEventListener('click', () => { save({ out: b.dataset.v }); viewTrades(); }));
  $('#f-reset').addEventListener('click', () => {   // every filter back to its default, same values the pages start from
    Object.assign(F, { valid: 'all', acct: 'all', period: 'all', ver: 'all', instr: 'all' }); prefs.set('filters', F);
    save({ text: '', out: 'all', day: '', prof: '', shots: false });
    viewTrades();
    $('#tq').focus();
  });
  const cd = $('#clear-day');
  if (cd) cd.addEventListener('click', () => { save({ day: '' }); viewTrades(); });
  $$('[data-tview]').forEach(b => b.addEventListener('click', () => { if (b.dataset.tview !== mode) { prefs.set('tview', b.dataset.tview); viewTrades(); } }));
  $$('.g-chips [data-q]').forEach(b => b.addEventListener('click', () => { save(b.dataset.q === 'prof' ? { prof: b.dataset.v } : { shots: !q.shots }); viewTrades(); }));
  if (mode === 'gallery') bindGallery();
  $$('.tt tbody tr').forEach(tr => {
    tr.addEventListener('click', () => { location.hash = '#trade/' + tr.dataset.id; });
    tr.addEventListener('keydown', e => { if (e.key === 'Enter') location.hash = '#trade/' + tr.dataset.id; });
  });
}

function readCell(t) {
  const b = { bull: 'Bull', bear: 'Bear', none: 'Neutral' }[t.bias];
  if (!b && !t.profile) return '<span class="muted">—</span>';
  const mark = t.biasOk === 'right' ? ' <span class="pos" title="Bias right">✓</span>' : t.biasOk === 'wrong' ? ' <span class="neg" title="Bias wrong">✗</span>' : '';
  return `<span class="muted">${esc([b, t.profile ? profLabel(t.profile).replace(' reversal', '') : ''].filter(Boolean).join(' · '))}</span>${mark}`;
}

const OUT_WORD = { win: 'Win', loss: 'Loss', be: 'Breakeven', open: 'Open', notrade: 'No trade' };
const dot = o => `<span class="dot ${o}" title="${OUT_WORD[o]}" aria-hidden="true"></span>`;
function tradeTable(list) {
  return `<div class="table-wrap ledger-wrap"><table class="tt ledger">
  <thead><tr><th>Date</th><th>Account</th><th>Instrument</th><th>Side</th><th>Read</th><th>Rules</th><th class="r">Shots</th><th class="r">P&amp;L</th><th class="r">Result</th></tr></thead>
  <tbody>${list.map(t => {
    const shots = (t.images || []).length || '';
    if (t.kind === 'notrade') {
      return `<tr class="nt" data-id="${t.id}" tabindex="0"><td class="mono">${dot('notrade')}${fmtDate(t.date)} <span class="muted">${weekday(t.date)}</span></td><td>${tag(ACCTS[t.acct] || '—')}</td>
      <td colspan="2">No-trade day${(t.reasons || []).length ? ' · ' + esc(t.reasons.join(', ')) : ''}</td><td>${readCell(t)}</td>
      <td>${t.missed ? tag('missed trade', 'bad') : tag('good pass', 'good')}</td><td class="r mono">${shots}</td><td></td><td class="r mono res">pass</td></tr>`;
    }
    const r = tradeR(t), p = tradePnl(t);
    return `<tr data-id="${t.id}" tabindex="0"><td class="mono">${dot(outcome(r))}${fmtDate(t.date)} <span class="muted">${weekday(t.date)}${t.time ? ' ' + esc(t.time) : ''}</span></td>
    <td>${tag(ACCTS[t.acct] || '—')}</td><td>${esc(t.instrument || '—')}</td>
    <td><span class="side ${t.dir === 'short' ? 'short' : 'long'}">${t.dir === 'short' ? 'Short' : 'Long'}</span></td>
    <td>${readCell(t)}</td>
    <td>${t.skip ? tag('by mistake', 'bad') : t.followed === true ? tag('valid', 'good') : t.followed === false ? tag('invalid', 'bad') : '<span class="muted">—</span>'}</td>
    <td class="r mono muted">${shots}</td>
    <td class="r mono ${cls(p)}">${fmtUsd(p)}</td>
    <td class="r mono res ${cls(r)}">${r == null ? '<span class="muted">open</span>' : fmtR(r)}</td></tr>`;
  }).join('')}</tbody></table></div>`;
}

// ── gallery: one card per entry, best screenshot loaded only when the card nears the viewport
// GAL caches per session for the life of the Trades view, so filters and search re-use the same blob URLs;
// route() clears this cache and revokes every URL (releaseUrls) when the view is left.
const GAL = { cache: new Map(), io: null };
const galReset = () => { if (GAL.io) GAL.io.disconnect(); GAL.io = null; GAL.cache.clear(); };
function galShots(sid) {   // -> Promise<[{ url, label }]> in category order, blob URLs created once per session
  if (!GAL.cache.has(sid)) {
    const s = findSession(sid);
    GAL.cache.set(sid, Promise.all(((s && s.images) || []).map(i => DB.get('images', i)))
      .then(imgs => sortImgs(imgs.filter(Boolean)).map(i => ({ url: trackUrl(i.blob), label: imgLabel(i.label) })))
      .catch(() => []));
  }
  return GAL.cache.get(sid);
}
const bestShot = shots => { const e = shots.map(x => x.label).lastIndexOf('Entry'); return e >= 0 ? e : shots.length - 1; };
function tradeGallery(list) {
  return `<ul class="gal" aria-label="Entries">${list.map(t => {
    const nt = t.kind === 'notrade', r = nt ? null : tradeR(t), o = nt ? 'notrade' : outcome(r), n = (t.images || []).length;
    const tags = [tag(ACCTS[t.acct] || '—'), t.profile ? tag(profLabel(t.profile)) : '',
      nt ? (t.missed ? tag('missed trade', 'bad') : tag('good pass', 'good')) : t.followed === true ? tag('valid', 'good') : t.followed === false ? tag('invalid', 'bad') : ''].join('');
    const what = nt ? 'No-trade day' : `${esc(t.instrument || '—')} · <span class="side ${t.dir === 'short' ? 'short' : 'long'}">${t.dir === 'short' ? 'Short' : 'Long'}</span>`;
    const res = nt ? 'pass' : r == null ? 'open' : fmtR(r);
    return `<li class="g-item">
      <a class="g-card" href="#trade/${t.id}" aria-label="${esc(`${fmtDate(t.date)} · ${nt ? 'No-trade day' : (t.instrument || '') + ' ' + (t.dir === 'short' ? 'short' : 'long')} · ${res}`)}">
        <span class="g-media${n ? ' loading' : ''}"${n ? ` data-sid="${t.id}"` : ''}>${n ? '' : '<span class="g-ph">No screenshot</span>'}</span>
        <span class="g-meta">
          <span class="g-date mono">${dot(o)}${fmtDate(t.date)} <span class="muted">${weekday(t.date)}${t.time ? ' ' + esc(t.time) : ''}</span></span>
          <span class="g-line"><span class="g-what">${what}</span><span class="g-r mono ${nt || r == null ? 'muted' : cls(r)}">${res}</span></span>
          <span class="g-tags">${tags}</span>
        </span>
      </a>
      ${n ? `<button type="button" class="g-zoom" data-zoom-sid="${t.id}" aria-label="View screenshots full screen" title="View screenshots" hidden><svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5 9 7M2.5 13.5 7 9" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg></button>` : ''}
    </li>`;
  }).join('')}</ul>`;
}
function bindGallery() {
  if (GAL.io) GAL.io.disconnect();
  const load = async el => {
    const shots = await galShots(el.dataset.sid);
    if (!el.isConnected) return;   // the grid re-rendered meanwhile; the cached URL is reused there
    el.classList.remove('loading');
    if (!shots.length) { el.innerHTML = '<span class="g-ph">No screenshot</span>'; return; }
    const b = shots[bestShot(shots)];
    el.innerHTML = `<img src="${b.url}" alt="${esc(b.label)}" loading="lazy" decoding="async">`;
    const z = el.closest('.g-item').querySelector('.g-zoom');
    if (z) z.hidden = false;
  };
  const media = $$('.gal .g-media[data-sid]');
  if ('IntersectionObserver' in window) {
    GAL.io = new IntersectionObserver((es, obs) => es.forEach(e => { if (e.isIntersecting) { obs.unobserve(e.target); load(e.target); } }), { rootMargin: '400px 0px' });
    media.forEach(el => GAL.io.observe(el));
  } else media.forEach(load);
  $$('.gal .g-zoom').forEach(b => b.addEventListener('click', async () => {
    const shots = await galShots(b.dataset.zoomSid);
    if (shots.length) openLightbox(shots, bestShot(shots), b);
  }));
}

// ───────────────────────── detail ─────────────────────────
let objectUrls = [];
const trackUrl = blob => { const u = URL.createObjectURL(blob); objectUrls.push(u); return u; };
const releaseUrls = () => { objectUrls.forEach(u => URL.revokeObjectURL(u)); objectUrls = []; };

async function viewDetail(id) {
  const s = findSession(id);
  if (!s) { app.innerHTML = '<p class="empty">This session doesn’t exist anymore. <a class="link" href="#trades">Back to trades</a></p>'; return; }
  const imgs = (await Promise.all((s.images || []).map(i => DB.get('images', i)))).filter(Boolean);
  const shots = sortImgs(imgs).map(i => ({ url: trackUrl(i.blob), label: imgLabel(i.label) }));
  const views = (s.trades || []).map(t => asTrade(s, t));
  const rs = views.map(tradeR), done = rs.filter(r => r != null);
  const net = done.reduce((a, b) => a + b, 0), pnl = views.map(tradePnl).filter(p => p != null).reduce((a, b) => a + b, 0);

  app.innerHTML = `
  <header class="page-head">
    <div><a class="back" href="#trades">← Trades</a><h1>${fmtDate(s.date)} · ${weekday(s.date)}</h1>
      <p class="sub">${esc(ACCTS[s.acct] || '')} · ${views.length ? plural(views.length, 'trade') : 'No trade'}${done.length ? ` · <span class="mono ${cls(net)}">${fmtR(net)}</span> · <span class="mono ${cls(pnl)}">${fmtUsd(pnl)}</span>` : ''}${s.sample ? ' · sample' : ''}</p></div>
    <div class="actions"><a class="btn" href="#edit/${s.id}">Edit</a><button type="button" class="btn ghost danger" id="del">Delete</button></div>
  </header>
  <div id="confirm"></div>
  <section class="detail">
    <article class="card span2">${preBlock(s)}</article>
    <article class="card">${postBlock(s)}</article>
    <article class="card span3">${logBlock(s)}</article>
    ${views.length ? views.map(tradeBlock).join('') : ntBlock(s)}
    ${has(s.notes) ? `<article class="card span3"><h2 style="margin-bottom:12px">Notes</h2><p class="notes">${esc(s.notes)}</p></article>` : ''}
    <article class="card span3">
      <div class="card-h"><h2>Evidence</h2><span class="muted small">${plural(shots.length, 'screenshot')}</span></div>
      ${shots.length ? `<div class="gallery">${shots.map((x, i) => `<button type="button" data-shot="${i}" aria-label="View ${esc(x.label)} full screen"><span class="g-img"><img src="${x.url}" alt="${esc(x.label)}" loading="lazy"></span><span class="g-cap">${esc(x.label)}</span></button>`).join('')}</div>` : '<p class="empty">No screenshots attached.</p>'}
    </article>
  </section>`;

  $$('[data-shot]').forEach(b => b.addEventListener('click', () => openLightbox(shots, Number(b.dataset.shot), b)));
  $$('[data-card]').forEach(b => b.addEventListener('click', () => openTradeCard(views[Number(b.dataset.card)], imgs, b)));
  $('#del').addEventListener('click', () => {
    $('#confirm').innerHTML = `<div class="confirm"><span>Delete this session${views.length ? `, its ${plural(views.length, 'trade')}` : ''}${shots.length ? ` and its ${plural(shots.length, 'screenshot')}` : ''}? This can’t be undone.</span><div><button type="button" class="btn ghost" id="c-no">Cancel</button><button type="button" class="btn danger solid" id="c-yes">Delete</button></div></div>`;
    $('#c-no').addEventListener('click', () => { $('#confirm').innerHTML = ''; });
    $('#c-yes').addEventListener('click', async () => {
      for (const i of imgs) await DB.del('images', i.id);
      await DB.del('trades', s.id);
      S.sessions = S.sessions.filter(x => x.id !== s.id);
      rebuild();
      toast('Session deleted');
      location.hash = '#trades';
    });
  });
}

const answers = review => Object.entries(review || {}).filter(([, a]) => has(a));
function reviewHTML(title, key, review, extra = '') {
  const qa = answers(review);
  if (!qa.length && !extra) return '';
  return `<div class="rule-gap"></div><p class="sub-h">${esc(title)}${key ? ` · ${esc(Q_LABEL[key])}` : ''}</p>${extra}
    ${qa.length ? `<div class="qa">${qa.map(([q, a]) => `<div><h3>${esc(q)}</h3><p>${esc(a)}</p></div>`).join('')}</div>` : ''}`;
}
function tradeBlock(t, i) {
  const r = tradeR(t), p = tradePnl(t);
  const e = num(t.entry), s = num(t.stop), tg = num(t.target) ?? (roomR(t) != null ? price(t.draw) : null);
  const pts = e != null && s != null ? Math.abs(e - s) : null;
  const planned = pts && tg != null ? (t.dir === 'short' ? e - tg : tg - e) / pts : null;
  const oldChecks = Object.values(t.checks || {}).some(Boolean);
  const again = t.takeAgain ? tag(t.takeAgain === 'yes' ? 'Would take it again' : 'Would not take it again', t.takeAgain === 'yes' ? 'good' : 'bad') : '';
  return `<article class="card span3 trade-d" id="t-${t.id}">
    <div class="card-h"><h2>Trade ${i + 1} · ${esc(t.instrument || '')} · <span class="${t.dir === 'short' ? 'neg' : 'pos'}">${t.dir === 'short' ? 'Short' : 'Long'}</span><span class="muted">${t.time ? ' · ' + esc(t.time) + ' ET' : ''}${t.entryTf ? ' · ' + esc(t.entryTf) : ''}</span></h2>
      <span class="trade-h-r"><span class="trade-r mono ${cls(r)}">${r == null ? '<span class="muted">open</span>' : fmtR(r)} <span class="small">${fmtUsd(p)}</span></span><button type="button" class="btn small" data-card="${i}">Trade card</button></span></div>
    <div class="trade-grid">
      <div>
        <dl class="kv">
          <div><dt>Entry</dt><dd>${esc(t.entry || '—')}</dd></div>
          <div><dt>Stop</dt><dd>${esc(t.stop || '—')}</dd></div>
          <div><dt>Exit${exitRows(t).length ? ' (average)' : !has(t.exit) && pnlExit(t) != null ? ' (from P&amp;L)' : ''}</dt><dd>${esc(shownExit(t) || '—')}</dd></div>
          <div><dt>Stop distance</dt><dd>${pts != null ? pts.toFixed(2) + ' pts' : '—'}</dd></div>
          <div><dt>Size</dt><dd>${sizeOf(t) != null ? esc(sizeOf(t)) + ' lots' : '—'}</dd></div>
          <div><dt>Risk</dt><dd>${num(t.riskUsd) != null ? '$' + num(t.riskUsd).toFixed(2) : '—'}</dd></div>
        </dl>
        ${planned != null ? `<p class="small muted" style="margin:10px 0 0">${num(t.target) != null ? 'Planned' : 'Room to the draw'}: ${planned.toFixed(2)}R</p>` : ''}
      </div>
      <div>${mgmtBlock(t)}</div>
      <div>
        <h2 style="margin-bottom:12px">Mistakes</h2>
        ${(t.mistakes || []).length ? `<div class="chips">${t.mistakes.map(m => tag(m, 'bad')).join('')}</div>` : '<p class="small muted" style="margin:0">No mistakes tagged.</p>'}
        ${oldChecks ? `<ul class="checklist" style="margin-top:14px">${CHECKS.map(([k, l]) => `<li><span class="mk ${t.checks[k] ? 'ok' : 'muted'}">${t.checks[k] ? '✓' : '·'}</span>${esc(l)}</li>`).join('')}</ul>` : ''}
      </div>
    </div>
    ${reviewHTML('Review', reviewKey(t), t.review, again)}
  </article>`;
}
function ntBlock(s) {
  return `<article class="card span3">
    <div class="card-h"><h2>No trade</h2>${s.missed ? tag('missed a valid trade', 'bad') : tag('good pass', 'good')}</div>
    <div class="chips">${(s.reasons || []).map(x => tag(x)).join('') || '<span class="muted small">No missing conditions tagged</span>'}</div>
    ${reviewHTML('Review', s.missed ? 'ntMissed' : 'ntGood', s.review)}
  </article>`;
}

function numbered(rows) {
  return `<ol class="read">${rows.map(([q, a], i) => `<li><span class="q-num mono">${pad2(i + 1)}</span><div><h3>${esc(q)}</h3><div class="a">${a || '<span class="muted">Not answered</span>'}</div></div></li>`).join('')}</ol>`;
}
function preBlock(t) {
  const n = countDone(PRE_DONE, t);
  const side = t.prevType !== 'inside' && t.prevSide ? (t.prevType === 'manip' ? ' of ' : ' ') + PREV_SIDE[t.prevSide].toLowerCase() : '';
  const prev = [PREV_DIR[t.prevDir], t.prevType && PREV_TYPE[t.prevType] + side, t.prevClose && 'closed in the ' + PREV_CLOSE[t.prevClose].toLowerCase()].filter(Boolean).join(' · ');
  const smt = (t.smt || []).length ? (t.smt.includes('None') ? 'No SMT' : t.smt.join(', ') + ' failed') : '';
  const plan = [['Entry trigger', t.planEntry], ['Stop', t.planStop], ['Partial', t.planPartial], ['Target', t.planTarget]].filter(([, v]) => has(v));
  return `<div class="card-h"><h2>Before 9:30</h2><span class="count mono ${n === PRE_DONE.length ? 'pos' : 'muted'}">${n}/${PRE_DONE.length}</span></div>` + numbered([
    ["Yesterday's daily", esc(prev)],
    ['Daily bias', t.bias ? `<span class="${t.bias === 'bull' ? 'pos' : t.bias === 'bear' ? 'neg' : ''}">${esc(BIAS[t.bias])}</span>` : ''],
    ['Expected profile', esc(profLabel(t.profile))],
    ['SMT at the key level', esc(smt)],
    ['Took the level', (t.took || []).length ? esc(t.took.join(', ')) : ''],
    ...(has(t.inval) ? [['Invalidation (old)', `<span class="mono">${esc(t.inval)}</span>`]] : []),
    has(t.draw) || t.noDraw || !plan.length ? ['Draw', has(t.draw) ? `<span class="mono">${esc(t.draw)}</span>` : t.noDraw ? '<span class="muted">No draw today</span>' : '']
      : ['Plan', `<dl class="kv tight">${plan.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>`],   // entries written before the draw replaced the plan
  ]);
}
function postBlock(t) {
  const [n, of] = postDone(t), nf = NO_FRAME(t), na = '<span class="muted">Not graded · no valid framework</span>';
  const hit = t.profile && t.actual ? (t.profile === t.actual ? tag('called it', 'good') : tag('missed', 'bad')) : '';
  return `<div class="card-h"><h2>After the session</h2><span class="count mono ${n === of ? 'pos' : 'muted'}">${n}/${of}</span></div>` + numbered([
    ['Profile that happened', t.actual ? `${esc(profLabel(t.actual))} ${hit}` : ''],
    ['Bias', nf ? na : t.biasOk ? `${tag(t.biasOk === 'right' ? 'Right' : 'Wrong', t.biasOk === 'right' ? 'good' : 'bad')}${t.biasOk === 'wrong' && (has(t.failSign) || t.failTime) ? `<p class="fail">${t.failTime ? `<span class="mono">${esc(t.failTime)} ET</span> · ` : ''}${esc(t.failSign || '')}</p>` : ''}` : ''],
    ['Draw', nf ? na : t.drawHit ? tag(t.drawHit === 'yes' ? 'Reached' : 'Not reached', t.drawHit === 'yes' ? 'good' : 'bad') : ''],
    ['Bias invalidated', t.invalidated ? `${tag(INVAL[t.invalidated], t.invalidated === 'no' ? 'good' : 'bad')}${has(t.invalWhy) ? `<p class="fail">${esc(t.invalWhy)}</p>` : ''}` : ''],
    ['Followed my rules', sessFollowed(t) === true ? tag('Yes', 'good') : sessFollowed(t) === false ? tag('No', 'bad') : ''],
    ['Lesson', has(t.lesson) ? `<q class="lesson">${esc(t.lesson)}</q>` : ''],
  ]);
}

function logBlock(t) {
  const rows = t.log || [], head = n => `<div class="card-h"><h2>How the day unfolded</h2>${n ? `<span class="muted small">${n}</span>` : ''}</div>`;
  if (has(t.unfolded)) return head('') + `<p class="unfolded">${esc(t.unfolded)}</p>`;
  const dir = x => LOG_HAS_DIR(x.kind) && BIAS[x.dir] ? `<span class="${x.dir === 'bull' ? 'pos' : x.dir === 'bear' ? 'neg' : 'muted'}">${esc(BIAS[x.dir])}</span>` : '';
  return head(rows.length ? plural(rows.length, 'step') : '') + (rows.length   // days logged step by step before this became one paragraph
    ? `<ol class="tl">${rows.map((x, i) => `<li><span class="tl-t mono">${x.t ? esc(x.t) : pad2(i + 1)}</span><div><div class="tl-k">${tag(LOG_KIND[x.kind] || LOG_KIND.note, x.kind === 'inval' ? 'bad' : '')}${dir(x)}</div>${has(x.text) ? `<p>${esc(x.text)}</p>` : ''}</div></li>`).join('')}</ol>`
    : `<p class="empty">Nothing written. <a class="link" href="#edit/${t.id}">Add it</a></p>`);
}
function mgmtBlock(t) {
  const rows = exitRows(t), pct = exitsPct(t), size = num(t.size), rel = readRel(t), r = tradeR(t);
  return `<h2 style="margin-bottom:12px">Management</h2>
    <dl class="kv">
      <div><dt>Stop loss</dt><dd class="sans">${t.stopMgmt ? tag(STOP_MGMT[t.stopMgmt], t.stopMgmt === 'widened' ? 'bad' : '') : '—'}</dd></div>
      <div><dt>Traded</dt><dd class="sans">${rel ? tag(rel) : '—'}</dd></div>
    </dl>
    ${rows.length ? `<table class="ex"><tbody>${rows.map(x => { const xr = exitR(t, num(x.price)); return `<tr><td class="mono">${num(x.pct)}%${size ? ` <span class="muted">· ${(size * num(x.pct) / 100).toFixed(2)} lots</span>` : ''}</td><td class="mono">${esc(x.price)}</td><td class="mono ${cls(xr)}">${fmtR(xr)}</td><td class="muted">${esc(x.why || '')}</td></tr>`; }).join('')}</tbody></table>
      <p class="small muted" style="margin:10px 0 0">${Math.abs(pct - 100) <= 0.5 ? `Fully closed · blended ${fmtR(r)}` : pct < 100 ? `${pct}% closed · ${(100 - pct).toFixed(0)}% still open` : `Exits add up to ${pct}%: check the sizes`}</p>`
      : '<p class="empty" style="margin-top:12px">No partials logged: one exit for the whole position.</p>'}`;
}

function reviewKey(d) {
  if (d.kind === 'notrade') return d.missed ? 'ntMissed' : 'ntGood';
  const o = outcome(tradeR(d));
  if (o === 'open' || !d.takeAgain) return null;
  const good = d.takeAgain === 'yes';
  return o === 'loss' ? (good ? 'goodLoss' : 'badLoss') : (good ? 'goodWin' : 'badWin');
}

// lightbox
const LB = { shots: [], i: 0, opener: null };
function openLightbox(shots, i, opener) {
  if (!shots.length) return;
  LB.shots = shots; LB.i = Math.max(0, i);
  const lb = $('#lightbox');
  if (lb.hidden) LB.opener = opener || document.activeElement;   // Safari doesn't focus buttons on click, so the trigger is passed in
  lb.hidden = false;
  document.body.classList.add('lb-open');
  showShot(false);
  $('.lb-close', lb).focus();
}
function showShot(fade = true) {
  const lb = $('#lightbox'), s = LB.shots[LB.i], img = $('img', lb);
  img.src = s.url; img.alt = s.label;
  $('figcaption', lb).textContent = `${s.label} · ${LB.i + 1}/${LB.shots.length}`;
  $('.lb-prev', lb).hidden = $('.lb-next', lb).hidden = LB.shots.length < 2;
  if (fade && !reducedMotion() && img.animate) img.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 420, easing: 'cubic-bezier(.22,.61,.36,1)' });
}
const closeLightbox = () => {
  const lb = $('#lightbox');
  if (lb.hidden) return;
  lb.hidden = true;
  document.body.classList.remove('lb-open');
  const o = LB.opener; LB.opener = null;
  if (o && o.isConnected && o.focus) o.focus({ preventScroll: true });   // back to the thumbnail that opened it
};
const stepShot = d => { if (LB.shots.length < 2) return; LB.i = (LB.i + d + LB.shots.length) % LB.shots.length; showShot(); };
$('.lb-close').addEventListener('click', closeLightbox);
$('.lb-prev').addEventListener('click', () => stepShot(-1));
$('.lb-next').addEventListener('click', () => stepShot(1));
$('#lightbox').addEventListener('click', e => { if (!e.target.closest('img, button')) closeLightbox(); });   // anywhere outside the image

// ───────────────────────── form ─────────────────────────
async function viewForm(id) {
  const existing = id ? findSession(id) : null;
  if (id && !existing) { app.innerHTML = '<p class="empty">Session not found.</p>'; return; }
  if (!id) {   // one session per day: today's is reopened instead of starting a second one
    const same = S.sessions.find(x => x.date === today() && x.acct === prefs.get('lastAcct', 'backtest') && !x.sample);
    if (same) { toast('Today’s session is already open: add your trade to it'); location.replace('#edit/' + same.id); return; }
  }
  const st = S.settings;
  const d = existing ? structuredClone(existing) : {
    v: 2, id: uid(), date: today(), acct: prefs.get('lastAcct', 'backtest'),
    prevType: '', prevSide: '', bias: '', profile: '', smt: [], inval: '', draw: '', log: [], trades: [],
    actual: '', biasOk: '', drawHit: '', followed: null, lesson: '', reasons: [], missed: false, review: {}, images: [], created: Date.now(),
  };
  if (!has(d.unfolded) && (d.log || []).some(x => has(x.text))) {   // an older day logged step by step: start the paragraph from its steps
    d.unfolded = d.log.filter(x => has(x.text)).map(x => [x.t, LOG_KIND[x.kind], LOG_HAS_DIR(x.kind) && BIAS[x.dir] ? BIAS[x.dir] : ''].filter(Boolean).join(' ') + ': ' + x.text).join('\n');
  }
  d.smt = d.smt || []; d.took = d.took || []; d.log = d.log || []; d.trades = d.trades || []; d.reasons = d.reasons || []; d.review = d.review || {}; d.images = d.images || [];
  d.trades.forEach(t => { t.exits = t.exits || []; t.mistakes = t.mistakes || []; t.broke = t.broke || []; t.review = t.review || {}; });
  const imgs = (await Promise.all(d.images.map(i => DB.get('images', i)))).filter(Boolean);
  const form = { d, imgs: sortImgs(imgs).map(i => ({ ...i, url: trackUrl(i.blob) })), removed: [] };

  app.innerHTML = `
  <header class="page-head">
    <div><a class="back" href="${existing ? '#trade/' + d.id : '#dashboard'}">← ${existing ? 'Session' : 'Dashboard'}</a><h1>${existing ? 'Edit session' : 'New session'}</h1></div>
  </header>
  <form id="f" class="form" autocomplete="off" novalidate>
    <div class="form-main">
      <section class="card fs">
        <h2>Session</h2>
        <div class="fgrid">
          <div class="fld wide"><span>Account</span>${seg('acct', Object.entries(ACCTS), d.acct)}</div>
          <label class="fld"><span>Date</span><input type="date" data-f="date" value="${esc(d.date)}" required></label>
        </div>
      </section>

      <section class="card fs">
        <div class="sec-h"><div><h2>Before 9:30</h2><p class="sec-sub">Write it before the open. Don’t rewrite it after the fact. <a class="link" href="#playbook">Playbook</a></p></div><span class="count mono" id="pre-n"></span></div>
        <ol class="qs">
          ${qrow(1, 'How did yesterday’s daily candle engage its level?', `<div class="q-subs">
            <div class="q-sub"><span>Type</span>${seg('prevType', Object.entries(PREV_TYPE), d.prevType)}</div>
            <div class="q-sub" id="q-side" ${d.prevType === 'inside' ? 'hidden' : ''}><span>Level engaged</span>${seg('prevSide', Object.entries(PREV_SIDE), d.prevSide)}</div></div>`)}
          ${qrow(2, 'Daily bias', seg('bias', Object.entries(BIAS), d.bias, 'pn'))}
          ${qrow(3, 'Profile expected', seg('profile', Object.entries(PROFILES), d.profile))}
          ${qrow(4, 'The relevant level: who took it, who failed to?', `<div class="q-subs">
            <div class="q-sub"><span>Took the level</span>${chips('took', SMT_OPTS, d.took)}</div>
            <div class="q-sub"><span>Failed to take it (SMT)</span>${chips('smt', SMT_OPTS, d.smt)}</div></div>`)}
          ${qrow(5, 'Draw: the level you expect price to reach, if there is one', `<div class="q-subs"><input class="q-in mono" type="text" inputmode="decimal" data-f="draw" value="${esc(d.draw || '')}" placeholder="One price, e.g. 30,091.1" ${d.noDraw ? 'disabled' : ''}>${seg('noDraw', [['no', 'There is a draw'], ['yes', 'No draw today']], d.noDraw ? 'yes' : 'no')}</div>`)}
        </ol>
      </section>

      <section class="card fs">
        <div class="sec-h"><div><h2>How the day unfolded</h2><p class="sec-sub">Write it as one paragraph: what you saw, what changed your mind and when, what you did, and the read you ended the day with.</p></div></div>
        <textarea id="unfolded" rows="7" data-f="unfolded" placeholder="e.g. Asia held the low, London swept it and the read stayed bullish. At 9:30 NQ failed to break the high, I flipped bearish and took the short at 9:47 after the 5m close through the up-close candles…">${esc(d.unfolded || '')}</textarea>
      </section>

      <section class="card fs">
        <div class="sec-h"><div><h2>Trades</h2><p class="sec-sub">One block per trade, all under the same read. No trade today? Leave this empty.</p></div><span class="count mono" id="t-n"></span></div>
        <div class="trades" id="trades"></div>
        <div class="t-actions">
          <button type="button" class="btn" id="trade-add">+ Add a trade</button>
          <button type="button" class="btn primary" id="mt5-pull" title="Reads this trading day from MetaTrader 5 through the local bridge: 18:00 ET the evening before to 16:00 ET">Pull from MT5</button>
          <label class="mt5-drop" id="mt5-drop" tabindex="0"><b>Fill from MT5</b><span>drop a screenshot of the trade rows or the HTML report · only this day’s positions are taken</span>
            <input type="file" id="mt5-file" accept=".html,.htm,text/html,image/*" hidden></label>
        </div>
        <p class="small muted" id="mt5-msg" style="margin:8px 0 0" role="status"></p>
      </section>

      <section class="card fs" id="nt-sec">
        <div class="sec-h"><div><h2>No trade today</h2><p class="sec-sub">Shown while the session has no trade.</p></div></div>
        <div class="stack">
          <div><p class="sub-h">Conditions that were missing</p>${chips('reasons', NOTRADE_REASONS, d.reasons)}</div>
          <div class="fld"><span>Were there any valid trades you missed during the trading day?</span>${seg('missed', [['no', 'No'], ['yes', 'Yes']], d.missed ? 'yes' : 'no')}</div>
          <div id="nt-review"></div>
        </div>
      </section>

      <section class="card fs">
        <div class="sec-h"><div><h2>After the session</h2><p class="sec-sub">Fill this in during your review, with a cool head.</p></div><span class="count mono" id="post-n"></span></div>
        <ol class="qs">
          ${qrow(1, 'The profile that actually happened', seg('actual', Object.entries(PROFILES), d.actual))}
          <li class="q-row q-na" id="q-na"><span class="q-num mono">—</span><div class="q-body"><p class="q-title">No valid framework today</p><p class="small muted" style="margin:0">The daily read was neutral, so there is no bias or draw to grade: questions 02, 03 and 04 are skipped and left out of your stats.</p></div></li>
          ${qrow(2, 'Was the bias right?', seg('biasOk', [['right', 'Right'], ['wrong', 'Wrong']], d.biasOk, 'pn'))}
          ${qrow(3, 'Was the draw reached?', seg('drawHit', [['yes', 'Reached'], ['no', 'Not reached']], d.drawHit || '', 'pn'))}
          ${qrow(4, 'Was the bias invalidated?', `<div class="q-subs">${seg('invalidated', Object.entries(INVAL), d.invalidated || '')}<input class="q-in" type="text" data-f="invalWhy" value="${esc(d.invalWhy || '')}" placeholder="Why do you think so? The sign you saw, and when"></div>`)}
          ${qrow(5, 'Did I follow my rules? (one answer per trade sits in each trade block)', seg('followed', [['yes', 'Yes'], ['no', 'No']], d.followed === true ? 'yes' : d.followed === false ? 'no' : '', 'pn'))}
          ${qrow(6, 'One sentence of lesson. Only one.', `<input class="q-in" type="text" maxlength="180" data-f="lesson" value="${esc(d.lesson)}" placeholder="The one thing to remember from today">`)}
        </ol>
      </section>

      <section class="card fs">
        <h2>Evidence</h2>
        <div class="drop" id="drop" tabindex="0">Drop screenshots here, paste with <span class="kbd">⌘V</span>, or <label class="link">browse<input type="file" id="file" accept="image/*" multiple hidden></label></div>
        <div class="thumbs" id="thumbs"></div>
      </section>
    </div>

    <aside class="form-side">
      <div class="card preview" id="preview"></div>
      <button class="btn primary big" type="submit">Save session</button>
      <p class="small muted" style="margin:0;text-align:center"><span class="kbd">⌘</span> <span class="kbd">S</span> saves</p>
    </aside>
  </form>`;

  const f = $('#f');
  const refresh = () => {
    $('#preview').innerHTML = previewHTML(d);
    const pn = countDone(PRE_DONE, d), [qn, qof] = postDone(d);
    $('#pre-n').textContent = pn + '/' + PRE_DONE.length; $('#pre-n').classList.toggle('pos', pn === PRE_DONE.length);
    $('#post-n').textContent = qn + '/' + qof; $('#post-n').classList.toggle('pos', qn === qof);
    const nf = NO_FRAME(d);
    $('#q-na').hidden = !nf;
    ['biasOk', 'drawHit', 'invalidated'].forEach(k => { $(`[data-seg="${k}"]`, f).closest('.q-row').hidden = nf; });
    $('[data-seg="followed"]', f).closest('.q-row').hidden = d.trades.length > 0;   // with trades, validity is answered per trade
  };

  // ── trades: one block each, every control scoped to its block
  const tseg = (...a) => seg(...a).replace('data-seg=', 'data-tseg=');
  const tchips = (...a) => chips(...a).replace('data-chips=', 'data-tchips=');
  const tnum = (k, label, v, hint = '') => `<label class="fld"><span>${esc(label)}</span><input type="number" step="any" inputmode="decimal" data-t="${k}" value="${esc(v ?? '')}"><span class="hint" data-hint="${k}">${esc(hint)}</span></label>`;
  const newTrade = () => ({
    id: uid(), time: '', instrument: prefs.get('lastInstr', (st.instruments[0] || {}).name || ''), dir: 'long', entryTf: '',
    entry: '', stop: '', target: '', exit: '', size: '', riskUsd: prefs.get('lastRisk', 50), pnl: '',
    exits: [], stopMgmt: '', mistakes: [], broke: [], takeAgain: '', review: {},
  });
  const card = i => $(`#trades .trade[data-ti="${i}"]`);
  const tradeCard = (t, i) => {
    const insts = [...new Set([...st.instruments.map(x => x.name), t.instrument].filter(Boolean))];
    return `<div class="trade${t.skip ? ' skipped' : ''}" data-ti="${i}">
      <div class="trade-h"><h3>Trade ${i + 1}</h3><span class="trade-sum mono" data-sum></span><button type="button" class="btn small" data-skip aria-pressed="${t.skip ? 'true' : 'false'}" title="Opened by mistake and closed right after: counts on the equity curve and the net result, left out of every other statistic">${t.skip ? 'Opened by mistake · not in statistics' : 'Opened by mistake'}</button><button type="button" class="icon-btn" data-rm-trade aria-label="Remove trade ${i + 1}">×</button></div>
      <div class="fgrid">
        <label class="fld"><span>Instrument</span><select data-t="instrument">${insts.map(x => `<option ${x === t.instrument ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></label>
        <div class="fld"><span>Direction</span>${tseg('dir', [['long', 'Long'], ['short', 'Short']], t.dir, 'pn')}</div>
        <label class="fld"><span>Entry time (ET)</span><input type="time" data-t="time" value="${esc(t.time || '')}"></label>
        <div class="fld"><span>Entry timeframe</span>${tseg('entryTf', ENTRY_TF.map(x => [x, x]), t.entryTf || '')}</div>
        ${tnum('entry', 'Entry price', t.entry)}
        ${tnum('stop', 'Stop loss', t.stop)}
        ${tnum('riskUsd', 'Risk ($)', t.riskUsd)}
        ${tnum('size', 'Size (lots)', t.size, 'Calculated from risk and stop')}
        ${tnum('pnl', 'P&L from broker ($)', t.pnl, 'Enough on its own to close the trade')}
        ${tnum('exit', 'Exit price (average)', t.exit, 'Optional if the P&L is filled')}
        ${tnum('target', 'Target', t.target, 'Leave empty to use the draw')}
        ${has(t.rOverride) ? tnum('rOverride', 'Result in R (manual)', t.rOverride, 'Clear it to use the prices') : ''}
      </div>
      <div class="fld"><span>Did I follow my rules on this trade? <span class="muted">Valid = yes</span></span>${tseg('followed', [['yes', 'Yes · valid'], ['no', 'No · invalid']], t.followed === true ? 'yes' : t.followed === false ? 'no' : '', 'pn')}</div>
      <div data-broke ${t.followed === false ? '' : 'hidden'}><p class="sub-h">Which rule broke</p>${tchips('broke', RULE_BREAKS, t.broke || [], 'bad')}</div>
      <div class="fld"><span>Read in force when I entered</span>${tseg('readDir', [['', 'Same as 9:30'], ['bull', 'Bullish'], ['bear', 'Bearish'], ['none', 'Neutral']], t.readDir || '')}<span class="hint">Only change it if your read flipped during the day.</span></div>
      <div class="fld"><span>Did I trade the pair that showed immediate strength at the time of entry?</span>${tseg('ledPair', [['yes', 'Yes'], ['no', 'No']], t.ledPair || '')}<span class="hint">Judge the moment you entered, not the day: one pair can lead the move overall while the other was clearly stronger right then.</span></div>
      <div class="fld"><span>Stop loss</span>${tseg('stopMgmt', Object.entries(STOP_MGMT), t.stopMgmt || '')}</div>
      <div><p class="sub-h">Exits <span class="muted">· only if you took partials</span></p>
        <div class="lines" data-exits></div>
        <div class="line-foot"><button type="button" class="btn small" data-add-exit>Add an exit</button><span class="hint" data-exit-sum></span></div>
      </div>
      <div><p class="sub-h">Mistakes</p>${tchips('mistakes', MISTAKES, t.mistakes, 'bad')}</div>
      <div class="t-review" data-review></div>
    </div>`;
  };
  const renderExits = i => {
    const t = d.trades[i];
    $('[data-exits]', card(i)).innerHTML = (t.exits.length ? '<div class="line-head"><span>% of position</span><span>Exit price</span><span>Reason</span><span>Result</span></div>' : '') + t.exits.map((x, k) => `<div class="line exit" data-xi="${k}">
      <input type="number" step="any" inputmode="decimal" data-x="pct" value="${esc(x.pct ?? '')}" placeholder="% of position" aria-label="Percent of the position closed">
      <input type="number" step="any" inputmode="decimal" data-x="price" value="${esc(x.price ?? '')}" placeholder="Exit price" aria-label="Exit price">
      <select data-x="why" aria-label="Reason for this exit">${EXIT_WHY.map(w => `<option ${w === x.why ? 'selected' : ''}>${w}</option>`).join('')}</select>
      <span class="line-r mono"></span>
      <button type="button" class="icon-btn" data-rm-exit aria-label="Remove this exit">×</button></div>`).join('');
  };
  const renderTradeReview = i => {
    const t = d.trades[i], v = asTrade(d, t), o = outcome(tradeR(v)), el = $('[data-review]', card(i));
    el.dataset.state = o + '|' + (t.takeAgain || '');
    if (o === 'open') { el.innerHTML = '<p class="small muted" style="margin:0">Close the trade (broker P&amp;L or exit price) and its review questions appear here.</p>'; return; }
    const word = o === 'loss' ? 'loss' : 'win', key = reviewKey(v);
    el.innerHTML = `<p class="sub-h">Review · ${o === 'be' ? 'breakeven, reviewed as a win' : word}</p>
      <div class="fld"><span>Is this a trade you would take again without knowing the outcome was a ${word}?</span>${tseg('takeAgain', [['yes', 'Yes'], ['no', 'No']], t.takeAgain || '', 'pn')}</div>
      ${key ? `<div class="q-list" style="margin-top:12px">${Q[key].map((q, k) => `<label>${esc(q)}<textarea rows="2" data-tq="${k}">${esc(t.review[q] || '')}</textarea></label>`).join('')}</div>` : ''}
      ${leftoverHTML(t, key)}`;
  };
  // answers typed under another set of questions (before "take again?" or the P&L changed) stay saved, so show them
  const leftoverHTML = (t, key) => {
    const old = Object.keys(t.review).filter(q => t.review[q] && !(key && Q[key].includes(q)));
    return old.length ? `<div class="q-list" style="margin-top:12px"><p class="small muted" style="margin:0">Earlier answers still saved on this trade. Empty a box to delete it.</p>${old.map(q => `<label>${esc(q)}<textarea rows="2" data-told="${esc(q)}">${esc(t.review[q])}</textarea></label>`).join('')}</div>` : '';
  };
  const updateTrade = i => {
    const c = card(i), t = d.trades[i], v = asTrade(d, t);
    const e = num(t.entry), s = num(t.stop), pts = e != null && s != null ? Math.abs(e - s) : null, r = tradeR(v), room = roomR(v), lots = suggestedLots(v);
    $('[data-sum]', c).innerHTML = [pts != null ? pts.toFixed(1) + ' pts' : '', sizeOf(v) != null ? sizeOf(v) + ' lots' : '', room != null ? `room ${room.toFixed(1)}R` : '',
      r != null ? `<b class="${cls(r)}">${fmtR(r)}</b>` : '', t.skip ? '<span class="muted">not in statistics</span>' : ''].filter(Boolean).join(' · ');
    $('[data-t="size"]', c).placeholder = lots != null ? lots.toFixed(2) + ' (calculated)' : '';
    const risk = num(t.riskUsd);
    $('[data-hint="riskUsd"]', c).textContent = risk != null && st.accountSize ? `${(risk / st.accountSize * 100).toFixed(2)}% of $${Number(st.accountSize).toLocaleString('en-US')}` : '';
    $$('[data-exits] .line', c).forEach((row, k) => { const xr = exitR(v, num(t.exits[k].price)); const el = $('.line-r', row); el.textContent = fmtR(xr); el.className = 'line-r mono ' + cls(xr); });
    const pct = exitsPct(v), n = exitRows(v).length;
    $('[data-exit-sum]', c).textContent = !n ? '' : Math.abs(pct - 100) <= 0.5 ? `100% closed · blended ${fmtR(r)}` : pct < 100 ? `${pct}% closed · ${(100 - pct).toFixed(0)}% still open` : `Sizes add up to ${pct}%: they should total 100%`;
    if ($('[data-review]', c).dataset.state !== outcome(r) + '|' + (t.takeAgain || '')) renderTradeReview(i);
  };
  const renderTrades = () => {
    $('#trades').innerHTML = d.trades.map(tradeCard).join('');
    d.trades.forEach((_, i) => { renderExits(i); renderTradeReview(i); updateTrade(i); });
    $('#t-n').textContent = d.trades.length ? plural(d.trades.length, 'trade') : '';
    $('#nt-sec').hidden = d.trades.length > 0;
    refresh();
  };
  $('#trade-add').addEventListener('click', () => {
    d.trades.push(newTrade());
    renderTrades();
    $('#trades .trade:last-child [data-t="entry"]').focus();
  });
  $('#trades').addEventListener('input', e => {
    const c = e.target.closest('.trade'); if (!c) return;
    const i = +c.dataset.ti, t = d.trades[i], el = e.target;
    if (el.dataset.t) t[el.dataset.t] = el.value;
    else if (el.dataset.x) t.exits[+el.closest('.line').dataset.xi][el.dataset.x] = el.value;
    else if (el.dataset.told) { if (el.value) t.review[el.dataset.told] = el.value; else delete t.review[el.dataset.told]; return; }
    else if (el.dataset.tq) { const key = reviewKey(asTrade(d, t)); if (key) t.review[Q[key][+el.dataset.tq]] = el.value; return; }
    updateTrade(i); refresh();
  });
  $('#trades').addEventListener('click', e => {
    const c = e.target.closest('.trade'); if (!c) return;
    const i = +c.dataset.ti, t = d.trades[i], b = e.target.closest('button'); if (!b) return;
    if (b.matches('[data-rm-trade]')) {
      if ((has(t.entry) || has(t.pnl)) && !confirm(`Remove trade ${i + 1}?`)) return;
      d.trades.splice(i, 1); renderTrades(); return;
    }
    if (b.matches('[data-skip]')) {
      t.skip = !t.skip;
      if (!t.skip) delete t.skip;
      b.setAttribute('aria-pressed', String(!!t.skip));
      b.textContent = t.skip ? 'Opened by mistake · not in statistics' : 'Opened by mistake';
      c.classList.toggle('skipped', !!t.skip);
      updateTrade(i); refresh(); return;
    }
    if (b.matches('[data-add-exit]')) {
      const left = Math.max(0, 100 - t.exits.reduce((a, x) => a + (num(x.pct) || 0), 0));
      t.exits.push({ pct: t.exits.length ? left || '' : 50, price: '', why: t.exits.length ? 'Final target' : 'Partial at target' });
      renderExits(i); updateTrade(i); refresh();
      $('[data-exits] .line:last-child [data-x="price"]', c).focus(); return;
    }
    if (b.matches('[data-rm-exit]')) { t.exits.splice(+b.closest('.line').dataset.xi, 1); renderExits(i); updateTrade(i); refresh(); return; }
    const g = b.closest('[data-tseg]'), ch = b.closest('[data-tchips]');
    if (g) {
      const k = g.dataset.tseg, v = b.dataset.v;
      t[k] = k === 'followed' ? v === 'yes' : v;
      $$('button', g).forEach(x => x.setAttribute('aria-pressed', String(x === b)));
      if (k === 'followed') { $('[data-broke]', c).hidden = t.followed !== false; if (t.followed) { t.broke = []; $$('[data-tchips="broke"] button', c).forEach(x => x.setAttribute('aria-pressed', 'false')); } }
      if (k === 'stopMgmt' && v === 'widened' && !t.mistakes.includes(MISTAKES[0])) {   // moving the stop away is always a tagged mistake
        t.mistakes.push(MISTAKES[0]);
        $$('[data-tchips="mistakes"] button', c).forEach(x => x.setAttribute('aria-pressed', String(t.mistakes.includes(x.dataset.v))));
      }
    } else if (ch) {
      const v = b.dataset.v, name = ch.dataset.tchips;
      t[name] = t[name].includes(v) ? t[name].filter(x => x !== v) : [...t[name], v];
      b.setAttribute('aria-pressed', String(t[name].includes(v)));
    } else return;
    updateTrade(i); refresh();
  });

  // ── MT5: a report or a screenshot fills this day's trades; hand-typed trades are updated, not duplicated
  // trades from MT5 (a report, a screenshot or the bridge) merged into this session: hand-typed trades are updated, not duplicated.
  // A trade made of several positions opened at the same moment carries their ids joined with '+'; halves imported
  // one by one before are folded into it.
  const mergeMt5 = (trades, note) => {
    const msg = $('#mt5-msg');
    const elsewhere = new Set(S.sessions.filter(x => x.id !== d.id).flatMap(x => (x.trades || []).flatMap(t => String(t.mt5 || '').split('+')).filter(Boolean)));
    let added = 0, updated = 0, open = 0;
    for (const m of trades) {
      const parts = String(m.mt5 || '').split('+').filter(Boolean);
      if (parts.length && parts.every(x => elsewhere.has(x))) continue;
      const { date, comment, finalStop, closedBy, open: isOpen, parts: _n, ...fields } = m;
      if (isOpen) open++;
      const ppl = instrPPL(fields.instrument), e = num(fields.entry), sl = num(fields.stop), z = num(fields.size);
      if (!has(fields.riskUsd) && ppl && e != null && sl != null && z) fields.riskUsd = +(Math.abs(e - sl) * z * ppl).toFixed(2);
      fields.mistakes = fields.mistakes || []; fields.exits = fields.exits || [];
      const tol = Math.max(0.3, fields.entry * 0.0001);
      const mine = d.trades.filter(x => (x.mt5 && String(x.mt5).split('+').some(y => parts.includes(y)))
        || (!x.mt5 && x.instrument === fields.instrument && x.dir === fields.dir && (num(x.entry) == null || Math.abs(num(x.entry) - fields.entry) <= tol)));
      const same = mine[0];
      if (mine.length > 1) d.trades = d.trades.filter(x => x === same || !mine.includes(x));   // halves of one trade: one review
      if (same) {   // keep what was typed by hand (read, mistakes, review); MT5 is right about the numbers
        for (const k of ['mt5', 'time', 'instrument', 'dir', 'entry', 'stop', 'size', 'riskUsd']) if (has(fields[k])) same[k] = fields[k];
        same.pnl = has(fields.pnl) ? fields.pnl : (same.mt5 ? '' : same.pnl);
        if (has(fields.exit) || fields.exits.length) { same.exit = fields.exit; same.exits = fields.exits; }
        if (!has(same.target) && has(fields.target)) same.target = fields.target;
        if (!same.stopMgmt && fields.stopMgmt) same.stopMgmt = fields.stopMgmt;
        if (fields.stopMgmt === 'widened' && !same.mistakes.includes(MISTAKES[0])) same.mistakes.push(MISTAKES[0]);
        updated++;
      } else {
        d.trades.push({ ...newTrade(), ...fields, mistakes: [...fields.mistakes], review: {} });
        added++;
      }
    }
    d.trades.sort((a, b) => (sessMin(a.time) ?? -1) - (sessMin(b.time) ?? -1));
    renderTrades();
    msg.textContent = [added ? `${plural(added, 'trade')} added` : '', updated ? `${plural(updated, 'trade')} updated` : '',
      open ? `${open} still open: pull again once it is closed` : '', !added && !updated && !note ? 'Nothing new for this day.' : '', note].filter(Boolean).join(' · ');
  };
  const fillFromMt5 = async file => {
    const msg = $('#mt5-msg');
    msg.textContent = /^image\//.test(file.type) ? 'Reading the screenshot… (the first time takes a few seconds)' : 'Reading the report…';
    try {
      const { trades, note } = await mt5TradesFor(file, d.date);
      mergeMt5(trades, note);
    } catch (err) {
      console.error(err);
      msg.textContent = 'Could not read it: ' + err.message;
    }
  };
  // the local read-only bridge (mt5-bridge/start.command) returns the trading day that ends on this date at 16:00 ET
  $('#mt5-pull').addEventListener('click', async () => {
    const msg = $('#mt5-msg'), btn = $('#mt5-pull');
    btn.disabled = true; msg.textContent = 'Asking MetaTrader 5…';
    try {
      const r = await fetch(`http://127.0.0.1:8765/trades?date=${encodeURIComponent(d.date)}`, { targetAddressSpace: 'loopback', signal: AbortSignal.timeout(180000) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'bridge error ' + r.status);
      const prev = isoDay(new Date(Date.parse(d.date + 'T12:00:00') - 864e5));
      mergeMt5(j.trades, j.trades.length ? '' : `No position opened between 18:00 ET on ${fmtDate(prev)} and 16:00 ET on ${fmtDate(d.date)}.`);
    } catch (err) {
      console.error(err);
      msg.textContent = err.name === 'TypeError' || err.name === 'TimeoutError'
        ? 'Can’t reach the MT5 bridge. Start it (double-click mt5-bridge/start.command, MetaTrader 5 open and logged in) and, if Chrome asks, allow this site to connect to devices on your network.'
        : 'MT5: ' + err.message;
    } finally { btn.disabled = false; }
  });
  $('#mt5-file').addEventListener('change', e => { if (e.target.files[0]) fillFromMt5(e.target.files[0]); e.target.value = ''; });
  const mdrop = $('#mt5-drop');
  ['dragenter', 'dragover'].forEach(ev => mdrop.addEventListener(ev, e => { e.preventDefault(); e.stopPropagation(); mdrop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach(ev => mdrop.addEventListener(ev, e => { e.preventDefault(); e.stopPropagation(); mdrop.classList.remove('over'); }));
  mdrop.addEventListener('drop', e => { if (e.dataTransfer.files[0]) fillFromMt5(e.dataTransfer.files[0]); });

  // ── no trade: the day's review instead of a trade review
  const ntKey = () => d.missed ? 'ntMissed' : 'ntGood';
  const renderNtReview = () => {
    $('#nt-review').innerHTML = `<div class="q-list">${Q[ntKey()].map((q, k) => `<label>${esc(q)}<textarea rows="2" data-ntq="${k}">${esc(d.review[q] || '')}</textarea></label>`).join('')}</div>`;
  };
  $('#nt-review').addEventListener('input', e => { const k = e.target.dataset.ntq; if (k != null) d.review[Q[ntKey()][+k]] = e.target.value; });

  const renderThumbs = () => {
    $('#thumbs').innerHTML = form.imgs.map((im, i) => `<figure class="thumb"><button type="button" class="thumb-zoom" data-zoom="${i}" aria-label="View ${esc(imgLabel(im.label))} full screen"><img src="${im.url}" alt="${esc(im.label)}"></button>
      <figcaption><select data-img="${i}" aria-label="Screenshot label">${(IMG_LABELS.includes(imgLabel(im.label)) ? IMG_LABELS : [...IMG_LABELS, im.label]).map(l => `<option ${l === imgLabel(im.label) ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <button type="button" class="icon-btn" data-rm="${i}" aria-label="Remove screenshot">×</button></figcaption></figure>`).join('');
  };

  // session-level controls
  $$('[data-seg]', f).forEach(g => g.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    const k = g.dataset.seg, v = b.dataset.v;
    $$('button', g).forEach(x => x.setAttribute('aria-pressed', String(x === b)));
    if (k === 'followed') d.followed = v === 'yes';
    else if (k === 'noDraw') { d.noDraw = v === 'yes'; if (d.noDraw) { d.draw = ''; $('[data-f="draw"]', f).value = ''; } $('[data-f="draw"]', f).disabled = d.noDraw; d.trades.forEach((_, i) => updateTrade(i)); }
    else if (k === 'missed') { d.missed = v === 'yes'; renderNtReview(); }
    else d[k] = v;
    if (k === 'prevType') $('#q-side').hidden = v === 'inside';
    if (k === 'bias' && NO_FRAME(d)) {
      d.biasOk = ''; d.drawHit = ''; d.invalidated = ''; d.invalWhy = '';
      $$('[data-seg="biasOk"] button, [data-seg="drawHit"] button, [data-seg="invalidated"] button', f).forEach(x => x.setAttribute('aria-pressed', 'false'));
    }
    if (k === 'bias' || k === 'prevType' || k === 'prevSide') d.trades.forEach((_, i) => updateTrade(i));   // room to the draw and flips depend on the read
    refresh();
  }));
  $$('[data-chips]', f).forEach(g => g.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    const name = g.dataset.chips, v = b.dataset.v, on = d[name].includes(v);
    let next = on ? d[name].filter(x => x !== v) : [...d[name], v];
    if ((name === 'smt' || name === 'took') && !on) next = v === 'None' ? ['None'] : next.filter(x => x !== 'None');
    d[name] = next;
    $$('button', g).forEach(x => x.setAttribute('aria-pressed', String(next.includes(x.dataset.v))));
    refresh();
  }));
  $$('[data-f]', f).forEach(inp => inp.addEventListener('input', () => { d[inp.dataset.f] = inp.value; if (inp.dataset.f === 'draw') d.trades.forEach((_, i) => updateTrade(i)); refresh(); }));

  // screenshots
  const addFiles = async files => {
    const list = [...files].filter(x => x.type && x.type.startsWith('image/'));
    if (!list.length) return;
    for (const file of list) {
      const blob = await compress(file);
      form.imgs.push({ id: uid(), blob, url: trackUrl(blob), label: IMG_DEFAULT[form.imgs.length] || 'Entry', isNew: true });
    }
    renderThumbs();
    toast(plural(list.length, 'screenshot') + ' added');
  };
  $('#file').addEventListener('change', e => { addFiles(e.target.files); e.target.value = ''; });
  const drop = $('#drop');
  ['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', e => addFiles(e.dataTransfer.files));
  const onPaste = e => {
    const files = [...(e.clipboardData || {}).items || []].filter(i => i.kind === 'file').map(i => i.getAsFile()).filter(Boolean);
    if (files.length) { e.preventDefault(); addFiles(files); }
  };
  document.addEventListener('paste', onPaste);
  onLeave(() => document.removeEventListener('paste', onPaste));
  $('#thumbs').addEventListener('change', e => {
    const s = e.target.closest('[data-img]');
    if (s) { const im = form.imgs[+s.dataset.img]; im.label = s.value; im.dirty = true; }
  });
  $('#thumbs').addEventListener('click', e => {
    const z = e.target.closest('[data-zoom]');
    if (z) {   // same category order as the detail view, with the labels as currently picked
      const cur = form.imgs[+z.dataset.zoom], list = sortImgs(form.imgs);
      openLightbox(list.map(im => ({ url: im.url, label: imgLabel(im.label) })), list.indexOf(cur), z);
      return;
    }
    const b = e.target.closest('[data-rm]');
    if (!b) return;
    const [im] = form.imgs.splice(+b.dataset.rm, 1);
    if (!im.isNew) form.removed.push(im.id);
    renderThumbs();
  });

  const submit = async e => { if (e) e.preventDefault(); await saveForm(form); };
  f.addEventListener('submit', submit);
  const onKey = e => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') { e.preventDefault(); submit(); } };
  document.addEventListener('keydown', onKey);
  onLeave(() => document.removeEventListener('keydown', onKey));

  renderThumbs();
  renderNtReview();
  renderTrades();
}

function qrow(n, q, ctrl) {
  return `<li class="q-row"><span class="q-num mono">${pad2(n)}</span><div class="q-body"><p class="q-title">${q}</p><div class="q-ctrl">${ctrl}</div></div></li>`;
}
function sessionPV(d) {
  const pn = countDone(PRE_DONE, d), [qn, qof] = postDone(d);
  const bar = (n, of) => `<span class="pv-dots">${Array.from({ length: of }, (_, i) => `<i class="${i < n ? 'on' : ''}"></i>`).join('')}</span>`;
  return `<div class="pv-session"><div><span class="small muted">Before 9:30</span>${bar(pn, PRE_DONE.length)}</div><div><span class="small muted">After the session</span>${bar(qn, qof)}</div></div>`;
}
function previewHTML(d) {
  const views = d.trades.map(t => asTrade(d, t)), rs = views.map(tradeR), done = rs.filter(r => r != null);
  const net = done.reduce((a, b) => a + b, 0), pnl = views.map(tradePnl).filter(p => p != null).reduce((a, b) => a + b, 0);
  const warns = [];
  views.forEach((v, i) => {
    const e = num(v.entry), s = num(v.stop), room = roomR(v), tg = num(v.target);
    const planned = tg != null && e != null && s != null && e !== s ? (v.dir === 'short' ? e - tg : tg - e) / Math.abs(e - s) : room;
    if (e != null && s != null && ((v.dir === 'long' && s >= e) || (v.dir === 'short' && s <= e))) warns.push(`Trade ${i + 1}: the stop is on the wrong side of entry for a ${v.dir}.`);
    else if (exitRows(v).length && exitsPct(v) > 100.5) warns.push(`Trade ${i + 1}: exits add up to ${exitsPct(v)}%.`);
    else if (planned != null && planned < 2) warns.push(`Trade ${i + 1}: ${tg != null ? 'planned reward' : 'room to the draw'} is ${planned.toFixed(2)}R, below the 2R baseline.`);
  });
  return `<h2>${fmtDate(d.date)}</h2>
    ${views.length ? `<ul class="pv-trades">${views.map((v, i) => `<li><span>${i + 1} · ${esc(v.instrument || '')} <span class="${v.dir === 'short' ? 'neg' : 'pos'}">${v.dir === 'short' ? 'short' : 'long'}</span></span><span class="mono ${cls(rs[i])}">${rs[i] == null ? '<span class="muted">open</span>' : fmtR(rs[i])}</span></li>`).join('')}</ul>
      <div class="pv-result"><span class="small muted">Day</span><span class="pv-big mono ${cls(net)}">${done.length ? fmtR(net) : '<span class="muted">open</span>'}</span><span class="mono ${cls(pnl)}">${done.length ? fmtUsd(pnl) : ''}</span></div>`
    : '<div class="pv-big mono muted">no trade</div><p class="small muted" style="margin:8px 0 0">No-trade days count toward your read and your discipline, not your P&amp;L.</p>'}
    ${warns.map(w => `<p class="pv-warn">${esc(w)}</p>`).join('')}` + sessionPV(d);
}

async function compress(file) {
  try {
    const bmp = await createImageBitmap(file);
    const sc = Math.min(1, 2200 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * sc); c.height = Math.round(bmp.height * sc);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    let blob = await new Promise(r => c.toBlob(r, 'image/webp', 0.88));
    if (!blob || blob.type !== 'image/webp') blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.9));
    return blob && blob.size < file.size ? blob : file;
  } catch (e) { return file; }
}

async function saveForm(form) {
  const d = form.d;
  if (!d.date) return toast('Add a date first');
  const clash = S.sessions.find(x => x.id !== d.id && x.date === d.date && x.acct === d.acct && !x.sample);
  if (clash) return toast(`There is already a ${ACCTS[d.acct]} session on ${fmtDate(d.date)}: add the trade to that one`);
  if (d.trades.some(t => !t.instrument)) return toast('Pick an instrument for every trade');
  try {
    for (const id of form.removed) await DB.del('images', id);
    for (const im of form.imgs) {
      if (im.isNew || im.dirty) await DB.put('images', { id: im.id, tradeId: d.id, blob: im.blob, label: im.label, created: im.created || Date.now() });
    }
    form.imgs = sortImgs(form.imgs);
    d.images = form.imgs.map(i => i.id);
    d.trades.forEach(t => {
      const v = asTrade(d, t);
      if (!has(t.size) && suggestedLots(v) != null) t.size = suggestedLots(v);
      t.exits = (t.exits || []).filter(x => has(x.pct) || has(x.price));
    });
    if (d.trades.length) { d.reasons = []; d.missed = false; d.review = {}; }   // the no-trade review only belongs to days without a trade
    d.log = (d.log || []).filter(x => has(x.text)).map(({ time, ...x }) => x);
    d.v = 2;
    d.updated = Date.now();
    await DB.put('trades', d);
    const i = S.sessions.findIndex(x => x.id === d.id);
    if (i >= 0) S.sessions[i] = d; else S.sessions.push(d);
    rebuild();
    prefs.set('lastAcct', d.acct);
    const last = d.trades[d.trades.length - 1];
    if (last) { if (last.instrument) prefs.set('lastInstr', last.instrument); if (num(last.riskUsd) != null) prefs.set('lastRisk', num(last.riskUsd)); }
    toast('Saved');
    location.hash = '#trade/' + d.id;
  } catch (err) {
    console.error(err);
    toast('Could not save: browser storage may be full');
  }
}

// ───────────────────────── playbook ─────────────────────────
const PLAYBOOK = [
  { n: '01', when: 'Before Asia', title: 'Daily framework: sets the bias', items: [
    'Mark the relevant highs and lows of the last 30 daily candles on both pairs. Chain the failure swings (0.8 fib on the swing candle). A separation needs the 0.65 fib on the first candle, tested by the second.',
    ['How did yesterday engage them?', ['<b>Manipulation</b> → reversal. Trade away from the swing.', '<b>Closure through</b> → continuation.', '<b>Range</b> → neutral. No trade.']],
    'Level taken by <b>one pair only</b> = SMT, still alive. Taken by <b>both</b> = gone.',
    'The framework alone sets the bias. <b>No clear profile does not mean no framework.</b>',
    'Write down the <b>draw</b> (optional: some days there is none) and the <b>invalidation point</b>: the EQ (0.5) of yesterday’s close → opposing wick.',
  ] },
  { n: '02', when: '18:00 → 8:00', title: 'Profile: confirms the bias, never sets it', items: [
    '<b>18:00 · Asia</b>: context only. Did it make the opposing extreme at a 1H+ POI?',
    ['<b>1:00 · London</b>: confirmation. Did it make the extreme, or hold away from the Asia one?', ['<b>Kill check</b>: London already expanded most of the way to the draw → no trade.']],
    ['<b>8:00 · New York</b>: execution. Name the profile:', [
      '<b>18:00 or 1:00 reversal</b>: the extreme is in. Wait for a <b>breakthrough</b>: a continuation signature on the pullback.',
      '<b>8:00 reversal</b>: the extreme isn’t in yet. Wait for a <b>reversal</b>: NY runs the level into a POI, then a CISD confirms.']],
    'The profile answers “breakthrough or reversal?” before 9:30. If it contradicts the daily bias, the bias is in question: log it with the time.',
  ] },
  { n: '03', when: 'Structure', title: 'Structure: higher timeframe down to lower', items: [
    'Read it top-down: <b>4H → 1H → 30m → 15m → 5m</b>. Each level has to agree with the one above before you go lower.',
    'The <b>leader</b> is not always the pair that took the level. In a manipulation, the pair that <b>fails</b> to take it is weaker and leads the move away. In a breakout, the pair that took it and kept going leads.',
    'Trade the pair that is <b>leading the move</b>.',
  ] },
  { n: '04', when: 'After 9:30 (or overnight on 30m / 1H)', title: 'Entry: two confirmations', items: [
    ['<b>CISD #1 · 15m</b>, at the POI. Confirms the reversal.', ['18:00 and 1:00 profiles: already happened overnight.', '8:00 profile: happens in NY.']],
    ['<b>CISD #2</b> on the pullback: the closure through the opposing candles (valid opposing candles ≥ 50% body). <b>This is the entry.</b>', ['Entry timeframe: <b>1H · 30m · 15m · 5m · 4m · 3m</b>. Faster move → lower timeframe; lower gives a tighter stop for the same setup.', '4m after 9:30; 30m or 1H when trading the overnight sessions.']],
    '<b>Stop</b> beyond the swing · <b>partial</b> at 2R.',
    'Only when <b>bias and profile agree</b>. Otherwise, no trade.',
  ] },
];
const PB_TF = [['Daily', 'framework · bias'], ['7H', 'profile · confirms'], ['4H → 5m', 'structure'], ['1H → 3m', 'entry CISD']];
const PB_KILL = [
  'The bias is <b>invalidated</b>: price <b>closes</b> beyond the EQ of yesterday’s close → opposing wick, meaningfully. A wick through it that snaps back does not count.',
  'A <b>15m close through the high or low of the day</b> your trade depends on.',
  '<b>London exhausted the range</b> toward the draw.',
];
function pbList(items) {
  return `<ul class="pb-list">${items.map(it => Array.isArray(it) ? `<li>${it[0]}${pbList(it[1])}</li>` : `<li>${it}</li>`).join('')}</ul>`;
}
function viewPlaybook() {
  app.innerHTML = `
  <header class="page-head">
    <div><h1>Playbook</h1><p class="sub">AM framework · the order to think in, every morning</p></div>
    <a class="btn" href="#new">Start today’s entry</a>
  </header>
  <section class="pb-tf" aria-label="Timeframes">${PB_TF.map(([t, j]) => `<div><span class="mono">${t}</span><span class="muted">${j}</span></div>`).join('<span class="pb-arrow" aria-hidden="true">→</span>')}</section>
  <section class="row one">
    <article class="card pb-donts">
      <div class="card-h"><h2>Never do</h2><span class="muted small">my own strict list · not part of the recaps or the logs</span></div>
      <ul class="dont-list">${(S.settings.donts || []).map(d => `<li><span>${esc(d.text)}</span><button type="button" class="icon-btn dont-del" data-id="${esc(d.id)}" aria-label="Remove" title="Remove">✕</button></li>`).join('') || '<li class="muted">Nothing yet. Add the things you must be strict about not doing.</li>'}</ul>
      <div class="ver-add"><input class="search" id="dont-text" placeholder="Never…" aria-label="New rule"><button type="button" class="btn" id="dont-go" disabled>Add</button></div>
    </article>
  </section>
  <section class="pb" aria-label="The method, step by step">
    ${PLAYBOOK.map(s => `<article class="pb-step">
      <header class="pb-h"><span class="pb-n mono" aria-hidden="true">${s.n}</span><div><p class="pb-when"><span class="sr-only">Step ${s.n} · </span>${s.when}</p><h2>${s.title}</h2></div></header>
      <div class="pb-body">${pbList(s.items)}</div>
    </article>`).join('')}
    <article class="pb-step pb-kill">
      <header class="pb-h"><span class="pb-n mono" aria-hidden="true">${pad2(PLAYBOOK.length + 1)}</span><div><p class="pb-when">Any one → no trade</p><h2>Invalidations</h2></div></header>
      <div class="pb-body">${pbList(PB_KILL)}
      <p class="pb-foot">Log the entry timeframe on every trade, and log when the read changes. A trade is <b>valid</b> if it followed the rules in force at that moment, even if the bias flipped earlier in the day.</p></div>
    </article>
  </section>
  <section class="row one">
    <article class="card">
      <div class="card-h"><h2>Rule changes</h2><span class="muted small">a refinement is just noted; a change to the trade itself starts a new version</span></div>
      <ol class="versions">${versions().map(v => `<li><span class="mono">v${v.n}</span><span class="muted mono">${v.from ? 'from ' + fmtDate(v.from) : 'from the start'}</span><span>${esc(v.change)}</span></li>`).join('')}</ol>
      ${(S.settings.refinements || []).length ? `<p class="small muted" style="margin:14px 0 6px">Refinements (same model, no new version)</p><ol class="versions">${S.settings.refinements.map(r => `<li><span class="muted mono">${fmtDate(r.at)}</span><span>${esc(r.text)}</span></li>`).join('')}</ol>` : ''}
      <div class="ver-add"><input class="search" id="ver-text" placeholder="The rule, in one sentence" aria-label="Rule change"><input type="date" class="sel" id="ver-from" value="${nextDay(today())}" aria-label="Starts on"><label class="small muted" style="display:flex;gap:6px;align-items:center"><input type="checkbox" id="ver-new"> starts a new version</label><button type="button" class="btn" id="ver-go" disabled>Record</button></div>
    </article>
  </section>`;
  const dt = $('#dont-text'), dg = $('#dont-go');
  const addDont = async () => {
    if (!has(dt.value)) return;
    S.settings.donts = [...(S.settings.donts || []), { id: uid(), text: dt.value.trim() }];
    await saveSettings(); viewPlaybook();
  };
  dt.addEventListener('input', () => { dg.disabled = !has(dt.value); });
  dt.addEventListener('keydown', e => { if (e.key === 'Enter') addDont(); });
  dg.addEventListener('click', addDont);
  $$('.dont-del').forEach(b => b.addEventListener('click', async () => {
    S.settings.donts = (S.settings.donts || []).filter(d => d.id !== b.dataset.id);
    await saveSettings(); viewPlaybook();
  }));
  const vt = $('#ver-text'), vg = $('#ver-go');
  vt.addEventListener('input', () => { vg.disabled = !has(vt.value); });
  vg.addEventListener('click', async () => {
    if ($('#ver-new').checked) { await addVersion(vt.value, $('#ver-from').value || nextDay(today())); toast(`Version ${currentVersion().n} recorded`); }
    else { S.settings.refinements = [...(S.settings.refinements || []), { at: today(), text: vt.value.trim() }]; await saveSettings(); toast('Refinement noted, data stays in one version'); }
    viewPlaybook();
  });
}

// ───────────────────────── settings ─────────────────────────
async function viewSettings() {
  const st = S.settings;
  const persisted = navigator.storage && navigator.storage.persisted ? await navigator.storage.persisted() : null;
  let usage = '';
  if (navigator.storage && navigator.storage.estimate) {
    const est = await navigator.storage.estimate();
    usage = `${(est.usage / 1048576).toFixed(1)} MB used`;
  }
  const cloud = Cloud.status();
  app.innerHTML = `
  <header class="page-head"><div><h1>Settings</h1><p class="sub">${plural(S.sessions.length, 'session')} stored in this browser${usage ? ' · ' + usage : ''}</p></div></header>
  <section class="row even ed-sections">
    <article class="card">
      <h2 style="margin-bottom:14px">Account &amp; risk</h2>
      <div class="set-grid">
        ${setField('accountSize', 'Account size ($)', st.accountSize)}
        ${setField('riskPct', '1R = % of account', st.riskPct ?? 1)}
        ${setField('testTarget', 'System test size (trades)', st.testTarget)}
        ${setField('expTarget', 'Expectancy target (R)', st.expTarget)}
      </div>
      <p class="small muted" style="margin:14px 0 0">On the live account 1R is ${esc(String(st.riskPct ?? 1))}% of the account size, measured on the broker P&amp;L, so a trade that risked less counts for less. Risk is set on each trade; a new trade starts from the last risk you used.</p>
    </article>
    <article class="card">
      <div class="card-h"><h2>Instruments</h2><span class="muted small">$ per point for 1 lot</span></div>
      <table class="inst-table"><tbody>${st.instruments.map((i, k) => `<tr><td><input data-inst="${k}" data-k="name" value="${esc(i.name)}" aria-label="Instrument name"></td><td style="width:120px"><input data-inst="${k}" data-k="ppl" type="number" step="any" value="${esc(i.ppl)}" aria-label="Dollars per point per lot"></td><td style="width:40px"><button type="button" class="icon-btn" data-rm-inst="${k}" aria-label="Remove ${esc(i.name)}">×</button></td></tr>`).join('')}</tbody></table>
      <div class="set-actions"><button type="button" class="btn" id="add-inst">Add instrument</button></div>
      <p class="small muted" style="margin:12px 0 0">US100.cash at FTMO: contract size 1, so $1 per point per lot.</p>
    </article>
    <article class="card">
      <h2 style="margin-bottom:12px">FTMO account</h2>
      <div class="set-grid">
        <div class="fld"><span>Phase</span>${seg('ftmo-phase', Object.entries(FTMO_PHASES).map(([k, [l]]) => [k, l]), (st.ftmo || {}).phase || 'challenge')}</div>
        ${setField('ftmoInitial', 'Starting balance ($)', (st.ftmo || {}).initial ?? 10000)}
      </div>
      <p class="small muted" style="margin:14px 0 0">The dashboard card starts from your MetriX figures and adds every Live trade logged after them. Use Edit on the card to set a new starting point.</p>
    </article>
    ${cloudCard(cloud)}
    <article class="card">
      <h2 style="margin-bottom:12px">Backup</h2>
      <p class="set-note">${cloud.user ? 'Your journal is copied to your database. A full backup file is a second copy you hold yourself, screenshots included.' : 'Your journal lives only in this browser. Clearing site data or switching device loses it. A full backup includes your screenshots.'}</p>
      <p class="small muted" style="margin:0">Last backup: ${st.lastBackup ? new Date(st.lastBackup).toLocaleString('en-GB') : 'never'}${persisted === true ? ' · persistent storage on' : ''}</p>
      <div class="set-actions">
        <button type="button" class="btn primary" id="exp-json">Export full backup</button>
        <button type="button" class="btn" id="exp-csv">Export trades (CSV)</button>
        <label class="btn">Import backup<input type="file" id="imp" accept="application/json,.json" hidden></label>
        ${persisted === false ? '<button type="button" class="btn ghost" id="persist">Protect storage</button>' : ''}
      </div>
    </article>
    <article class="card">
      <h2 style="margin-bottom:12px">Display</h2>
      <label class="check" style="max-width:420px"><input type="checkbox" id="set-ticker" ${st.ticker === false ? '' : 'checked'}> Show the ticker bar (today, rules followed, never-do list)</label>
    </article>
    <article class="card">
      <h2 style="margin-bottom:12px">Erase everything</h2>
      <p class="set-note">Deletes every entry and screenshot from this browser${cloud.user ? ' and from your database' : ''}. Export a backup first.</p>
      <div class="set-actions"><input class="search" id="erase-txt" placeholder="Type ERASE to confirm" aria-label="Type ERASE to confirm"><button type="button" class="btn danger" id="erase" disabled>Erase</button></div>
    </article>
  </section>`;

  $$('[data-seg="ftmo-phase"] button').forEach(b => b.addEventListener('click', async () => { st.ftmo = { ...(st.ftmo || {}), phase: b.dataset.v }; await saveSettings(); toast('Saved'); viewSettings(); }));
  $$('[data-set]').forEach(inp => inp.addEventListener('change', async () => {
    const v = num(inp.value);
    if (v == null || v < 0) { toast('Enter a positive number'); return; }
    if (inp.dataset.set === 'ftmoInitial') { st.ftmo = { ...(st.ftmo || {}), initial: v }; await saveSettings(); toast('Saved'); return; }
    st[inp.dataset.set] = v; await saveSettings(); toast('Saved'); viewSettings();
  }));
  $$('[data-inst]').forEach(inp => inp.addEventListener('change', async () => {
    const i = st.instruments[+inp.dataset.inst];
    i[inp.dataset.k] = inp.dataset.k === 'ppl' ? (num(inp.value) ?? 1) : inp.value.trim();
    await saveSettings(); toast('Saved');
  }));
  $$('[data-rm-inst]').forEach(b => b.addEventListener('click', async () => { st.instruments.splice(+b.dataset.rmInst, 1); await saveSettings(); viewSettings(); }));
  $('#add-inst').addEventListener('click', async () => { st.instruments.push({ name: 'New instrument', ppl: 1 }); await saveSettings(); viewSettings(); });
  $('#exp-json').addEventListener('click', exportJSON);
  $('#exp-csv').addEventListener('click', exportCSV);
  $('#imp').addEventListener('change', async e => { const file = e.target.files[0]; if (file) await importJSON(file); e.target.value = ''; });
  const cin = $('#cloud-in');
  if (cin) cin.addEventListener('submit', async e => {
    e.preventDefault();
    const btn = $('button', cin), line = $('#cloud-status');
    btn.disabled = true; line.textContent = 'Sending…';
    const { error } = await Cloud.signIn($('#cloud-email').value.trim());
    btn.disabled = false;
    line.textContent = error ? 'Could not send the link: ' + error.message : 'Link sent. Open it in this same browser to finish signing in.';
  });
  const csync = $('#cloud-sync');
  if (csync) csync.addEventListener('click', () => Cloud.sync());
  const cout = $('#cloud-out');
  if (cout) cout.addEventListener('click', async () => { await Cloud.signOut(); toast('Signed out. Entries stay in this browser.'); });
  const p = $('#persist');
  if (p) p.addEventListener('click', async () => { const ok = await navigator.storage.persist(); toast(ok ? 'Storage protected' : 'The browser declined; keep exporting backups'); viewSettings(); });
  $('#set-ticker').addEventListener('change', async e => { st.ticker = e.target.checked; await saveSettings(); renderTicker(); toast(e.target.checked ? 'Ticker on' : 'Ticker off'); });
  const et = $('#erase-txt'), eb = $('#erase');
  et.addEventListener('input', () => { eb.disabled = et.value.trim() !== 'ERASE'; });
  eb.addEventListener('click', async () => {
    await DB.clear('trades'); await DB.clear('images');
    const now = Date.now();
    S.settings.outlooks = Object.fromEntries(Object.keys(S.settings.outlooks || {}).map(id => [id, { id, deleted: true, updated: now }]));
    await saveSettings();
    S.sessions = []; rebuild();
    toast('Everything erased');
    location.hash = '#dashboard';
  });
}
function cloudCard(c) {
  if (!c.configured) return '';
  if (!c.user) return `<article class="card">
      <h2 style="margin-bottom:12px">Cloud sync</h2>
      <p class="set-note">Sign in to keep a copy of every entry and screenshot in your own database, and to open the journal on another device. Entries still save in this browser first, so it works offline.</p>
      <form class="set-actions" id="cloud-in"><input class="search" type="email" id="cloud-email" placeholder="you@example.com" autocomplete="email" required aria-label="Email address"><button class="btn primary">Email me a sign-in link</button></form>
      <p class="small muted" id="cloud-status" style="margin:12px 0 0"></p>
    </article>`;
  return `<article class="card">
      <div class="card-h"><h2>Cloud sync</h2><span class="muted small">${esc(c.user.email)}</span></div>
      <p class="set-note">Every entry saves in this browser first, then copies to your database. Only your account can read it.</p>
      <p class="small muted" id="cloud-status" style="margin:0">${esc(cloudLine(c))}</p>
      <div class="set-actions"><button type="button" class="btn primary" id="cloud-sync">Sync now</button><button type="button" class="btn ghost" id="cloud-out">Sign out</button></div>
    </article>`;
}
const setField = (k, label, v) => `<label class="fld"><span>${esc(label)}</span><input type="number" step="any" data-set="${k}" value="${esc(v)}"></label>`;

function download(name, blob) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
const blobToDataURL = b => new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(b); });

async function exportJSON() {
  const imgs = await DB.all('images');
  const images = [];
  for (const i of imgs) images.push({ id: i.id, tradeId: i.tradeId, label: i.label, created: i.created, data: await blobToDataURL(i.blob) });
  const payload = { app: 'session-ledger', version: 2, exportedAt: new Date().toISOString(), settings: S.settings, trades: S.sessions, images };
  download(`session-ledger-${today()}.json`, new Blob([JSON.stringify(payload)], { type: 'application/json' }));
  S.settings.lastBackup = Date.now();
  await saveSettings();
  toast('Backup exported');
  if (location.hash === '#settings') viewSettings();
}

function exportCSV() {
  const cols = ['date', 'time', 'kind', 'acct', 'instrument', 'dir', 'entryTf', 'prevType', 'prevSide', 'bias', 'profile', 'smt', 'inval', 'draw', 'actual', 'biasOk', 'drawHit', 'failSign', 'failTime', 'lesson', 'entry', 'stop', 'target', 'exit', 'stopMgmt', 'exits', 'unfolded', 'log', 'size', 'riskUsd', 'R', 'roomR', 'pnlUsd', 'followed', 'mistakes', 'reasons', 'missed', 'notes'];
  const q = v => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const rows = [...S.trades].sort(byTime).map(t => cols.map(c => {
    if (c === 'R') { const r = tradeR(t); return r == null ? '' : r.toFixed(3); }
    if (c === 'roomR') { const r = roomR(t); return r == null ? '' : r.toFixed(2); }
    if (c === 'pnlUsd') { const p = tradePnl(t); return p == null ? '' : p.toFixed(2); }
    if (c === 'mistakes' || c === 'reasons' || c === 'smt') return (t[c] || []).join('; ');
    if (c === 'profile' || c === 'actual') return profLabel(t[c]);
    if (c === 'exit') return shownExit(t);
    if (c === 'stopMgmt') return STOP_MGMT[t.stopMgmt] || '';
    if (c === 'exits') return exitRows(t).map(x => `${x.pct}% @ ${x.price}${x.why ? ' (' + x.why + ')' : ''}`).join('; ');
    if (c === 'unfolded') return t.unfolded || '';
    if (c === 'log') return (t.log || []).map(x => [LOG_KIND[x.kind], LOG_HAS_DIR(x.kind) ? BIAS[x.dir] : '', x.text].filter(Boolean).join(' · ')).join(' | ');
    return t[c];
  }).map(q).join(','));
  download(`session-ledger-trades-${today()}.csv`, new Blob([cols.join(',') + '\n' + rows.join('\n')], { type: 'text/csv' }));
  toast('CSV exported');
}

async function importJSON(file) {
  try {
    const p = JSON.parse(await file.text());
    if (p.app !== 'session-ledger' || !Array.isArray(p.trades)) throw new Error('Not a Session Ledger backup');
    for (const t of p.trades) await DB.put('trades', t);
    for (const i of p.images || []) {
      const blob = await (await fetch(i.data)).blob();
      await DB.put('images', { id: i.id, tradeId: i.tradeId, label: i.label, created: i.created, blob });
    }
    // outlook analyses come back like sessions do: one deleted here since the backup is restored, a newer local edit is kept
    const ol = Object.values(((p.settings || {}).outlooks) || {}).filter(o => o && o.id && !o.deleted);
    if (ol.length) {
      const mine = { ...(S.settings.outlooks || {}) };
      for (const o of ol) { const m = mine[o.id]; if (!m || m.deleted) mine[o.id] = { ...o, updated: Date.now() }; else if ((o.updated || 0) > (m.updated || 0)) mine[o.id] = o; }
      S.settings.outlooks = mine;
      await saveSettings();
    }
    const nOl = ol.length;
    await reloadAll();
    toast(`Imported ${plural(p.trades.length, 'entry')}${nOl ? ` and ${nOl} ${nOl === 1 ? 'analysis' : 'analyses'}` : ''}`);
    viewSettings();
  } catch (e) {
    console.error(e);
    toast('Import failed: ' + e.message);
  }
}

// ───────────────────────── sample data ─────────────────────────
function sampleData() {
  let seed = 20260929 % 2147483646;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
  const pick = a => a[Math.floor(rnd() * a.length)];
  const out = [];
  const LESSONS = ['The 15m close decides, not the story.', 'Waited for the CISD instead of anticipating it. Keep doing that.',
    'A read against yesterday’s candle needs more proof than one SMT.', 'Took the partial at 2R and let the runner work.', 'Stop stays where it was placed.',
    'No 9:30 delivery means no trade. Walked away on time.', 'Checked the feed before reading 7H candles.'];
  // pre/post-session read
  const session = (bias, good, draw = '') => {
    const x = { prevType: pick(['manip', 'manip', 'closure', 'inside']), prevSide: pick(['high', 'low']), bias, draw };
    const pRight = (x.prevType === 'inside' ? 0.45 : 0.64) + (good ? 0.12 : -0.12);
    const ok = rnd() < pRight;
    const exp = pick(['18', 'london', 'london', 'nyrev']);
    Object.assign(x, {
      profile: exp, smt: [pick(['ES', 'NQ', 'YM', 'None'])], inval: String(30000 + Math.round(rnd() * 900)),
      drawHit: bias === 'none' ? '' : rnd() < (ok ? 0.6 : 0.12) ? 'yes' : 'no',
      actual: ok && rnd() < 0.8 ? exp : pick(['18', 'london', 'nyrev', 'other']), biasOk: ok ? 'right' : 'wrong',
      lesson: rnd() < 0.7 ? pick(LESSONS) : '',
    });
    return x;
  };
  const d = new Date(); d.setDate(d.getDate() - 84);
  while (out.length < 34 && isoDay(d) < today()) {
    d.setDate(d.getDate() + 1);
    const dow = d.getDay();
    if (dow === 0 || dow === 6 || rnd() < 0.42) continue;
    const ds = isoDay(d);
    if (rnd() < 0.16) {
      const missed = rnd() < 0.2;
      out.push({ id: uid(), sample: true, kind: 'notrade', acct: 'backtest', date: ds, time: '', ...session(pick(['bull', 'bear', 'none']), !missed), followed: !missed, reasons: [pick(NOTRADE_REASONS)], missed, review: {}, notes: 'Sample entry.', images: [], mistakes: [], created: Date.now() });
      continue;
    }
    const dir = rnd() < 0.6 ? 'long' : 'short';
    const entry = 30000 + Math.round(rnd() * 900);
    const stopPts = 25 + Math.round(rnd() * 45);
    const followed = rnd() < 0.8;
    const roll = rnd();
    let R = roll < 0.46 ? -1 : roll < 0.54 ? 0 : roll < 0.84 ? 2 : 1 + rnd() * 2.4;
    if (!followed && R > 0) R = R * 0.4 - 0.6;
    const hh = rnd() < 0.25 ? 8 : rnd() < 0.8 ? 9 : 11;
    const mm = hh === 9 ? 31 + Math.floor(rnd() * 28) : Math.floor(rnd() * 59);
    const px = r => +(dir === 'long' ? entry + r * stopPts : entry - r * stopPts).toFixed(2);
    const runner = R > 2.2;   // took half off at 2R and let the rest run
    out.push({
      id: uid(), sample: true, kind: 'trade', acct: 'backtest', date: ds, time: `${pad2(hh)}:${pad2(mm)}`,
      instrument: 'US100.cash', dir, entryTf: pick(['5m', '5m', '15m', '3m']), ...session(dir === 'long' ? 'bull' : 'bear', R > 0, String(px(pick([1.4, 2.2, 2.6, 3.1, 3.8])))),
      entry, stop: dir === 'long' ? entry - stopPts : entry + stopPts, target: dir === 'long' ? entry + 2 * stopPts : entry - 2 * stopPts,
      exit: runner ? '' : px(R), exits: runner ? [{ pct: 50, price: px(2), why: 'Partial at target' }, { pct: 50, price: px(2 * R - 2), why: 'Trailed out' }] : [],
      stopMgmt: !followed && R < 0 ? 'widened' : runner ? 'trailed' : R === 0 ? 'be' : 'held',
      log: [{ kind: 'read', dir: dir === 'long' ? 'bull' : 'bear', text: 'London made the extreme and held away from it.' }, { kind: 'entry', dir: '', text: 'CISD on the pullback.' }],
      size: +(50 / stopPts).toFixed(2), riskUsd: 50, pnl: '', rOverride: '',
      followed, mistakes: followed ? [] : [pick(MISTAKES.slice(0, 6))], reasons: [], missed: false, review: {},
      notes: 'Sample entry.', images: [], created: Date.now(),
    });
  }
  return out;
}

// ───────────────────────── since the first trade ─────────────────────────
// a running clock from the moment the first real trade was logged. Sample entries only count in the demo sandbox.
function firstLogged() {
  const ts = S.sessions.filter(s => (DEMO || !s.sample) && (s.trades || []).length && s.created).map(s => s.created);
  return ts.length ? Math.min(...ts) : null;
}
function renderSince() {
  const el = $('#since');
  if (!el) return;
  const from = firstLogged();
  if (!from) { el.hidden = true; el.innerHTML = ''; return; }
  if (el.dataset.from !== String(from) || !el.firstChild) {
    el.dataset.from = from;
    el.innerHTML = `<div class="since-in"><span class="since-l">Trading seriously for</span><span class="since-t" role="timer" aria-live="off"></span><span class="since-d">since ${new Date(from).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}</span></div>`;
  }
  const s = Math.max(0, Math.floor((Date.now() - from) / 1000)), d = Math.floor(s / 86400);
  $('.since-t', el).innerHTML = `<b>${d}</b><i>d</i> <b>${pad2(Math.floor(s / 3600) % 24)}</b><i>h</i> <b>${pad2(Math.floor(s / 60) % 60)}</b><i>m</i> <b>${pad2(s % 60)}</b><i>s</i>`;
  el.hidden = false;
}
setInterval(() => { if (typeof S !== 'undefined' && S.sessions && S.settings) renderSince(); }, 1000);

// ───────────────────────── ticker ─────────────────────────
// a quiet line at the very top: today in the dashboard's scope, then the never-do list. Decorative loop copy is aria-hidden.
function renderTicker() {
  const el = $('#ticker');
  if (!el) return;
  if (S.settings.ticker === false || !S.sessions.length) { el.hidden = true; el.innerHTML = ''; return; }
  const list = filtered(), td = today(), st = stats(list);
  const now = stats(list.filter(t => t.date === td));
  const items = [
    `<b>Today</b> ${now.n ? `<span class="${cls(now.netR)}">${fmtR(now.netR)}</span> · ${plural(now.n, 'trade')}` : 'no closed trade yet'}`,
    `<b>Rules followed</b> ${fmtPct(st.adherence)}`,
    `<b>Net</b> <span class="${cls(st.netR)}">${fmtR(st.netR)}</span> · ${esc(scopeLabel())}`,
    ...(S.settings.donts || []).map(d => `<b class="neg">✕</b> ${esc(d.text)}`),
  ];
  const line = items.map(x => `<span class="tk-i">${x}</span>`).join('');
  const plain = items.map(x => x.replace(/<[^>]+>/g, '')).join(' · ');
  el.innerHTML = `<div class="tk-track" style="--dur:${Math.max(36, Math.round(plain.length * 0.35))}s"><span class="tk-run">${line}</span><span class="tk-run" aria-hidden="true">${line}</span></div>`;
  el.setAttribute('aria-label', plain);
  el.hidden = false;
}

// ───────────────────────── theme ─────────────────────────
const THEMES = ['system', 'light', 'dark'];
const THEME_ICON = { system: '◐', light: '☀', dark: '☾' };
function applyTheme(t) {
  if (t === 'system') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', t);
  const b = $('#theme');
  b.textContent = THEME_ICON[t];
  b.setAttribute('aria-label', `Theme: ${t}. Click to change.`);
  b.title = `Theme: ${t}`;
}
$('#theme').addEventListener('click', () => {
  const t = THEMES[(THEMES.indexOf(prefs.get('theme', 'system')) + 1) % THEMES.length];
  prefs.set('theme', t); applyTheme(t);
  if ((location.hash || '#dashboard').startsWith('#dashboard')) viewDashboard();
});

// ───────────────────────── router ─────────────────────────
async function route() {
  cleanup.forEach(fn => fn()); cleanup = [];
  galReset();
  releaseUrls();
  closeLightbox();
  const [view, id] = (location.hash.replace(/^#\/?/, '') || 'dashboard').split('/');
  $$('.nav a').forEach(a => { if (a.dataset.nav === view) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  if (view !== 'trades') {   // a day picked in the calendar only filters the Trades page until you leave it
    const tq = prefs.get('tq', {});
    if (tq.day) prefs.set('tq', { ...tq, day: '' });
  }
  if (view === 'trades') viewTrades();
  else if (view === 'new') await viewForm(null);
  else if (view === 'edit') await viewForm(id);
  else if (view === 'trade') await viewDetail(id);
  else if (view === 'settings') await viewSettings();
  else if (view === 'playbook') viewPlaybook();
  else if (view === 'outlook') await (id ? viewOutlookEntry(id) : viewOutlook());
  else if (view === 'import') viewImport();
  else if (view === 'review') viewReview(id === 'checkpoint' || id === 'month' ? id : 'week', location.hash.split('/')[2]);
  else viewDashboard();
  window.scrollTo(0, 0);
  renderTicker();
  renderSince();
  enterView();
}

document.addEventListener('keydown', e => {
  const lb = $('#lightbox');
  if (!lb.hidden) {
    if (e.key === 'Escape') { e.preventDefault(); closeLightbox(); }
    if (e.key === 'ArrowRight') { e.preventDefault(); stepShot(1); }
    if (e.key === 'ArrowLeft') { e.preventDefault(); stepShot(-1); }
    if (e.key === 'Tab') {   // keep focus inside the viewer
      const f = $$('button', lb).filter(b => !b.hidden), k = f.indexOf(document.activeElement);
      e.preventDefault();
      f[(k + (e.shiftKey ? -1 : 1) + f.length) % f.length].focus();
    }
    return;
  }
  const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName) || document.activeElement.isContentEditable;
  if (!typing && !e.metaKey && !e.ctrlKey && !e.altKey && e.key.toLowerCase() === 'n') { location.hash = '#new'; }
});

(async function init() {
  applyTheme(prefs.get('theme', 'system'));
  try {
    await loadAll();
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  } catch (e) {
    app.innerHTML = `<article class="card hero"><h1>Storage unavailable</h1><p>This browser blocked local storage (private window or blocked site data). The journal needs it to keep your entries.</p></article>`;
    return;
  }
  if (DEMO) {
    document.body.insertAdjacentHTML('afterbegin', '<div class="demo-bar" role="status">Demo mode · sample data only · this is a separate sandbox, your real journal is not loaded and nothing syncs.</div>');
    if (!S.sessions.length) await loadSample();
  }
  window.addEventListener('hashchange', route);
  route();
  Cloud.init().catch(e => console.error('Cloud init', e));
})();
