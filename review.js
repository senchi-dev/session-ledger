'use strict';
/* Review: rule versions, the FTMO tracker, the weekly review and the checkpoint report.
   Everything here reads the same sessions and trade rows as the dashboard; nothing is stored apart
   from versions, weekly decisions and the last checkpoint, which live in settings (and so sync). */

// ───────────────────────── rule versions ─────────────────────────
// A version starts on a date; every session from that date on belongs to it, so results before and after a rule change stay apart.
const versions = () => {
  const v = (S.settings.versions || []).slice().sort((a, b) => a.from.localeCompare(b.from));
  return v.length ? v : [{ n: 1, from: '', change: 'Starting rules' }];
};
const versionOf = date => { let n = 1; for (const v of versions()) if (!v.from || (date || '') >= v.from) n = v.n; return n; };
const currentVersion = () => versions()[versions().length - 1];   // the latest recorded, possibly starting in the future
const activeVersion = () => versionOf(today());                    // the one today's sessions belong to
async function addVersion(change, from) {
  const list = S.settings.versions && S.settings.versions.length ? S.settings.versions : [{ n: 1, from: '', change: 'Starting rules' }];
  list.push({ n: Math.max(...list.map(v => v.n)) + 1, from, change: change.trim() });
  S.settings.versions = list;
  await saveSettings();
}
const nextDay = d => { const x = new Date(d + 'T12:00:00'); x.setDate(x.getDate() + 1); return isoDay(x); };

// ───────────────────────── margins ─────────────────────────
// ±2 standard errors: roughly the range the true value sits in
function meanRange(rs) {
  const n = rs.length;
  if (!n) return null;
  const m = rs.reduce((a, b) => a + b, 0) / n;
  const sd = n > 1 ? Math.sqrt(rs.reduce((a, r) => a + (r - m) ** 2, 0) / (n - 1)) : 0;
  const e = 2 * sd / Math.sqrt(n);
  return { n, m, lo: m - e, hi: m + e };
}
function rateRange(k, n) {
  if (!n) return null;
  const p = k / n, e = 2 * Math.sqrt(p * (1 - p) / n);
  return { n, p, lo: Math.max(0, p - e), hi: Math.min(1, p + e) };
}
const fmtRange = (r, f) => r ? `${f(r.lo)} to ${f(r.hi)}` : '—';

// ───────────────────────── FTMO tracker ─────────────────────────
const FTMO_PHASES = { challenge: ['Challenge', 10], verification: ['Verification', 5], funded: ['Funded', 0] };

// The FTMO figures start from a point taken from MetriX; every Live trade logged after that moment moves them.
// Starting point given on 8 Oct 2026, 10:45 New York. "Edit" on the dashboard card replaces it.
const FTMO_START = { at: '2026-10-08T10:45', balance: 10069.11, roomToday: 597.95, roomMax: 1069.11, days: null };

function etNow() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}
const ftmoDay = (date, time) => (time || '') >= '18:00' ? nextDay(date) : date;   // FTMO's day rolls over at 18:00 New York
const fmtEt = at => `${fmtDate(at.slice(0, 10)).replace(/ \d{4}$/, '')}, ${at.slice(11, 16)} ET`;

function ftmoState() {
  const f = S.settings.ftmo || {}, base = f.base || FTMO_START;
  const initial = num(f.initial) ?? 10000, baseDay = ftmoDay(base.at.slice(0, 10), base.at.slice(11, 16));
  // Live trades with a result, opened after the starting point (a trade with no time counts only from the next day)
  const after = S.trades.filter(t => t.kind === 'trade' && !t.sample && t.acct === 'live' && tradePnl(t) != null
    && (t.time ? `${t.date}T${t.time}` > base.at : t.date > base.at.slice(0, 10)))
    .map(t => ({ t, pnl: tradePnl(t), day: ftmoDay(t.date, t.time) }));
  const balance = base.balance + after.reduce((a, x) => a + x.pnl, 0);
  const now = etNow(), today = ftmoDay(now.slice(0, 10), now.slice(11, 16));
  // the daily floor is the balance at the start of the FTMO day minus 5%; on the starting day it is what MetriX showed
  const dailyFloor = today === baseDay
    ? base.balance - base.roomToday
    : base.balance + after.filter(x => x.day < today).reduce((a, x) => a + x.pnl, 0) - initial * 0.05;
  const maxFloor = base.balance - base.roomMax;
  const newDays = new Set(after.map(x => x.day).filter(d => d !== baseDay)).size;
  return { initial, base, after, balance, dailyFloor, maxFloor, days: base.days == null ? null : base.days + newDays, newDays };
}

function ftmoCard() {
  const f = S.settings.ftmo || {}, s = ftmoState(), [label, targetPct] = FTMO_PHASES[f.phase || 'challenge'];
  const bal = s.balance, target = s.initial * (1 + targetPct / 100);
  const prog = targetPct ? Math.max(0, Math.min(1, (bal - s.initial) / (target - s.initial))) : null;
  const usd = v => '$' + Math.round(v).toLocaleString('en-US');
  const roomDay = bal - s.dailyFloor, roomAll = bal - s.maxFloor;
  return `<article class="card ftmo">
    <div class="card-h"><h2>FTMO ${esc(label)}</h2><span class="ftmo-src"><span class="muted small">from MetriX at ${esc(fmtEt(s.base.at))}${s.after.length ? ` + ${plural(s.after.length, 'trade')} logged since` : ''}</span><button type="button" class="btn small" id="ftmo-edit">Edit</button></span></div>
    <div class="ftmo-form" id="ftmo-form" hidden>
      <label class="fld"><span>Balance ($)</span><input type="number" step="any" inputmode="decimal" id="mx-bal" value="${esc(+bal.toFixed(2))}"></label>
      <label class="fld"><span>Today’s permitted loss ($)</span><input type="number" step="any" inputmode="decimal" id="mx-day" value="${esc(+roomDay.toFixed(2))}"></label>
      <label class="fld"><span>Max permitted loss ($)</span><input type="number" step="any" inputmode="decimal" id="mx-max" value="${esc(+roomAll.toFixed(2))}"></label>
      <label class="fld"><span>Trading days</span><input type="number" step="1" inputmode="numeric" id="mx-days" value="${esc(s.days ?? '')}" placeholder="from MetriX"></label>
      <div class="ftmo-form-a"><button type="button" class="btn primary small" id="mx-save">Save as the new starting point</button><button type="button" class="btn ghost small" id="mx-cancel">Cancel</button></div>
      <p class="small muted">Copy the figures from FTMO MetriX. Live trades you log after this moment are added on top.</p>
    </div>
    <div class="ftmo-grid">
      <div><div class="k">Balance</div><div class="v mono ${cls(bal - s.initial)}">${usd(bal)}</div><div class="s">${fmtUsd(bal - s.initial)} since the start</div></div>
      ${targetPct ? `<div><div class="k">Profit target ${usd(target)}</div><div class="progress"><span style="width:${(prog * 100).toFixed(1)}%"></span></div><div class="s">${usd(Math.max(0, target - bal))} to go</div></div>` : ''}
      <div><div class="k">Room today</div><div class="v mono ${roomDay < s.initial * 0.02 ? 'neg' : ''}">${usd(roomDay)}</div><div class="s">before the daily floor at ${usd(s.dailyFloor)}</div></div>
      <div><div class="k">Room overall</div><div class="v mono ${roomAll < s.initial * 0.03 ? 'neg' : ''}">${usd(roomAll)}</div><div class="s">before the ${usd(s.maxFloor)} floor</div></div>
      <div><div class="k">Trading days</div><div class="v mono ${s.days >= 4 ? 'pos' : ''}">${s.days ?? (s.newDays ? '+' + s.newDays : '—')}</div><div class="s">${s.days == null ? 'add the MetriX count with Edit' : 'minimum 4'}</div></div>
    </div>
    <p class="small muted" style="margin:12px 0 0">Counts Live trades only, once their result is logged. An open position’s floating loss also counts toward FTMO’s limits.</p>
  </article>`;
}

function bindFtmo() {
  const edit = $('#ftmo-edit');
  if (!edit) return;
  const form = $('#ftmo-form');
  edit.addEventListener('click', () => { form.hidden = !form.hidden; if (!form.hidden) $('#mx-bal').select(); });
  $('#mx-cancel').addEventListener('click', () => { form.hidden = true; });
  $('#mx-save').addEventListener('click', async () => {
    const bal = num($('#mx-bal').value), day = num($('#mx-day').value), max = num($('#mx-max').value);
    if (bal == null || day == null || max == null) { toast('Fill in balance, today’s and max permitted loss'); return; }
    S.settings.ftmo = { ...(S.settings.ftmo || {}), base: { at: etNow(), balance: bal, roomToday: day, roomMax: max, days: num($('#mx-days').value) } };
    await saveSettings();
    toast('New FTMO starting point saved');
    route();
  });
}

// ───────────────────────── review page ─────────────────────────
const mondayOf = d => { const x = new Date(d + 'T12:00:00'); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return isoDay(x); };
const addDays = (d, n) => { const x = new Date(d + 'T12:00:00'); x.setDate(x.getDate() + n); return isoDay(x); };

function viewReview(tab, arg) {
  const body = tab === 'checkpoint' ? checkpointHTML(arg) : tab === 'month' ? monthHTML(arg) : weekHTML(arg);
  const SUB = { checkpoint: 'What your numbers say so far, and the one change to make.', month: 'The month in one page: results, weeks, mistakes and lessons.', week: 'The week in one page, and the one change for next week.' };
  app.innerHTML = `
  ${sampleBanner()}
  <header class="page-head">
    <div><h1>Review</h1><p class="sub">${SUB[tab]}</p></div>
    <div class="seg" role="group">${[['week', 'Week'], ['month', 'Month'], ['checkpoint', 'Checkpoint']].map(([k, l]) => `<a class="btn ${tab === k ? '' : 'ghost'}" href="#review/${k}">${l}</a>`).join('')}</div>
  </header>
  <div class="ed-sections">${body}</div>`;
  bindSampleBanner(() => viewReview(tab, arg));
  if (tab === 'checkpoint') bindCheckpoint(); else if (tab === 'month') bindMonth(); else bindWeek(arg);
}

// ── month
const ymOf = d => d.slice(0, 7);
const addMonths = (ym, n) => { const [y, m] = ym.split('-').map(Number), x = new Date(y, m - 1 + n, 1); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}`; };
function monthHTML(arg) {
  const ym = /^\d{4}-\d{2}$/.test(arg || '') ? arg : ymOf(today());
  const first = `${ym}-01`, last = monthEnd(ym);
  const sess = S.sessions.filter(s => s.date >= first && s.date <= last).sort((a, b) => a.date.localeCompare(b.date));
  const rows = sess.flatMap(rowsOf), st = stats(rows), rd = readStats(sess);
  const mistakes = groupBy(st.closed, t => t.mistakes || [], MISTAKES);
  const lessons = sess.filter(s => has(s.lesson));
  const name = new Date(first + 'T12:00:00').toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  const weeks = [];
  for (let mon = mondayOf(first); mon <= last; mon = addDays(mon, 7)) {
    const ws = sess.filter(s => s.date >= mon && s.date <= addDays(mon, 6));
    if (!ws.length) continue;
    const wst = stats(ws.flatMap(rowsOf));
    weeks.push({ mon, n: wst.n, netR: wst.netR, sessions: ws.length });
  }
  return `
  <div class="week-nav"><a class="icon-btn" href="#review/month/${addMonths(ym, -1)}" aria-label="Previous month">‹</a>
    <h2>${name}</h2><a class="icon-btn" href="#review/month/${addMonths(ym, 1)}" aria-label="Next month">›</a>
    ${sess.length ? `<button class="btn ghost" id="mo-card" type="button" data-ym="${ym}" style="margin-left:auto">Report card</button>` : ''}</div>
  ${!sess.length ? '<article class="card"><p class="empty" style="margin:0">No session logged this month.</p></article>' : `
  <section class="stats" aria-label="This month"><div class="stats-sub c4">
    ${stat('Net result', fmtR(st.netR), cls(st.netR), st.pnl != null ? `<span class="${cls(st.pnl)}">${fmtUsd(st.pnl)}</span>` : '')}
    ${stat('Trades', String(st.n), '', `${st.wins}W · ${st.losses}L · ${st.be}BE`)}
    ${stat('Bias right', fmtPct(rd.bias), rd.bias == null ? '' : rd.bias >= .5 ? 'pos' : 'neg', plural(rd.graded.length, 'graded session'))}
    ${stat('Rules followed', fmtPct(rd.plan), rd.plan == null ? '' : rd.plan >= .9 ? 'pos' : 'neg', 'sessions')}
  </div></section>
  <section class="row">
    <article class="card">
      <h2 style="margin-bottom:12px">Weeks</h2>
      <ul class="week-days">${weeks.map(w => `<li><a href="#review/week/${w.mon}"><span class="mono muted">${fmtDate(w.mon).replace(/ \d{4}$/, '')} – ${fmtDate(addDays(w.mon, 4)).replace(/ \d{4}$/, '')}</span>
        <span class="muted">${plural(w.sessions, 'session')}</span>
        <span class="mono ${cls(w.netR)}">${w.n ? fmtR(w.netR) + ` <span class="muted">· ${plural(w.n, 'trade')}</span>` : '<span class="muted">no trade</span>'}</span></a></li>`).join('')}</ul>
    </article>
    <article class="card">${bars('Mistakes this month', mistakes, 'net R per tag')}</article>
  </section>
  ${lessons.length ? `<section class="row"><article class="card">
    <h2 style="margin-bottom:12px">Lessons</h2>
    <ul class="plain">${lessons.map(s => `<li><span class="mono muted">${fmtDate(s.date).replace(/ \d{4}$/, '')}</span> <q class="lesson">${esc(s.lesson)}</q></li>`).join('')}</ul>
  </article></section>` : ''}`}`;
}
function bindMonth() {
  const card = $('#mo-card');
  if (card) card.addEventListener('click', async () => { card.disabled = true; try { await exportMonthCard(card.dataset.ym); } finally { card.disabled = false; } });
}

// ── week
function weekHTML(arg) {
  const mon = mondayOf(arg || today()), sun = addDays(mon, 6);
  const sess = S.sessions.filter(s => s.date >= mon && s.date <= sun).sort((a, b) => a.date.localeCompare(b.date));
  const rows = sess.flatMap(rowsOf), st = stats(rows), rd = readStats(sess);
  const mistakes = groupBy(st.closed, t => t.mistakes || [], MISTAKES);
  const fails = sess.flatMap(s => (s.log || []).filter(x => x.kind === 'inval' && has(x.text)).map(x => ({ s, text: x.text })));
  const lessons = sess.filter(s => has(s.lesson));
  const notes = S.settings.weekly || {}, prev = notes[addDays(mon, -7)], mine = notes[mon] || {};
  return `
  <div class="week-nav"><a class="icon-btn" href="#review/week/${addDays(mon, -7)}" aria-label="Previous week">‹</a>
    <h2>${fmtDate(mon)} – ${fmtDate(sun)}</h2><a class="icon-btn" href="#review/week/${addDays(mon, 7)}" aria-label="Next week">›</a>
    ${sess.length ? `<button class="btn ghost" id="wk-card" type="button" data-mon="${mon}" style="margin-left:auto">Report card</button>` : ''}</div>
  ${!sess.length ? '<article class="card"><p class="empty" style="margin:0">No session logged this week.</p></article>' : `
  <section class="stats" aria-label="This week"><div class="stats-sub c4">
    ${stat('Net result', fmtR(st.netR), cls(st.netR), st.pnl != null ? `<span class="${cls(st.pnl)}">${fmtUsd(st.pnl)}</span>` : '')}
    ${stat('Trades', String(st.n), '', `${st.wins}W · ${st.losses}L · ${st.be}BE`)}
    ${stat('Bias right', fmtPct(rd.bias), rd.bias == null ? '' : rd.bias >= .5 ? 'pos' : 'neg', plural(rd.graded.length, 'graded session'))}
    ${stat('Rules followed', fmtPct(rd.plan), rd.plan == null ? '' : rd.plan >= .9 ? 'pos' : 'neg', 'sessions')}
  </div></section>
  <section class="row">
    <article class="card">
      <h2 style="margin-bottom:12px">Sessions</h2>
      <ul class="week-days">${sess.map(s => { const tr = rowsOf(s).filter(t => t.kind === 'trade'), rs = tr.map(tradeR).filter(r => r != null), net = rs.reduce((a, b) => a + b, 0);
        return `<li><a href="#trade/${s.id}"><span class="mono muted">${weekday(s.date)} ${fmtDate(s.date).replace(/ \d{4}$/, '')}</span>
          <span>${s.bias ? `<span class="${s.bias === 'bull' ? 'pos' : s.bias === 'bear' ? 'neg' : ''}">${esc(BIAS[s.bias])}</span>` : '<span class="muted">no read</span>'}${s.biasOk ? ` ${s.biasOk === 'right' ? '<span class="pos">✓</span>' : '<span class="neg">✗</span>'}` : ''}${sessFollowed(s) === false ? ' ' + tag('rules broken', 'bad') : ''}</span>
          <span class="mono ${cls(net)}">${tr.length ? (rs.length ? fmtR(net) : 'open') + ` <span class="muted">· ${plural(tr.length, 'trade')}</span>` : '<span class="muted">no trade</span>'}</span></a></li>`; }).join('')}</ul>
    </article>
    <article class="card">${bars('Mistakes this week', mistakes, 'net R per tag')}</article>
  </section>
  <section class="row">
    <article class="card">
      <h2 style="margin-bottom:12px">What failed</h2>
      ${fails.length ? `<ul class="plain">${fails.map(x => `<li><span class="mono muted">${weekday(x.s.date)}</span> ${esc(x.text)}</li>`).join('')}</ul>` : '<p class="empty" style="margin:0">No invalidation logged in the timelines this week.</p>'}
      ${lessons.length ? `<div class="rule-gap"></div><p class="sub-h">Lessons</p><ul class="plain">${lessons.map(s => `<li><span class="mono muted">${weekday(s.date)}</span> <q class="lesson">${esc(s.lesson)}</q></li>`).join('')}</ul>` : ''}
    </article>
    <article class="card">
      <h2 style="margin-bottom:12px">One change for next week</h2>
      ${prev && has(prev.change) ? `<p class="small muted" style="margin:0 0 10px">Last week you chose: <q class="lesson">${esc(prev.change)}</q></p>` : ''}
      <textarea id="wk-change" rows="3" placeholder="The single thing you’ll do differently next week">${esc(mine.change || '')}</textarea>
      <div class="set-actions"><button type="button" class="btn" id="wk-rule" ${has(mine.change) ? '' : 'disabled'}>Make it a rule change from ${fmtDate(addDays(mon, 7))}</button></div>
      <p class="small muted" style="margin:10px 0 0">A rule change starts a new version, so the dashboard and checkpoint can compare before and after.</p>
    </article>
  </section>`}`;
}
function bindWeek(arg) {
  const card = $('#wk-card');
  if (card) card.addEventListener('click', async () => { card.disabled = true; try { await exportWeekCard(card.dataset.mon); } finally { card.disabled = false; } });
  const ta = $('#wk-change');
  if (!ta) return;
  const mon = mondayOf(arg || today());
  const save = debounce(async () => { S.settings.weekly = { ...(S.settings.weekly || {}), [mon]: { change: ta.value } }; await saveSettings(); }, 500);
  ta.addEventListener('input', () => { $('#wk-rule').disabled = !has(ta.value); save(); });
  $('#wk-rule').addEventListener('click', async () => {
    await addVersion(ta.value, addDays(mon, 7));
    toast(`Version ${currentVersion().n} starts ${fmtDate(addDays(mon, 7))}`);
  });
}

// ── checkpoint
function checkpointHTML(arg) {
  const vs = versions(), ver = +(arg || activeVersion());
  const sess = S.sessions.filter(s => versionOf(s.date) === ver && (F.acct === 'all' || s.acct === F.acct));
  const rows = sess.flatMap(rowsOf), st = stats(rows), rd = readStats(sess);
  const rs = st.closed.map(tradeR), all = meanRange(rs);
  const fol = meanRange(st.closed.filter(t => t.followed === true).map(tradeR)), brk = meanRange(st.closed.filter(t => t.followed === false).map(tradeR));
  const graded = rd.graded.length;
  const reads = [
    ['Bias', rateRange(rd.graded.filter(s => s.biasOk === 'right').length, graded)],
    ['Profile', rateRange(rd.called.filter(s => s.profile === s.actual).length, rd.called.length)],
    ['Draw', rateRange(sess.filter(s => !NO_FRAME(s) && s.drawHit === 'yes').length, sess.filter(s => !NO_FRAME(s) && (s.drawHit === 'yes' || s.drawHit === 'no')).length)],
  ];
  const weakest = reads.filter(([, r]) => r && r.n >= 10).sort((a, b) => a[1].p - b[1].p)[0];
  const leaks = groupBy(st.closed, t => t.mistakes || [], MISTAKES).filter(g => g.netR < 0).sort((a, b) => a.netR - b.netR).slice(0, 3);
  const dims = [
    ['Profile', t => t.profile, PROFILE_ORDER, profLabel], ['Entry time', timeBucket, BUCKETS], ['Entry timeframe', t => t.entryTf, ENTRY_TF],
    ['Stop handling', t => t.stopMgmt, Object.keys(STOP_MGMT), k => STOP_MGMT[k]], ['Room at entry', t => { const r = roomR(t); return r == null ? null : r >= 2 ? ROOM[0] : ROOM[1]; }, ROOM],
    ['Yesterday', t => t.prevType, Object.keys(PREV_TYPE), k => PREV_TYPE[k]], ['Read', readRel, READ_REL], ['Weekday', t => weekday(t.date), ['Mon', 'Tue', 'Wed', 'Thu', 'Fri']],
  ];
  const splits = dims.flatMap(([d, fn, order, lab]) => groupBy(st.closed, fn, order, lab).filter(g => g.n >= 10).map(g => ({ ...g, d, exp: g.netR / g.n })));
  splits.sort((a, b) => b.exp - a.exp);
  const best = splits.slice(0, 2), worst = splits.length > 2 ? splits.slice(-2).reverse() : [];
  const signs = sess.flatMap(s => (s.log || []).filter(x => x.kind === 'inval' && has(x.text)).map(x => x.text)).concat(sess.filter(s => s.biasOk === 'wrong' && has(s.lesson)).map(s => s.lesson));
  const done = (S.settings.checkpoints || {})[ver];

  const verdict = !all || all.n < 100 ? ['muted', `Too early: ${all ? all.n : 0} of 100 trades for a rough read (about 200 to pin it within ±0.2R). Trust the range, not the average.`]
    : all.lo > 0 ? ['pos', 'Positive so far: even the low end of the range is above zero.']
    : all.hi < 0 ? ['neg', 'Losing as traded: even the high end of the range is below zero.']
    : ['muted', 'Not distinguishable from zero yet. Keep collecting before changing the system itself.'];
  const discipline = fol && brk && fol.n >= 5 && brk.n >= 3
    ? (fol.m > 0 && brk.m < fol.m ? 'Followed trades do better than broken ones: the rules work, keeping them is the job.' : fol.m <= 0 ? 'Even trades that followed the rules lose: the read or the rules need work, not only discipline.' : 'Broken-rule trades did as well as followed ones in this sample. Treat it as luck, not permission.')
    : 'Not enough followed and broken trades to compare yet.';

  return `
  <div class="cp-bar">
    <div class="filters">${seg('acct', [['all', 'All'], ['backtest', 'Backtest'], ['demo', 'Demo'], ['live', 'Live']], F.acct)}
      ${vs.length > 1 ? `<select class="sel" id="cp-ver" aria-label="Rule version">${vs.map(v => `<option value="${v.n}" ${v.n === ver ? 'selected' : ''}>Version ${v.n}${v.from ? ' · from ' + fmtDate(v.from) : ''}</option>`).join('')}</select>` : ''}</div>
    <p class="small muted">${plural(sess.length, 'session')} · ${plural(st.n, 'closed trade')} in version ${ver}${done ? ` · last checkpoint at ${plural(done.sessions, 'session')}` : ''}</p>
  </div>
  <section class="row">
    <article class="card">
      <h2 style="margin-bottom:6px">Does the system make money?</h2>
      <div class="test-big mono ${cls(all && all.m)}">${all ? fmtR(all.m) : '—'}<span class="small muted"> per trade</span></div>
      <p class="small muted" style="margin:0 0 10px">Likely range: ${fmtRange(all, v => fmtR(v))} over ${all ? plural(all.n, 'trade') : '0 trades'}</p>
      <p class="status ${verdict[0]}">${verdict[1]}</p>
    </article>
    <article class="card">
      <h2 style="margin-bottom:12px">System or discipline?</h2>
      <dl class="kv">
        <div><dt>Rules followed</dt><dd class="${cls(fol && fol.m)}">${fol ? fmtR(fol.m) + ' · ' + fol.n : '—'}</dd></div>
        <div><dt>Rules broken</dt><dd class="${cls(brk && brk.m)}">${brk ? fmtR(brk.m) + ' · ' + brk.n : '—'}</dd></div>
      </dl>
      <p class="status">${discipline}</p>
    </article>
  </section>
  <section class="row">
    <article class="card">
      <h2 style="margin-bottom:12px">Which part of the read is weakest?</h2>
      <dl class="kv">${reads.map(([k, r]) => `<div><dt>${k} right</dt><dd class="${r && r.n >= 10 ? (r.p >= .5 ? 'pos' : 'neg') : ''}">${r ? fmtPct(r.p) : '—'} <span class="muted small">${r ? `${fmtPct(r.lo)}–${fmtPct(r.hi)} · ${r.n}` : ''}</span></dd></div>`).join('')}</dl>
      <p class="status">${weakest ? `Weakest: <b>${weakest[0].toLowerCase()}</b>. ${weakest[0] === 'Bias' ? 'Direction is the problem; profiles and entries can’t fix that.' : weakest[0] === 'Profile' ? 'Direction is fine more often than timing: the profile call is where days go wrong.' : 'Direction holds but targets are too far: aim at nearer draws.'}` : 'Each part needs 10 graded sessions before comparing.'}</p>
    </article>
    <article class="card">
      <h2 style="margin-bottom:12px">What costs the most R?</h2>
      ${leaks.length ? `<ul class="plain">${leaks.map(g => `<li>${tag(g.label, 'bad')} <span class="mono neg">${fmtR(g.netR, 1)}</span> <span class="muted small">over ${plural(g.n, 'trade')}</span></li>`).join('')}</ul>` : '<p class="empty" style="margin:0">No mistake has cost R in this version.</p>'}
    </article>
  </section>
  <section class="row">
    <article class="card">
      <h2 style="margin-bottom:12px">Where it works, where it doesn’t</h2>
      ${splits.length ? `<ul class="plain">${best.map(g => `<li><span class="pos">▲</span> ${esc(g.d)}: <b>${esc(g.label)}</b> <span class="mono pos">${fmtR(g.exp)}</span> <span class="muted small">per trade · ${g.n}</span></li>`).join('')}
        ${worst.map(g => `<li><span class="neg">▼</span> ${esc(g.d)}: <b>${esc(g.label)}</b> <span class="mono ${cls(g.exp)}">${fmtR(g.exp)}</span> <span class="muted small">per trade · ${g.n}</span></li>`).join('')}</ul>
        <p class="small muted" style="margin:10px 0 0">Hypotheses to check on the next batch, not conclusions.</p>` : '<p class="empty" style="margin:0">Groups need 10 trades each before they’re compared.</p>'}
    </article>
    <article class="card">
      <h2 style="margin-bottom:12px">Failure signs and lessons</h2>
      ${signs.length ? `<ul class="plain">${signs.slice(-8).reverse().map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : '<p class="empty" style="margin:0">Invalidations from the timelines and lessons from wrong days appear here.</p>'}
    </article>
  </section>
  <section class="row one">
    <article class="card">
      <h2 style="margin-bottom:12px">The one change</h2>
      <textarea id="cp-change" rows="2" placeholder="One rule to add, remove or change. Only one."></textarea>
      <div class="set-actions">
        <button type="button" class="btn primary" id="cp-rule" disabled>Start version ${Math.max(...vs.map(v => v.n)) + 1} from ${fmtDate(nextDay(today()))}</button>
        <button type="button" class="btn" id="cp-done">${done ? 'Mark reviewed again' : 'Mark this checkpoint as reviewed'}</button>
      </div>
      <p class="small muted" style="margin:10px 0 0">No change is a valid answer when the sample is still small.</p>
    </article>
  </section>`;
}
function bindCheckpoint() {
  $$('.cp-bar [data-seg="acct"] button').forEach(b => b.addEventListener('click', () => { F.acct = b.dataset.v; prefs.set('filters', F); route(); }));
  const vs = $('#cp-ver');
  if (vs) vs.addEventListener('change', () => { location.hash = '#review/checkpoint/' + vs.value; });
  const ta = $('#cp-change'), go = $('#cp-rule');
  ta.addEventListener('input', () => { go.disabled = !has(ta.value); });
  go.addEventListener('click', async () => { await addVersion(ta.value, nextDay(today())); toast(`Version ${currentVersion().n} starts ${fmtDate(nextDay(today()))}`); route(); });
  $('#cp-done').addEventListener('click', async () => {
    const v = versionOf(today());
    S.settings.checkpoints = { ...(S.settings.checkpoints || {}), [v]: { sessions: S.sessions.filter(s => versionOf(s.date) === v && !s.sample).length, at: today() } };
    await saveSettings(); toast('Checkpoint marked as reviewed'); route();
  });
}

// Dashboard banner: a checkpoint is due every 20 sessions of the current version
function checkpointDue() {
  const v = activeVersion(), n = S.sessions.filter(s => versionOf(s.date) === v && !s.sample).length;
  const last = ((S.settings.checkpoints || {})[v] || {}).sessions || 0;
  return n >= 20 && n - last >= 20 ? n : 0;
}
