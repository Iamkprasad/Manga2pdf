const $ = (id) => document.getElementById(id);

let preview = null;
let selected = new Set();
let previewLoading = false;
let jobState = { running: false, stopping: false };
let sawRunning = false;

function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch (e) { return url; }
}

function setBadge(kind, text) {
  const b = $('badge');
  b.className = 'badge ' + kind;
  b.textContent = text;
}

function setPreviewBadge(kind, text) {
  const b = $('previewBadge');
  b.className = 'badge ' + kind;
  b.textContent = text;
}

function updateButtons() {
  $('startDownload').disabled = previewLoading || jobState.running || !preview || selected.size === 0;
  $('stopDownload').disabled = !jobState.running || jobState.stopping;
}

function updateCounts() {
  $('selectedCount').textContent = `${selected.size} selected`;
  $('chapterCountPill').textContent = `${preview ? preview.chapters.length : 0} chapters`;
}

function twoInitials(title) {
  const words = String(title || '').replace(/[^A-Za-z0-9 ]+/g, ' ').trim().split(/\s+/).filter(Boolean);
  return (words.slice(0, 2).map(w => w[0]).join('') || 'M').toUpperCase();
}

async function loadPreview() {
  const url = $('url').value.trim();
  if (!/^https?:\/\//i.test(url)) {
    $('statusText').textContent = 'Enter a valid http(s) series URL first.';
    setBadge('error', 'CHECK URL');
    $('url').focus();
    return;
  }
  if (previewLoading) return;
  previewLoading = true;
  preview = null;
  selected = new Set();
  $('go').disabled = true;
  $('preview').classList.remove('hidden');
  setPreviewBadge('running', 'SCANNING');
  $('seriesTitle').textContent = 'Scanning series…';
  $('chapterCountPill').textContent = '…';
  $('selectedCount').textContent = '0 selected';
  $('sourcePill').textContent = hostOf(url);
  $('chapterList').innerHTML = '<div class="chapter-empty">Loading chapters…</div>';
  $('posterImg').classList.add('hidden');
  $('posterImg').removeAttribute('src');
  $('posterFallback').classList.remove('hidden');
  $('posterInitials').textContent = '…';
  updateButtons();

  try {
    const res = await fetch('/api/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) throw new Error(data.error || `Preview failed (${res.status})`);
    preview = {
      url,
      title: data.title || 'Untitled',
      cover: data.cover || '',
      chapters: Array.isArray(data.chapters) ? data.chapters : []
    };
    selected = new Set(preview.chapters.map(c => c.url));
    renderPreview();
  } catch (e) {
    preview = null;
    setPreviewBadge('error', 'FAILED');
    $('seriesTitle').textContent = "Couldn't load series";
    $('chapterCountPill').textContent = '0 chapters';
    $('selectedCount').textContent = '0 selected';
    $('posterInitials').textContent = '!';
    $('posterFallback').classList.remove('hidden');
    const d = document.createElement('div');
    d.className = 'chapter-empty error-text';
    d.textContent = e.message || String(e);
    $('chapterList').innerHTML = '';
    $('chapterList').appendChild(d);
  } finally {
    previewLoading = false;
    $('go').disabled = false;
    updateButtons();
  }
}

function renderPreview() {
  setPreviewBadge('done', 'READY');
  $('seriesTitle').textContent = preview.title;
  $('sourcePill').textContent = hostOf(preview.url);
  $('posterInitials').textContent = twoInitials(preview.title);

  const img = $('posterImg');
  const fb = $('posterFallback');
  if (preview.cover) {
    img.onload = () => { img.classList.remove('hidden'); fb.classList.add('hidden'); };
    img.onerror = () => { img.classList.add('hidden'); fb.classList.remove('hidden'); };
    img.src = `/api/cover?url=${encodeURIComponent(preview.cover)}&ref=${encodeURIComponent(preview.url)}`;
  } else {
    img.classList.add('hidden');
    fb.classList.remove('hidden');
  }

  renderChapters();
  updateCounts();
  updateButtons();
}

function renderChapters() {
  const list = $('chapterList');
  list.innerHTML = '';
  if (!preview || !preview.chapters.length) {
    const d = document.createElement('div');
    d.className = 'chapter-empty';
    d.textContent = 'No chapters found for this URL.';
    list.appendChild(d);
    updateCounts();
    return;
  }
  const frag = document.createDocumentFragment();
  preview.chapters.forEach(ch => {
    const label = document.createElement('label');
    label.className = 'chapter-item';
    label.dataset.url = ch.url;
    const num = parseFloat(String(ch.number || '').replace('-', '.'));
    label.dataset.num = Number.isFinite(num) ? String(num) : '';

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.value = ch.url;
    cb.checked = selected.has(ch.url);

    const txt = document.createElement('span');
    txt.className = 'chapter-text';
    txt.textContent = String(ch.name || ch.url).replace(/^Chapter-/, 'Chapter ');

    label.classList.toggle('checked', cb.checked);
    cb.addEventListener('change', () => {
      if (cb.checked) selected.add(ch.url);
      else selected.delete(ch.url);
      label.classList.toggle('checked', cb.checked);
      updateCounts();
      updateButtons();
    });
    label.appendChild(cb);
    label.appendChild(txt);
    frag.appendChild(label);
  });
  list.appendChild(frag);
  applyFilter();
}

function rangeFromFilter(v) {
  const m = v.match(/^(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)$/);
  if (!m) return null;
  let a = parseFloat(m[1]);
  let b = parseFloat(m[2]);
  if (a > b) [a, b] = [b, a];
  return [a, b];
}

function applyFilter() {
  const v = $('chapterFilter').value.trim();
  const range = rangeFromFilter(v);
  const low = v.toLowerCase();
  document.querySelectorAll('#chapterList .chapter-item').forEach(label => {
    let show = true;
    if (v) {
      if (range) {
        const num = label.dataset.num === '' ? NaN : parseFloat(label.dataset.num);
        show = Number.isFinite(num) && num >= range[0] && num <= range[1];
      } else {
        show = label.textContent.toLowerCase().includes(low);
      }
    }
    label.classList.toggle('hidden', !show);
  });
}

function setSelectionFor(pred) {
  document.querySelectorAll('#chapterList .chapter-item').forEach(label => {
    const cb = label.querySelector('input');
    const url = label.dataset.url;
    const on = pred(label, cb);
    cb.checked = on;
    if (on) selected.add(url);
    else selected.delete(url);
    label.classList.toggle('checked', on);
  });
  updateCounts();
  updateButtons();
}

async function startDownload() {
  if (!preview || selected.size === 0 || jobState.running) return;
  const fromRaw = $('pageFrom').value.trim();
  const toRaw = $('pageTo').value.trim();
  const page_from = fromRaw ? parseInt(fromRaw, 10) : null;
  const page_to = toRaw ? parseInt(toRaw, 10) : null;
  if ((fromRaw && (!Number.isFinite(page_from) || page_from < 1)) ||
      (toRaw && (!Number.isFinite(page_to) || page_to < 1))) {
    $('statusText').textContent = 'Page numbers must be 1 or greater.';
    setBadge('error', 'CHECK PAGES');
    return;
  }
  if (page_from && page_to && page_from > page_to) {
    $('statusText').textContent = 'Page range is invalid: From is bigger than To.';
    setBadge('error', 'CHECK PAGES');
    return;
  }
  $('startDownload').disabled = true;
  try {
    const res = await fetch('/api/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: preview.url,
        chapters: [...selected],
        page_from,
        page_to,
        quality: $('quality').value,
        make_book: $('makeBook').checked
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) throw new Error(data.error || `Start failed (${res.status})`);
    jobState = { running: true, stopping: false };
    updateButtons();
    poll();
  } catch (e) {
    $('statusText').textContent = e.message || 'Could not start download.';
    setBadge('error', 'ERROR');
    updateButtons();
  }
}

async function stopDownload() {
  $('stopDownload').disabled = true;
  try {
    await fetch('/api/stop', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    $('statusText').textContent = 'Stopping after current page…';
    setBadge('running', 'STOPPING');
  } catch (e) {}
}

async function poll() {
  try {
    const s = await (await fetch('/api/status')).json();
    if (jobState.running) sawRunning = true;
    jobState = { running: !!s.running, stopping: !!s.stopping };
    const pct = s.total ? Math.round((s.done / s.total) * 100) : 0;
    $('bar').style.width = pct + '%';
    $('progress').textContent = `${s.done || 0} / ${s.total || 0} chapters`;
    $('percent').textContent = `${pct}%`;
    $('log').textContent = (s.log || []).length ? (s.log || []).slice(-60).join('\n') : 'No activity yet.';
    $('go').disabled = previewLoading;

    if (s.running) {
      sawRunning = true;
      if (s.stopping) {
        setBadge('running', 'STOPPING');
        $('statusText').textContent = s.title ? `Stopping: ${s.title}` : 'Stopping…';
      } else {
        setBadge('running', 'RUNNING');
        let txt = s.title ? `Downloading: ${s.title}` : 'Scanning chapters...';
        if (s.current) {
          txt += ` — ${String(s.current).replace(/^Chapter-/, 'Chapter ')}`;
          if (s.page_total) txt += ` (page ${s.page_done}/${s.page_total})`;
        }
        $('statusText').textContent = txt;
      }
    } else if (s.error) {
      setBadge('error', 'ERROR');
      $('statusText').textContent = s.error;
      if (sawRunning) { loadPdfs(); sawRunning = false; }
    } else if (s.stopped) {
      setBadge('idle', 'STOPPED');
      $('statusText').textContent = s.title ? `Stopped: ${s.title}` : 'Download stopped.';
      if (sawRunning) { loadPdfs(); sawRunning = false; }
    } else if (s.total && s.done >= s.total) {
      setBadge('done', 'COMPLETE');
      $('statusText').textContent = s.title ? `Complete: ${s.title}` : 'Download complete.';
      if (sawRunning) { loadPdfs(); sawRunning = false; }
    } else if (s.title) {
      setBadge('idle', 'READY');
      $('statusText').textContent = `Last run: ${s.title}`;
      if (sawRunning) { loadPdfs(); sawRunning = false; }
    } else {
      setBadge('idle', 'IDLE');
      $('statusText').textContent = 'Waiting for a mission...';
    }
    updateButtons();
  } catch (e) {}
}

async function loadPdfs() {
  const grid = $('pdfs');
  try {
    const items = await (await fetch('/api/pdfs')).json();
    grid.innerHTML = '';
    if (!items.length) {
      const d = document.createElement('div');
      d.className = 'empty-stash';
      d.textContent = 'No PDFs yet. Load a series and start your first download!';
      grid.appendChild(d);
      return;
    }
    const accents = ['var(--pink)', 'var(--cyan)', 'var(--yellow)', 'var(--mint)', 'var(--violet)'];
    items.forEach((it, idx) => {
      const parts = String(it.name).split('/');
      const file = parts.pop();
      const series = parts.join('/') || 'PDF';
      const href = '/pdfs/' + encodeURIComponent(it.name).replace(/%2F/g, '/');

      const card = document.createElement('article');
      card.className = 'pdf-card';
      card.style.setProperty('--card-accent', accents[idx % accents.length]);

      const info = document.createElement('div');
      info.className = 'pdf-info';
      const seriesEl = document.createElement('span');
      seriesEl.className = 'pdf-series';
      seriesEl.textContent = series;
      const nameEl = document.createElement('a');
      nameEl.className = 'pdf-name';
      nameEl.href = href;
      nameEl.target = '_blank';
      nameEl.rel = 'noopener';
      nameEl.textContent = file;
      info.append(seriesEl, nameEl);

      const meta = document.createElement('div');
      meta.className = 'pdf-meta';
      const sizeEl = document.createElement('span');
      sizeEl.className = 'pdf-size';
      sizeEl.textContent = (it.size / 1048576).toFixed(2) + ' MB';
      meta.appendChild(sizeEl);

      const actions = document.createElement('div');
      actions.className = 'pdf-actions';
      const openEl = document.createElement('a');
      openEl.className = 'btn-mini';
      openEl.href = href;
      openEl.target = '_blank';
      openEl.rel = 'noopener';
      openEl.textContent = 'OPEN';
      const delEl = document.createElement('button');
      delEl.className = 'btn-mini danger';
      delEl.type = 'button';
      delEl.textContent = 'DELETE';
      delEl.addEventListener('click', () => deletePdf(it.name));
      actions.append(openEl, delEl);

      card.append(info, meta, actions);
      grid.appendChild(card);
    });
  } catch (e) {
    grid.innerHTML = '<div class="empty-stash">Could not load PDFs.</div>';
  }
}

async function deletePdf(name) {
  if (!confirm(`Delete "${name}"? This cannot be undone.`)) return;
  try {
    const res = await fetch('/api/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) throw new Error(data.error || 'Delete failed');
    loadPdfs();
  } catch (e) {
    alert('Could not delete: ' + (e.message || e));
  }
}

$('go').addEventListener('click', loadPreview);
$('url').addEventListener('keydown', (e) => { if (e.key === 'Enter') loadPreview(); });
$('refresh').addEventListener('click', loadPdfs);
$('startDownload').addEventListener('click', startDownload);
$('stopDownload').addEventListener('click', stopDownload);
$('selAll').addEventListener('click', () => setSelectionFor(() => true));
$('selNone').addEventListener('click', () => setSelectionFor(() => false));
$('selInvert').addEventListener('click', () => setSelectionFor((label) => {
  const isHidden = label.classList.contains('hidden');
  return isHidden ? selected.has(label.dataset.url) : !selected.has(label.dataset.url);
}));
$('pickShown').addEventListener('click', () => setSelectionFor((label) => !label.classList.contains('hidden')));
$('chapterFilter').addEventListener('input', applyFilter);

document.querySelectorAll('.sample-card[data-url]').forEach(btn => btn.addEventListener('click', () => {
  $('url').value = btn.dataset.url;
  window.scrollTo({ top: 0, behavior: 'smooth' });
  loadPreview();
}));

setInterval(poll, 2000);
poll();
loadPdfs();
