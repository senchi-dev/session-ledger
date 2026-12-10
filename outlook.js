/* Session Ledger · Outlook: weekly and monthly analyses, written ahead and marked right or wrong afterwards.
   Entries are kept in S.settings.outlooks (see mergeOutlooks in app.js), screenshots in the images store under the entry id. */
'use strict';

const OL_KIND = { week: ['Weekly outlook', 'weekly'], month: ['Monthly outlook', 'monthly'] };
const OL_VERDICT = { right: 'Right', wrong: 'Wrong' };
const olAll = () => Object.values(S.settings.outlooks || {}).filter(o => o && !o.deleted && OL_KIND[o.kind]);
const olGet = id => { const o = (S.settings.outlooks || {})[id]; return o && !o.deleted ? o : null; };
const olWhen = ms => { const d = new Date(ms); return `${WD[d.getDay()]} ${fmtDate(isoDay(d))}`; };
const olTime = ms => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const olFirstLine = t => (String(t || '').split('\n').map(x => x.trim()).find(Boolean) || '');
const olShots = async id => (await DB.imagesOf(id)).sort((a, b) => (a.created || 0) - (b.created || 0));

async function olWrite(id, patch) {
  const o = olGet(id);
  if (!o) return false;
  S.settings.outlooks = { ...S.settings.outlooks, [id]: { ...o, ...patch, updated: Date.now() } };
  await saveSettings();
  return true;
}

async function olDelete(id) {
  for (const im of await DB.imagesOf(id)) await DB.del('images', im.id);
  S.settings.outlooks = { ...S.settings.outlooks, [id]: { id, deleted: true, updated: Date.now() } };
  await saveSettings();
}

async function olCreate(kind) {
  const now = Date.now(), id = 'ol-' + uid();
  S.settings.outlooks = { ...(S.settings.outlooks || {}), [id]: { id, kind, created: now, updated: now, notes: '', actual: '', verdict: null } };
  await saveSettings();
  location.hash = '#outlook/' + id;
}

const olVerdictTag = v => v === 'right' ? tag('Right', 'good') : v === 'wrong' ? tag('Wrong', 'bad') : '<span class="ol-pending">Not marked</span>';

// ── list ──
async function viewOutlook() {
  const at = location.hash;
  const list = olAll().sort((a, b) => b.created - a.created);
  const shots = new Map(await Promise.all(list.map(async o => [o.id, await olShots(o.id)])));
  if (location.hash !== at) return;
  const row = o => {
    const sh = shots.get(o.id) || [], line = olFirstLine(o.notes);
    return `<li><a class="ol-row" href="#outlook/${esc(o.id)}">
      <span class="ol-th">${sh.length ? `<img src="${trackUrl(sh[0].blob)}" alt="" loading="lazy">` : ''}</span>
      <span class="ol-main"><span class="ol-date">${esc(olWhen(o.created))}</span><span class="ol-line${line ? '' : ' muted'}">${esc(line || 'No notes yet')}</span></span>
      <span class="ol-meta">${olVerdictTag(o.verdict)}${sh.length ? `<span class="muted small">${plural(sh.length, 'screenshot')}</span>` : ''}</span>
    </a><button type="button" class="icon-btn" data-del="${esc(o.id)}" aria-label="Delete the analysis of ${esc(olWhen(o.created))}">×</button></li>`;
  };
  const section = kind => {
    const [title, word] = OL_KIND[kind], items = list.filter(o => o.kind === kind);
    return `<article class="card ol-sec" aria-labelledby="ol-${kind}">
      <div class="card-h"><h2 id="ol-${kind}">${title}</h2><button type="button" class="btn small primary" data-new="${kind}"><span aria-hidden="true">+</span> New ${word} analysis</button></div>
      <div class="ol-confirm" data-confirm="${kind}"></div>
      ${items.length ? `<ul class="ol-list">${items.map(row).join('')}</ul>` : `<p class="empty">No ${word} analysis yet.</p>`}
    </article>`;
  };
  app.innerHTML = `
  <header class="page-head"><div><h1>Outlook</h1><p class="sub">Write the read before the week or month plays out, then mark whether it was right.</p></div></header>
  <section class="row even ol-secs">${section('week')}${section('month')}</section>`;

  $$('[data-new]').forEach(b => b.addEventListener('click', () => { b.disabled = true; olCreate(b.dataset.new); }));
  $$('[data-del]').forEach(b => b.addEventListener('click', async () => {
    const o = olGet(b.dataset.del);
    if (!o) return;
    const n = (shots.get(o.id) || []).length, box = $(`[data-confirm="${o.kind}"]`);
    $$('.ol-confirm').forEach(x => { x.innerHTML = ''; });
    box.innerHTML = `<div class="confirm"><span>Delete the ${OL_KIND[o.kind][1]} analysis of ${esc(olWhen(o.created))}${n ? ` and its ${plural(n, 'screenshot')}` : ''}? This can’t be undone.</span><div><button type="button" class="btn ghost" data-c="no">Cancel</button><button type="button" class="btn danger solid" data-c="yes">Delete</button></div></div>`;
    $('[data-c="no"]', box).addEventListener('click', () => { box.innerHTML = ''; });
    $('[data-c="yes"]', box).addEventListener('click', async () => { await olDelete(o.id); toast('Analysis deleted'); viewOutlook(); });
    $('[data-c="no"]', box).focus();
  }));
}

// ── one analysis ──
async function viewOutlookEntry(id) {
  const at = location.hash;
  const o = olGet(id);
  if (!o || !OL_KIND[o.kind]) { app.innerHTML = '<p class="empty">This analysis doesn’t exist anymore. <a class="link" href="#outlook">Back to Outlook</a></p>'; return; }
  const [title, word] = OL_KIND[o.kind];
  let imgs = (await olShots(id)).map(im => ({ ...im, url: trackUrl(im.blob) }));
  if (location.hash !== at) return;

  app.innerHTML = `
  <header class="page-head">
    <div><a class="back" href="#outlook">← Outlook</a><h1>${title}</h1><p class="sub">Opened ${esc(olWhen(o.created))} · ${esc(olTime(o.created))}</p></div>
    <div class="actions"><button type="button" class="btn ghost danger" id="del">Delete</button></div>
  </header>
  <div id="confirm"></div>
  <section class="ol-edit">
    <article class="card">
      <div class="card-h"><h2><label for="ol-notes">Prediction</label></h2><span class="muted small" id="ol-notes-state" aria-live="polite"></span></div>
      <textarea id="ol-notes" rows="10" placeholder="What you expect for the ${o.kind === 'week' ? 'week' : 'month'} ahead"></textarea>
    </article>
    <article class="card">
      <div class="card-h"><h2><label for="ol-actual">What actually happened</label></h2><span class="muted small" id="ol-actual-state" aria-live="polite"></span></div>
      <textarea id="ol-actual" rows="10" placeholder="Fill this in once the ${o.kind === 'week' ? 'week' : 'month'} has played out"></textarea>
    </article>
    <article class="card">
      <div class="card-h"><h2>Screenshots</h2><span class="muted small" id="ol-n"></span></div>
      <div class="drop" id="drop" tabindex="0">Drop screenshots here, paste with <span class="kbd">⌘V</span>, or <label class="link">browse<input type="file" id="file" accept="image/*" multiple hidden></label></div>
      <div class="thumbs" id="thumbs"></div>
    </article>
    <article class="card ol-verdict">
      <div><h2>Was the analysis right?</h2><p class="small muted">Mark it once the ${word === 'weekly' ? 'week' : 'month'} has played out. Click the marked answer again to clear it.</p></div>
      <div class="seg ol-v" role="group" aria-label="Verdict">${Object.entries(OL_VERDICT).map(([k, l]) => `<button type="button" data-v="${k}" aria-pressed="${o.verdict === k}">${l}</button>`).join('')}</div>
    </article>
  </section>`;

  // autosave: a short pause after typing, and whatever is pending when leaving the page or the tab
  const fields = ['notes', 'actual'].map(key => {
    const ta = $('#ol-' + key), state = $(`#ol-${key}-state`);
    ta.value = o[key] || '';
    let timer = null, dirty = false;
    const flush = async () => {
      clearTimeout(timer); timer = null;
      if (!dirty) return;
      dirty = false;
      state.textContent = (await olWrite(id, { [key]: ta.value })) ? 'Saved' : 'Not saved: this analysis was deleted';
    };
    ta.addEventListener('input', () => { dirty = true; state.textContent = 'Saving…'; clearTimeout(timer); timer = setTimeout(flush, 600); });
    ta.addEventListener('blur', flush);
    return { flush, drop: () => { dirty = false; clearTimeout(timer); } };
  });
  // one after the other: each write builds on the entry the previous one saved
  const flush = async () => { for (const f of fields) await f.flush(); };
  const onHide = () => { if (document.visibilityState === 'hidden') flush(); };
  document.addEventListener('visibilitychange', onHide);
  window.addEventListener('pagehide', flush);
  onLeave(() => { flush(); document.removeEventListener('visibilitychange', onHide); window.removeEventListener('pagehide', flush); });

  // verdict: one click marks it, a second click on the same answer clears it
  $('.ol-v').addEventListener('click', async e => {
    const b = e.target.closest('button[data-v]');
    if (!b) return;
    const cur = (olGet(id) || {}).verdict, next = cur === b.dataset.v ? null : b.dataset.v;
    if (!(await olWrite(id, { verdict: next }))) return toast('This analysis was deleted');
    $$('.ol-v button').forEach(x => x.setAttribute('aria-pressed', String(x.dataset.v === next)));
    toast(next ? `Marked ${OL_VERDICT[next].toLowerCase()}` : 'Verdict cleared');
  });

  // screenshots: stored the moment they are added, like a saved session's evidence
  const label = `${title} · ${fmtDate(isoDay(new Date(o.created)))}`;
  const renderThumbs = () => {
    $('#ol-n').textContent = imgs.length ? plural(imgs.length, 'screenshot') : '';
    $('#thumbs').innerHTML = imgs.map((im, i) => `<figure class="thumb"><button type="button" class="thumb-zoom" data-zoom="${i}" aria-label="View screenshot ${i + 1} full screen"><img src="${im.url}" alt="Screenshot ${i + 1}"></button>
      <figcaption><span class="ol-cap">Screenshot ${i + 1}</span><button type="button" class="icon-btn" data-rm="${i}" aria-label="Remove screenshot ${i + 1}">×</button></figcaption></figure>`).join('');
  };
  const addFiles = async files => {
    const list = [...files].filter(x => x.type && x.type.startsWith('image/'));
    if (!list.length) return;
    if (!olGet(id)) return toast('This analysis was deleted');
    try {
      for (const file of list) {
        const blob = await compress(file), im = { id: uid(), tradeId: id, label: 'Outlook', created: Date.now(), blob };
        await DB.put('images', im);
        imgs.push({ ...im, url: trackUrl(blob) });
      }
    } catch (err) {
      console.error(err);
      toast('Could not save: browser storage may be full');
    }
    renderThumbs();
    toast(plural(list.length, 'screenshot') + ' added');
  };
  $('#file').addEventListener('change', e => { addFiles(e.target.files); e.target.value = ''; });
  const drop = $('#drop');
  ['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', e => addFiles(e.dataTransfer.files));
  drop.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('#file').click(); } });
  const onPaste = e => {
    const files = [...(e.clipboardData || {}).items || []].filter(i => i.kind === 'file').map(i => i.getAsFile()).filter(Boolean);
    if (files.length) { e.preventDefault(); addFiles(files); }
  };
  document.addEventListener('paste', onPaste);
  onLeave(() => document.removeEventListener('paste', onPaste));
  $('#thumbs').addEventListener('click', async e => {
    const z = e.target.closest('[data-zoom]');
    if (z) return openLightbox(imgs.map(im => ({ url: im.url, label })), +z.dataset.zoom, z);
    const b = e.target.closest('[data-rm]');
    if (!b || !confirm('Remove this screenshot?')) return;
    const [im] = imgs.splice(+b.dataset.rm, 1);
    await DB.del('images', im.id);
    renderThumbs();
    toast('Screenshot removed');
  });
  renderThumbs();

  $('#del').addEventListener('click', () => {
    $('#confirm').innerHTML = `<div class="confirm"><span>Delete this ${word} analysis${imgs.length ? ` and its ${plural(imgs.length, 'screenshot')}` : ''}? This can’t be undone.</span><div><button type="button" class="btn ghost" id="c-no">Cancel</button><button type="button" class="btn danger solid" id="c-yes">Delete</button></div></div>`;
    $('#c-no').addEventListener('click', () => { $('#confirm').innerHTML = ''; });
    $('#c-yes').addEventListener('click', async () => {
      fields.forEach(f => f.drop());
      await olDelete(id);
      toast('Analysis deleted');
      location.hash = '#outlook';
    });
    $('#c-no').focus();
  });
}
