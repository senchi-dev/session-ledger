'use strict';
/* Report cards: 1080x1350 PNGs in the Senchi brand (design D, approved 30/11/26), weekly and monthly.
   Drawn on a canvas from the period's live trades; numbers only. Needs app.js (stats, tradeR, rowsOf) and review.js (addDays, mondayOf). */

const RC = { bg: '#DBDBDB', panel: '#EBEBEB', ink: '#0A0A0A', mute: '#555555', soft: '#8A8A8A', rule: '#C4C4C4',
  green: '#4E7A48', up: '#7FAA78', red: '#B0302A', dash: '#A8A8A8' };
const RC_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
const rcNum = (r, d = 2) => (r > 0.004 ? '+' : r < -0.004 ? '−' : '') + Math.abs(r).toFixed(d);
const rcR = r => r == null ? '—' : rcNum(r) + 'R';
const rcMon = d => new Date(d + 'T12:00:00').toLocaleDateString('en-US', { month: 'short' });
const rcDay = d => +d.slice(8, 10);
const rcSpan = (a, b) => a === b ? `${rcMon(a)} ${rcDay(a)}` : rcMon(a) === rcMon(b) ? `${rcMon(a)} ${rcDay(a)} to ${rcDay(b)}` : `${rcMon(a)} ${rcDay(a)} to ${rcMon(b)} ${rcDay(b)}`;
const monthEnd = ym => { const [y, m] = ym.split('-').map(Number); return `${ym}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`; };

// the period's sessions: live only when live trades exist, never the sample data
function rcSessions(from, to) {
  const sess = S.sessions.filter(s => s.date >= from && s.date <= to && !s.sample);
  const live = sess.filter(s => s.acct === 'live');
  return live.some(s => (s.trades || []).length) ? live : sess;
}
function rcSummary(sess) {
  const st = stats(sess.flatMap(rowsOf)), rs = st.closed.map(tradeR);
  const wins = rs.filter(r => r > 0.1), losses = rs.filter(r => r < -0.1);
  const avg = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
  const broken = t => t.followed === false || (t.broke || []).length > 0;
  return { st, n: st.n, netR: st.netR, winRate: st.n ? wins.length / st.n : null,
    w: wins.length, l: losses.length, be: st.n - wins.length - losses.length,
    kept: st.closed.filter(t => !broken(t)).length,
    best: rs.length ? Math.max(...rs) : null, worst: rs.length ? Math.min(...rs) : null,
    avgWin: avg(wins), avgLoss: avg(losses) };
}

function weekCardData(mon) {
  const fri = addDays(mon, 4), sess = rcSessions(mon, addDays(mon, 6)), d = rcSummary(sess);
  const tiles = RC_DAYS.map((name, i) => {
    const date = addDays(mon, i), tr = d.st.closed.filter(t => t.date === date);
    return { name, logged: sess.some(s => s.date === date), traded: tr.length > 0, r: tr.reduce((a, t) => a + tradeR(t), 0) };
  });
  let cum = 0;
  const curve = tiles.map((x, i) => { cum += x.r; return { v: cum, at: i, muted: !x.traded }; });
  return { ...d, kind: 'Weekly results', label: rcSpan(mon, fri), tiles, curve, aligned: true, file: `senchi-week-${mon}.png` };
}

function monthCardData(ym) {
  const first = `${ym}-01`, last = monthEnd(ym), sess = rcSessions(first, last), d = rcSummary(sess);
  const tiles = [];
  for (let mon = mondayOf(first); mon <= last; mon = addDays(mon, 7)) {
    const a = mon < first ? first : mon, fri = addDays(mon, 4), b = fri > last ? last : fri;
    if (a > b) continue;                                   // a week whose weekdays all fall outside the month
    const tr = d.st.closed.filter(t => t.date >= a && t.date <= b);
    tiles.push({ name: `Wk ${tiles.length + 1}`, sub: rcSpan(a, b).replace(/^[A-Z][a-z]{2} /, ''), logged: sess.some(s => s.date >= a && s.date <= b),
      traded: tr.length > 0, r: tr.reduce((x, t) => x + tradeR(t), 0) });
  }
  let cum = 0;
  const curve = [{ v: 0, at: 0, muted: true }, ...d.st.closed.map((t, i) => { cum += tradeR(t); return { v: cum, at: i + 1 }; })];
  const name = new Date(first + 'T12:00:00').toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  return { ...d, kind: 'Monthly results', label: name, tiles, curve, aligned: false, file: `senchi-month-${ym}.png` };
}

function rcText(c, txt, x, y, size, weight, color, align = 'left', track = 0) {
  c.font = `${weight} ${size}px "Inter Tight", Inter, sans-serif`;
  c.fillStyle = color; c.textAlign = align; c.textBaseline = 'alphabetic';
  if ('letterSpacing' in c) c.letterSpacing = `${track * size}px`;
  c.fillText(txt, x, y);
  if ('letterSpacing' in c) c.letterSpacing = '0px';
}
function rcBox(c, x, y, w, h, r, fill, shadow, stroke, dashed) {
  c.save();
  if (shadow) { c.shadowColor = `rgba(0,0,0,${shadow})`; c.shadowBlur = 40; c.shadowOffsetY = 12; }
  c.beginPath(); c.roundRect(x, y, w, h, r);
  if (fill) { c.fillStyle = fill; c.fill(); }
  c.restore();
  if (stroke) { c.save(); c.beginPath(); c.roundRect(x + 1, y + 1, w - 2, h - 2, r); c.lineWidth = 2; c.strokeStyle = stroke; if (dashed) c.setLineDash([7, 6]); c.stroke(); c.restore(); }
}
const rcTone = v => v > 0.004 ? RC.green : v < -0.004 ? RC.red : RC.ink;

async function drawCard(d) {
  await Promise.all(['500', '600', '700', '800'].map(w => document.fonts.load(`${w} 40px "Inter Tight"`)));
  const cv = document.createElement('canvas'); cv.width = 1080; cv.height = 1350;
  const c = cv.getContext('2d');
  c.fillStyle = RC.bg; c.fillRect(0, 0, 1080, 1350);
  const L = 80, W = 920;

  // header
  rcText(c, d.kind, L, 122, 24, 600, RC.mute);
  rcText(c, d.label, L, 172, 40, 700, RC.ink, 'left', -0.02);
  c.font = '800 30px "Inter Tight", sans-serif'; if ('letterSpacing' in c) c.letterSpacing = '-0.6px';
  const wm = c.measureText('senchi.').width; if ('letterSpacing' in c) c.letterSpacing = '0px';
  const discX = 1000 - wm - 12 - 28;
  c.save(); c.shadowColor = 'rgba(0,0,0,0.22)'; c.shadowBlur = 20; c.shadowOffsetY = 10;
  c.beginPath(); c.arc(discX, 140, 28, 0, Math.PI * 2); c.fillStyle = RC.ink; c.fill(); c.restore();
  rcText(c, 's.', discX, 150, 28, 800, RC.bg, 'center');
  rcText(c, 'senchi.', 1000, 151, 30, 800, RC.ink, 'right', -0.02);

  // main panel
  const pY = 228, pH = 520;
  rcBox(c, L, pY, W, pH, 36, RC.panel, 0.10);
  const iL = L + 56;
  rcText(c, 'Net', iL, pY + 78, 24, 600, RC.mute);
  rcText(c, rcR(d.netR), iL - 6, pY + 228, 168, 800, rcTone(d.netR), 'left', -0.055);
  c.fillStyle = RC.rule; c.fillRect(iL, pY + 276, W - 112, 1);
  const col = (W - 112) / 4;
  const cell = (i, y, lab, val, size, color) => { rcText(c, lab, iL + i * col, y, 22, 600, RC.mute); rcText(c, val, iL + i * col, y + size + 8, size, 800, color, 'left', -0.03); };
  cell(0, pY + 330, 'Trades', String(d.n), 56, RC.ink);
  cell(1, pY + 330, 'Win rate', d.winRate == null ? '—' : Math.round(d.winRate * 100) + '%', 56, RC.ink);
  cell(2, pY + 330, 'W / L / BE', `${d.w} / ${d.l} / ${d.be}`, 56, RC.ink);
  cell(3, pY + 330, 'Rules kept', `${d.kept} / ${d.n}`, 56, RC.ink);
  cell(0, pY + 442, 'Best', rcR(d.best), 44, d.best > 0.004 ? RC.green : RC.ink);
  cell(1, pY + 442, 'Worst', rcR(d.worst), 44, d.worst < -0.004 ? RC.red : RC.ink);
  cell(2, pY + 442, 'Avg win', rcR(d.avgWin), 44, RC.ink);
  cell(3, pY + 442, 'Avg loss', rcR(d.avgLoss), 44, RC.ink);

  // running total
  const gap = 14, nt = d.tiles.length, tw = (W - gap * (nt - 1)) / nt;
  const cY = pY + pH + 32, cH = 262;
  rcBox(c, L, cY, W, cH, 28, RC.panel, 0.07);
  rcText(c, 'Running total', L + 32, cY + 48, 22, 600, RC.mute);
  rcText(c, rcR(d.netR), L + W - 32, cY + 48, 22, 700, rcTone(d.netR), 'right');
  const vals = d.curve.map(p => p.v), hi = Math.max(0, ...vals), lo = Math.min(0, ...vals);
  const top = cY + 92, bot = cY + cH - 40, span = (hi - lo) || 1;
  const y = v => top + (hi - v) / span * (bot - top);
  const lastAt = d.curve[d.curve.length - 1].at || 1;
  const x = p => d.aligned ? L + p.at * (tw + gap) + tw / 2 : L + 72 + p.at / lastAt * (W - 144);
  c.save(); c.setLineDash([5, 7]); c.strokeStyle = '#B5B5B5'; c.lineWidth = 2;
  c.beginPath(); c.moveTo(L + 32, y(0)); c.lineTo(L + W - 32, y(0)); c.stroke(); c.restore();
  rcText(c, '0R', L + 40, y(0) - 8, 16, 600, RC.soft);
  const pts = d.curve.map(p => [x(p), y(p.v)]), last = pts.length - 1;
  c.beginPath(); c.moveTo(pts[0][0], y(0)); pts.forEach(p => c.lineTo(p[0], p[1])); c.lineTo(pts[last][0], y(0)); c.closePath();
  c.fillStyle = 'rgba(10,10,10,0.05)'; c.fill();
  c.beginPath(); pts.forEach((p, i) => i ? c.lineTo(p[0], p[1]) : c.moveTo(p[0], p[1]));
  c.strokeStyle = RC.ink; c.lineWidth = 4; c.lineJoin = 'round'; c.lineCap = 'round'; c.stroke();
  const many = pts.length > 8;   // a month: dots small, labels only on the low and the close
  const lowI = vals.indexOf(Math.min(...vals));
  pts.forEach((p, i) => {
    const isLast = i === last, pt = d.curve[i];
    c.beginPath(); c.arc(p[0], p[1], isLast ? 10 : many ? 5 : 8, 0, Math.PI * 2);
    if (isLast) { c.fillStyle = pt.v >= 0 ? RC.green : RC.red; c.fill(); }
    else { c.fillStyle = RC.panel; c.fill(); c.lineWidth = many ? 2.5 : 3; c.strokeStyle = pt.muted ? RC.soft : RC.ink; c.stroke(); }
    if (many && !isLast && !(i === lowI && pt.v < -0.004)) return;
    const above = i > 0 && pt.v > d.curve[i - 1].v, ty = above ? p[1] - 18 : p[1] + 32;
    rcText(c, rcNum(pt.v), isLast ? p[0] - 22 : p[0], Math.max(cY + 80, Math.min(cY + cH - 12, ty)), 18, 700,
      isLast ? (pt.v >= 0 ? RC.green : RC.red) : pt.muted ? RC.soft : RC.ink, isLast ? 'right' : 'center');
  });

  // tiles: days of the week, or weeks of the month
  const tY = cY + cH + 32, tH = 140;
  d.tiles.forEach((t, i) => {
    const tx = L + i * (tw + gap);
    const win = t.traded && t.r > 0.1, loss = t.traded && t.r < -0.1;
    if (!t.traded) rcBox(c, tx, tY, tw, tH, 24, null, 0, RC.dash, true);
    else if (win) { rcBox(c, tx, tY, tw, tH, 24, RC.up, 0.12); rcBox(c, tx, tY, tw, tH, 24, null, 0, RC.ink); }
    else if (loss) rcBox(c, tx, tY, tw, tH, 24, RC.ink, 0.18);
    else rcBox(c, tx, tY, tw, tH, 24, RC.panel, 0.07);
    const lab = loss ? '#A8A8A8' : win ? '#1E2E1C' : RC.mute, val = loss ? RC.bg : !t.traded ? RC.soft : RC.ink;
    rcText(c, t.name, tx + 20, tY + 46, 22, 600, lab);
    if (t.sub) rcText(c, t.sub, tx + tw - 18, tY + 46, 16, 500, lab, 'right');
    rcText(c, t.traded ? rcNum(t.r) : t.logged ? '0' : '—', tx + 20, tY + 108, 38, 800, val, 'left', -0.03);
  });

  rcText(c, '@senchi.trades', L, 1350 - 72, 20, 500, RC.mute);
  return cv;
}

async function exportCard(d) {
  if (!d.n) { toast('No closed trade in this period'); return; }
  const cv = await drawCard(d);
  const blob = await new Promise(r => cv.toBlob(r, 'image/png'));
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = d.file;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  toast('Report card saved');
}
const exportWeekCard = mon => exportCard(weekCardData(mon));
const exportMonthCard = ym => exportCard(monthCardData(ym));
