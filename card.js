'use strict';
/* Trade card: one trade drawn as a 1080×1350 senchi. image, to download, copy or share.
   Dollar amounts stay off unless ticked, and backtest or demo trades are always labelled. */

const CARD = { W: 1080, H: 1350, M: 72 };
const CARD_THEMES = {
  light: { bg: '#DBDBDB', panel: '#E7E7E7', ink: '#0A0A0A', muted: '#575757', rule: '#B9B9B9', pos: '#4E7A48', neg: '#B0302A' },
  dark: { bg: '#0A0A0A', panel: '#161616', ink: '#DBDBDB', muted: '#8C8C8C', rule: '#303030', pos: '#7FAA78', neg: '#D8655C' },
};

const cardImg = src => new Promise(res => { const i = new Image(); i.onload = () => res(i); i.onerror = () => res(null); i.src = src; });

// the wordmark's black letters turned light for the dark card; the green dot is left as it is
function cardInvert(img) {
  const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
  const x = c.getContext('2d'); x.drawImage(img, 0, 0);
  const d = x.getImageData(0, 0, c.width, c.height), p = d.data;
  for (let i = 0; i < p.length; i += 4) if (p[i] + p[i + 1] + p[i + 2] < 150) p[i] = p[i + 1] = p[i + 2] = 219;
  x.putImageData(d, 0, 0);
  return c;
}

function cardWrap(x, text, width, maxLines) {
  const lines = []; let line = '';
  for (const w of text.trim().split(/\s+/)) {
    const next = line ? line + ' ' + w : w;
    if (x.measureText(next).width <= width || !line) line = next;
    else { lines.push(line); line = w; }
  }
  if (line) lines.push(line);
  if (lines.length > maxLines) { lines.length = maxLines; lines[maxLines - 1] = lines[maxLines - 1].replace(/.{2}$/, '') + '…'; }
  return lines;
}

function drawTradeCard(canvas, t, o, art) {
  const { W, H, M } = CARD, C = CARD_THEMES[o.theme], x = canvas.getContext('2d');
  canvas.width = W; canvas.height = H;
  const text = (s, px, py, { size = 30, weight = 500, color = C.ink, align = 'left', face = 'Inter Tight', track = 0 } = {}) => {
    x.font = `${weight} ${size}px "${face}", Inter, system-ui, sans-serif`;
    x.fillStyle = color; x.textAlign = align; x.textBaseline = 'alphabetic';
    if ('letterSpacing' in x) x.letterSpacing = track + 'px';
    x.fillText(s, px, py);
    const w = x.measureText(s).width;
    if ('letterSpacing' in x) x.letterSpacing = '0px';
    return w;
  };
  const box = (px, py, w, h, r) => { x.beginPath(); x.roundRect(px, py, w, h, r); };
  const rule = py => { x.fillStyle = C.rule; x.fillRect(M, py, W - 2 * M, 2); };

  x.fillStyle = C.bg; x.fillRect(0, 0, W, H);

  // brand row and date
  if (art.disc) {
    x.save(); x.shadowColor = 'rgba(0,0,0,.28)'; x.shadowBlur = 16; x.shadowOffsetY = 7;
    x.fillStyle = o.theme === 'dark' ? '#DBDBDB' : '#0A0A0A'; x.beginPath(); x.arc(M + 40, 100, 40, 0, Math.PI * 2); x.fill(); x.restore();
    if (o.theme === 'dark') text('s', M + 36, 115, { size: 46, weight: 800, color: '#0A0A0A', align: 'center' });
    else x.drawImage(art.disc, M, 60, 80, 80);
    if (o.theme === 'dark') { x.fillStyle = '#7FAA78'; x.fillRect(M + 49, 105, 10, 10); }
  }
  if (art.word) { const wm = o.theme === 'dark' ? cardInvert(art.word) : art.word; x.drawImage(wm, M + 100, 100 - 180 * wm.height / wm.width / 2, 180, 180 * wm.height / wm.width); }
  text(`${weekday(t.date)} ${fmtDate(t.date)}`, W - M, 95, { size: 30, weight: 600, align: 'right' });
  if (t.time) text(`${t.time} New York`, W - M, 132, { size: 26, color: C.muted, align: 'right' });

  // instrument, side, result
  const short = t.dir === 'short', sideColor = short ? C.neg : C.pos;
  const name = String(t.instrument || '—').replace(/\.cash$/i, '');
  text(name, M, 262, { size: 76, weight: 700, track: -2 });
  x.font = '700 28px "Inter Tight", Inter, sans-serif';
  const side = short ? 'SHORT' : 'LONG', sw = x.measureText(side).width + 44;
  x.strokeStyle = sideColor; x.lineWidth = 3; box(M, 294, sw, 52, 8); x.stroke();
  text(side, M + sw / 2, 330, { size: 28, weight: 700, color: sideColor, align: 'center' });
  let cx = M + sw + 14;
  const chips = [t.acct !== 'live' && (ACCTS[t.acct] || '').toUpperCase(), t.entryTf && `${t.entryTf} ENTRY`,
    o.rules && t.followed === true && 'RULES FOLLOWED', o.rules && t.followed === false && 'RULES BROKEN'].filter(Boolean);
  for (const c of chips) {
    x.font = '600 24px "Inter Tight", Inter, sans-serif';
    const w = x.measureText(c).width + 36;
    x.fillStyle = C.panel; box(cx, 294, w, 52, 8); x.fill();
    text(c, cx + w / 2, 329, { size: 24, weight: 600, color: C.muted, align: 'center' });
    cx += w + 12;
  }
  const r = tradeR(t), p = tradePnl(t), out = outcome(r);
  text(r == null ? 'Open' : fmtR(r, 1), W - M, 286, { size: r == null ? 76 : 124, weight: 700, track: -5, align: 'right', color: out === 'win' ? C.pos : out === 'loss' ? C.neg : C.ink });
  if (o.usd && p != null) text(fmtUsd(p), W - M, 340, { size: 32, color: C.muted, align: 'right' });

  // levels
  const exit = shownExit(t), tg = num(t.target);
  const cells = o.prices ? [['Entry', t.entry], ['Stop', t.stop], tg != null && ['Target', t.target], ['Exit', exit]].filter(c => c && has(c[1])) : [];
  const note = o.note.trim();
  x.font = '500 32px Inter, system-ui, sans-serif';
  const noteLines = note ? cardWrap(x, note, W - 2 * M, 3) : [];
  const footY = H - 56;
  let bottom = footY - 66;
  if (noteLines.length) {
    bottom -= noteLines.length * 44;
    noteLines.forEach((l, i) => text(l, M, bottom + 32 + i * 44, { size: 32, face: 'Inter' }));
    bottom -= 26;
  }
  if (cells.length) {
    bottom -= 108;
    rule(bottom);
    const cw = (W - 2 * M) / cells.length;
    cells.forEach(([k, v], i) => {
      text(k, M + i * cw, bottom + 46, { size: 24, color: C.muted });
      text(String(v), M + i * cw, bottom + 96, { size: 42, weight: 600, track: -1 });
    });
    bottom -= 30;
  }

  // screenshot, fitted whole (never cropped, so no level is cut off)
  const top = 390, h = bottom - top, w = W - 2 * M;
  if (art.shot) {
    const k = Math.min(w / art.shot.width, h / art.shot.height), dw = art.shot.width * k, dh = art.shot.height * k;
    const dx = M + (w - dw) / 2, dy = top + (h - dh) / 2;
    x.save(); box(dx, dy, dw, dh, 14); x.clip(); x.drawImage(art.shot, dx, dy, dw, dh); x.restore();
    x.strokeStyle = C.rule; x.lineWidth = 2; box(dx, dy, dw, dh, 14); x.stroke();
  } else {
    x.fillStyle = C.panel; box(M, top, w, h, 14); x.fill();
    text(r == null ? 'Open' : fmtR(r, 2), W / 2, top + h / 2 + 50, { size: 150, weight: 700, track: -6, align: 'center', color: out === 'win' ? C.pos : out === 'loss' ? C.neg : C.ink });
  }

  rule(footY - 46);
  text('@senchi.trades', M, footY, { size: 26, weight: 600 });
  text('Education only. Not financial advice.', W - M, footY, { size: 22, color: C.muted, align: 'right' });
}

async function openTradeCard(t, images, opener) {
  const shots = sortImgs(images);
  const opts = Object.assign({ theme: 'light', prices: true, usd: false, rules: false }, prefs.get('card', {}), { note: '' });
  let pick = shots.map(i => imgLabel(i.label)).lastIndexOf('Entry');
  if (pick < 0) pick = shots.length - 1;

  const dlg = document.createElement('dialog');
  dlg.className = 'tc';
  dlg.setAttribute('aria-label', 'Trade card');
  const check = (k, label) => `<label class="tc-check"><input type="checkbox" data-opt="${k}"${opts[k] ? ' checked' : ''}> ${label}</label>`;
  dlg.innerHTML = `
    <div class="tc-view"><canvas role="img" aria-label="Trade card preview"></canvas></div>
    <div class="tc-side">
      <div class="card-h"><h2>Trade card</h2><button type="button" class="btn small ghost" data-close>Close</button></div>
      <label class="tc-fld"><span>Screenshot</span><select data-shot-pick>
        ${shots.map((s, i) => `<option value="${i}"${i === pick ? ' selected' : ''}>${esc(imgLabel(s.label))} (${i + 1})</option>`).join('')}
        <option value="-1"${pick < 0 ? ' selected' : ''}>No screenshot</option></select></label>
      <label class="tc-fld"><span>Note on the card (optional)</span><textarea rows="3" maxlength="180" data-note placeholder="Swept the high, divergence with ES, short into the lows."></textarea></label>
      <label class="tc-fld"><span>Look</span><select data-theme-pick><option value="light">Grey</option><option value="dark"${opts.theme === 'dark' ? ' selected' : ''}>Black</option></select></label>
      ${check('prices', 'Show entry, stop and exit')}
      ${check('usd', 'Show P&amp;L in dollars')}
      ${check('rules', 'Show whether I followed my rules')}
      <div class="tc-go">
        <button type="button" class="btn primary" data-save>Download PNG</button>
        <button type="button" class="btn" data-copy>Copy image</button>
        <button type="button" class="btn" data-share hidden>Share…</button>
      </div>
    </div>`;
  document.body.appendChild(dlg);
  const canvas = dlg.querySelector('canvas');
  const art = { disc: null, word: null, shot: null };
  const draw = () => drawTradeCard(canvas, t, opts, art);
  const loadShot = async () => {
    if (art.url) URL.revokeObjectURL(art.url);
    art.url = pick >= 0 ? URL.createObjectURL(shots[pick].blob) : null;
    art.shot = art.url ? await cardImg(art.url) : null;
    draw();
  };
  const close = () => { if (art.url) URL.revokeObjectURL(art.url); dlg.remove(); removeEventListener('hashchange', close); if (opener && opener.isConnected) opener.focus(); };
  dlg.addEventListener('close', close);
  dlg.addEventListener('click', e => { if (e.target === dlg || e.target.closest('[data-close]')) dlg.close(); });
  addEventListener('hashchange', close);
  dlg.showModal();

  [art.disc, art.word] = await Promise.all([cardImg('assets/card-disc.png'), cardImg('assets/card-wordmark.png')]);
  try { await Promise.all(['500', '600', '700', '800'].map(w => document.fonts.load(`${w} 40px "Inter Tight"`)).concat(document.fonts.load('500 32px Inter'))); } catch (e) { /* system font instead */ }
  await loadShot();

  const keep = () => { const { note, ...rest } = opts; prefs.set('card', rest); };
  dlg.querySelector('[data-shot-pick]').addEventListener('change', e => { pick = +e.target.value; loadShot(); });
  dlg.querySelector('[data-note]').addEventListener('input', e => { opts.note = e.target.value; draw(); });
  dlg.querySelector('[data-theme-pick]').addEventListener('change', e => { opts.theme = e.target.value; keep(); draw(); });
  $$('[data-opt]', dlg).forEach(c => c.addEventListener('change', () => { opts[c.dataset.opt] = c.checked; keep(); draw(); }));

  const fileName = `senchi-${t.date}-${String(t.instrument || 'trade').replace(/\.cash$/i, '')}-${t.dir === 'short' ? 'short' : 'long'}.png`;
  const png = () => new Promise((res, rej) => canvas.toBlob(b => b ? res(b) : rej(new Error('no image')), 'image/png'));
  dlg.querySelector('[data-save]').addEventListener('click', async () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(await png()); a.download = fileName; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  dlg.querySelector('[data-copy]').addEventListener('click', async e => {
    const b = e.currentTarget;
    try { await navigator.clipboard.write([new ClipboardItem({ 'image/png': png() })]); b.textContent = 'Copied'; }
    catch (err) { b.textContent = 'Copy not allowed here'; }
    setTimeout(() => { b.textContent = 'Copy image'; }, 2000);
  });
  const share = dlg.querySelector('[data-share]');
  if (navigator.canShare && navigator.canShare({ files: [new File([''], 'a.png', { type: 'image/png' })] })) {
    share.hidden = false;
    share.addEventListener('click', async () => {
      try { await navigator.share({ files: [new File([await png()], fileName, { type: 'image/png' })] }); } catch (e) { /* share sheet closed */ }
    });
  }
}
