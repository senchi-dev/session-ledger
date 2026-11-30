'use strict';
/* Weekly report card: a 1080x1350 PNG in the Senchi brand (design D, approved 30/11/26).
   Drawn on a canvas from the week's live trades; numbers only. Needs app.js (stats, tradeR, rowsOf) and review.js (addDays). */

const RC = { bg: '#DBDBDB', panel: '#EBEBEB', ink: '#0A0A0A', mute: '#555555', soft: '#8A8A8A', rule: '#C4C4C4',
  green: '#4E7A48', up: '#7FAA78', red: '#B0302A', dash: '#A8A8A8' };
const RC_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
const rcNum = (r, d = 2) => (r > 0.004 ? '+' : r < -0.004 ? '−' : '') + Math.abs(r).toFixed(d);
const rcR = r => r == null ? '—' : rcNum(r) + 'R';
const rcMon = d => new Date(d + 'T12:00:00').toLocaleDateString('en-US', { month: 'short' });
const rcDay = d => +d.slice(8, 10);

function weekCardData(mon) {
  const fri = addDays(mon, 4), sun = addDays(mon, 6);
  let sess = S.sessions.filter(s => s.date >= mon && s.date <= sun && !s.sample);
  const live = sess.filter(s => s.acct === 'live');
  if (live.some(s => (s.trades || []).length)) sess = live;
  const rows = sess.flatMap(rowsOf), st = stats(rows);
  const rs = st.closed.map(tradeR);
  const wins = rs.filter(r => r > 0.1), losses = rs.filter(r => r < -0.1);
  const broken = t => t.followed === false || (t.broke || []).length > 0;
  const days = RC_DAYS.map((name, i) => {
    const date = addDays(mon, i), ds = sess.filter(s => s.date === date);
    const tr = st.closed.filter(t => t.date === date);
    return { name, logged: ds.length > 0, traded: tr.length > 0, r: tr.reduce((a, t) => a + tradeR(t), 0) };
  });
  let cum = 0; days.forEach(d => { cum += d.r; d.cum = cum; });
  const avg = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
  const label = rcMon(mon) === rcMon(fri) ? `${rcMon(mon)} ${rcDay(mon)} to ${rcDay(fri)}` : `${rcMon(mon)} ${rcDay(mon)} to ${rcMon(fri)} ${rcDay(fri)}`;
  return {
    label, n: st.n, netR: st.netR, winRate: st.n ? wins.length / st.n : null,
    w: wins.length, l: losses.length, be: st.n - wins.length - losses.length,
    kept: st.closed.filter(t => !broken(t)).length,
    best: rs.length ? Math.max(...rs) : null, worst: rs.length ? Math.min(...rs) : null,
    avgWin: avg(wins), avgLoss: avg(losses), days
  };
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

async function drawWeekCard(d) {
  await Promise.all(['500', '600', '700', '800'].map(w => document.fonts.load(`${w} 40px "Inter Tight"`)));
  const cv = document.createElement('canvas'); cv.width = 1080; cv.height = 1350;
  const c = cv.getContext('2d');
  c.fillStyle = RC.bg; c.fillRect(0, 0, 1080, 1350);
  const L = 80, W = 920;

  // header
  rcText(c, 'Weekly results', L, 122, 24, 600, RC.mute);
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
  rcText(c, rcR(d.netR), iL - 6, pY + 228, 168, 800, d.netR > 0.004 ? RC.green : d.netR < -0.004 ? RC.red : RC.ink, 'left', -0.055);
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
  const gap = 14, tw = (W - gap * 4) / 5, cx = i => L + i * (tw + gap) + tw / 2;
  const cY = pY + pH + 32, cH = 262;
  rcBox(c, L, cY, W, cH, 28, RC.panel, 0.07);
  rcText(c, 'Running total', L + 32, cY + 48, 22, 600, RC.mute);
  rcText(c, rcR(d.netR), L + W - 32, cY + 48, 22, 700, d.netR > 0.004 ? RC.green : d.netR < -0.004 ? RC.red : RC.ink, 'right');
  const vals = d.days.map(x => x.cum), hi = Math.max(0, ...vals), lo = Math.min(0, ...vals);
  const top = cY + 92, bot = cY + cH - 40, span = (hi - lo) || 1;
  const y = v => top + (hi - v) / span * (bot - top);
  c.save(); c.setLineDash([5, 7]); c.strokeStyle = '#B5B5B5'; c.lineWidth = 2;
  c.beginPath(); c.moveTo(L + 32, y(0)); c.lineTo(L + W - 32, y(0)); c.stroke(); c.restore();
  rcText(c, '0R', L + 40, y(0) - 8, 16, 600, RC.soft);
  const pts = d.days.map((x, i) => [cx(i), y(x.cum)]);
  c.beginPath(); c.moveTo(pts[0][0], y(0)); pts.forEach(p => c.lineTo(p[0], p[1])); c.lineTo(pts[4][0], y(0)); c.closePath();
  c.fillStyle = 'rgba(10,10,10,0.05)'; c.fill();
  c.beginPath(); pts.forEach((p, i) => i ? c.lineTo(p[0], p[1]) : c.moveTo(p[0], p[1]));
  c.strokeStyle = RC.ink; c.lineWidth = 4; c.lineJoin = 'round'; c.lineCap = 'round'; c.stroke();
  pts.forEach((p, i) => {
    const last = i === 4, dd = d.days[i];
    c.beginPath(); c.arc(p[0], p[1], last ? 10 : 8, 0, Math.PI * 2);
    if (last) { c.fillStyle = dd.cum >= 0 ? RC.green : RC.red; c.fill(); }
    else { c.fillStyle = RC.panel; c.fill(); c.lineWidth = 3; c.strokeStyle = dd.traded ? RC.ink : RC.soft; c.stroke(); }
    const above = i > 0 && dd.cum > d.days[i - 1].cum, ty = above ? p[1] - 18 : p[1] + 32;
    rcText(c, rcNum(dd.cum), last ? p[0] - 22 : p[0], Math.max(cY + 80, Math.min(cY + cH - 12, ty)), 18, 700,
      last ? (dd.cum >= 0 ? RC.green : RC.red) : dd.traded ? RC.ink : RC.soft, last ? 'right' : 'center');
  });

  // day tiles
  const tY = cY + cH + 32, tH = 140;
  d.days.forEach((x, i) => {
    const tx = L + i * (tw + gap);
    const win = x.traded && x.r > 0.1, loss = x.traded && x.r < -0.1;
    if (!x.traded) rcBox(c, tx, tY, tw, tH, 24, null, 0, RC.dash, true);
    else if (win) { rcBox(c, tx, tY, tw, tH, 24, RC.up, 0.12); rcBox(c, tx, tY, tw, tH, 24, null, 0, RC.ink); }
    else if (loss) rcBox(c, tx, tY, tw, tH, 24, RC.ink, 0.18);
    else rcBox(c, tx, tY, tw, tH, 24, RC.panel, 0.07);
    const lab = loss ? '#A8A8A8' : win ? '#1E2E1C' : RC.mute, val = loss ? RC.bg : !x.traded ? RC.soft : RC.ink;
    rcText(c, x.name, tx + 20, tY + 46, 22, 600, lab);
    rcText(c, x.traded ? rcNum(x.r) : x.logged ? '0' : '—', tx + 20, tY + 108, 38, 800, val, 'left', -0.03);
  });

  rcText(c, '@senchi.trades', L, 1350 - 72, 20, 500, RC.mute);
  return cv;
}

async function exportWeekCard(mon) {
  const d = weekCardData(mon);
  if (!d.n) { toast('No closed trade this week'); return; }
  const cv = await drawWeekCard(d);
  const blob = await new Promise(r => cv.toBlob(r, 'image/png'));
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = `senchi-week-${mon}.png`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  toast('Report card saved');
}
