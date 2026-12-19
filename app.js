const $ = (id) => document.getElementById(id);

if (window.pdfjsLib) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.min.js';
}

let preview = null;
let selected = new Set();
let previewLoading = false;
let previewMeta = { desc: '', rating: '' };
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

function setStopDisabled(v) {
  ['stopDownload', 'stopDownloadStatus'].forEach(id => { const el = $(id); if (el) el.disabled = v; });
}

function updateButtons() {
  $('startDownload').disabled = previewLoading || jobState.running || !preview || selected.size === 0;
  setStopDisabled(!jobState.running || jobState.stopping);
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
  $('preview').scrollIntoView({ behavior: 'smooth', block: 'start' });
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

  const descEl = $('previewDesc');
  if (descEl) descEl.textContent = previewMeta.desc || '';
  const ratingEl = $('previewRating');
  if (ratingEl) {
    ratingEl.textContent = previewMeta.rating ? `★ ${previewMeta.rating}` : '';
    ratingEl.style.display = previewMeta.rating ? '' : 'none';
  }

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
  setStopDisabled(true);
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
      if (sawRunning) { loadLibrary(); sawRunning = false; }
    } else if (s.stopped) {
      setBadge('idle', 'STOPPED');
      $('statusText').textContent = s.title ? `Stopped: ${s.title}` : 'Download stopped.';
      if (sawRunning) { loadLibrary(); sawRunning = false; }
    } else if (s.total && s.done >= s.total) {
      setBadge('done', 'COMPLETE');
      $('statusText').textContent = s.title ? `Complete: ${s.title}` : 'Download complete.';
      if (sawRunning) { loadLibrary(); sawRunning = false; }
    } else if (s.title) {
      setBadge('idle', 'READY');
      $('statusText').textContent = `Last run: ${s.title}`;
      if (sawRunning) { loadLibrary(); sawRunning = false; }
    } else {
      setBadge('idle', 'IDLE');
      $('statusText').textContent = 'Waiting for a mission...';
    }
    updateButtons();
  } catch (e) {}
}

/* ================= LIBRARY ================= */
const PROGRESS_PREFIX = 'm2p:progress:';
let library = [];
let libraryError = '';
let currentSeriesKey = null;
let librarySearch = '';

function fmtBytes(n) {
  n = Number(n) || 0;
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n / 1024).toFixed(0) + ' KB';
  return (n / 1048576).toFixed(1) + ' MB';
}

function prettyChapter(title) {
  return String(title || '').replace(/\.pdf$/i, '').replace(/^Chapter-0*(\d)/i, 'Chapter $1');
}

function pKey(seriesKey, chapterName) { return PROGRESS_PREFIX + seriesKey + '/' + chapterName; }

function getProgress(seriesKey, chapterName) {
  try {
    const v = JSON.parse(localStorage.getItem(pKey(seriesKey, chapterName)) || '{}');
    return v && typeof v === 'object' ? v : {};
  } catch (e) { return {}; }
}

function setProgress(seriesKey, chapterName, data) {
  try { localStorage.setItem(pKey(seriesKey, chapterName), JSON.stringify(data)); } catch (e) {}
}

function chapterRead(seriesKey, ch) {
  const p = getProgress(seriesKey, ch.name);
  return !!(p.read || (p.percent || 0) >= 95);
}

function seriesReadStats(series) {
  let read = 0, started = 0;
  series.chapters.forEach(ch => {
    const p = getProgress(series.key, ch.name);
    if (p.read || (p.percent || 0) >= 95) read++;
    else if ((p.percent || 0) > 0 || (p.page || 0) > 1) started++;
  });
  return { read, started };
}

function chapterToResume(series) {
  const partial = series.chapters.find(ch => {
    const p = getProgress(series.key, ch.name);
    return !(p.read || (p.percent || 0) >= 95) && ((p.percent || 0) > 0 || (p.page || 0) > 1);
  });
  if (partial) return partial;
  return series.chapters.find(ch => !chapterRead(series.key, ch)) || series.chapters[0];
}

function makeCover(coverUrl, title, cls) {
  const wrap = document.createElement('div');
  wrap.className = cls;
  const fb = document.createElement('div');
  fb.className = 'cover-fallback';
  fb.textContent = twoInitials(title);
  if (coverUrl) {
    const img = document.createElement('img');
    img.alt = title + ' cover';
    img.loading = 'lazy';
    img.onload = () => { fb.classList.add('hidden'); };
    img.onerror = () => { img.remove(); fb.classList.remove('hidden'); };
    img.src = coverUrl;
    wrap.append(img, fb);
  } else {
    wrap.append(fb);
  }
  return wrap;
}

async function loadLibrary() {
  libraryError = '';
  try {
    const res = await fetch('/api/library', { cache: 'no-store' });
    if (!res.ok) throw new Error(`Library API returned ${res.status}`);
    const data = await res.json();
    library = Array.isArray(data) ? data : [];
  } catch (e) {
    libraryError = e && e.message ? e.message : 'Request failed';
    library = [];
  }
  if (currentSeriesKey && !library.some(s => s.key === currentSeriesKey)) {
    closeSeries();
  }
  renderLibrary();
  if (currentSeriesKey) renderSeriesModal();
}

function renderLibrary() {
  const count = $('libCount');
  if (count) count.textContent = String(library.length);
  const grid = $('library');
  grid.innerHTML = '';
  if (libraryError) {
    const d = document.createElement('div');
    d.className = 'empty-stash error-text';
    d.textContent = `Could not load library (${libraryError}). If you just updated the app, stop the server with Ctrl+C, start it again, and refresh this page.`;
    grid.appendChild(d);
    return;
  }
  if (!library.length) {
    const d = document.createElement('div');
    d.className = 'empty-stash';
    d.textContent = 'No downloaded series yet. Load a series above and start your first download!';
    grid.appendChild(d);
    return;
  }
  const q = librarySearch.trim().toLowerCase();
  const list = q ? library.filter(s => s.title.toLowerCase().includes(q)) : library;
  if (!list.length) {
    const d = document.createElement('div');
    d.className = 'empty-stash';
    d.textContent = 'No series match your search.';
    grid.appendChild(d);
    return;
  }
  list.forEach(s => {
    const serial = library.indexOf(s) + 1;
    const stats = seriesReadStats(s);
    const pct = s.chapters.length ? Math.round((stats.read / s.chapters.length) * 100) : 0;
    const card = document.createElement('article');
    card.className = 'series-card';
    card.tabIndex = 0;
    card.setAttribute('role', 'button');
    card.setAttribute('aria-label', `Open ${s.title}`);

    const serialEl = document.createElement('span');
    serialEl.className = 'series-serial';
    serialEl.textContent = '#' + String(serial).padStart(2, '0');

    const body = document.createElement('div');
    body.className = 'series-body';
    const h3 = document.createElement('h3');
    h3.textContent = s.title;
    const meta = document.createElement('p');
    meta.className = 'series-meta';
    meta.textContent = `${s.chapters.length} chapter${s.chapters.length === 1 ? '' : 's'} · ${fmtBytes(s.size)}`;
    const bar = document.createElement('div');
    bar.className = 'mini-bar';
    const fill = document.createElement('i');
    fill.style.width = pct + '%';
    bar.appendChild(fill);
    const ptxt = document.createElement('p');
    ptxt.className = 'series-progress-text';
    ptxt.textContent = stats.read ? `${stats.read} / ${s.chapters.length} read` : (stats.started ? 'In progress' : 'Not started');
    body.append(h3, meta, bar, ptxt);

    const cta = document.createElement('span');
    cta.className = 'series-cta';
    cta.textContent = 'READ →';

    card.append(serialEl, makeCover(s.cover, s.title, 'series-cover'), body, cta);
    const open = () => openSeries(s.key);
    card.addEventListener('click', open);
    card.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); }
    });
    grid.appendChild(card);
  });
}

/* ================= SERIES DETAIL ================= */
function openSeries(key) {
  currentSeriesKey = key;
  renderSeriesModal();
  $('seriesModal').classList.remove('hidden');
  document.body.classList.add('no-scroll');
}

function closeSeries() {
  $('seriesModal').classList.add('hidden');
  currentSeriesKey = null;
  if ($('reader').classList.contains('hidden')) document.body.classList.remove('no-scroll');
}

function renderSeriesModal() {
  const s = library.find(x => x.key === currentSeriesKey);
  if (!s) { closeSeries(); return; }
  $('seriesModalTitle').textContent = s.title;
  $('seriesMeta').textContent = `${s.chapters.length} chapter${s.chapters.length === 1 ? '' : 's'} · ${fmtBytes(s.size)}`;
  const stats = seriesReadStats(s);
  const pct = s.chapters.length ? Math.round((stats.read / s.chapters.length) * 100) : 0;
  $('seriesProgressPill').textContent = `${pct}% read`;
  $('seriesBar').style.width = pct + '%';
  $('chapterListCount').textContent = `${s.chapters.length} downloaded chapter${s.chapters.length === 1 ? '' : 's'}`;

  const coverWrap = $('seriesCover');
  coverWrap.replaceChildren();
  coverWrap.appendChild(makeCover(s.cover, s.title, 'cover-fit'));

  const list = $('seriesChapters');
  list.innerHTML = '';
  s.chapters.forEach((ch, idx) => {
    const p = getProgress(s.key, ch.name);
    const read = chapterRead(s.key, ch);
    const percent = read ? 100 : Math.min(99, Math.max(0, Math.round(p.percent || 0)));
    const row = document.createElement('div');
    row.className = 'chapter-row' + (read ? ' read' : (percent > 0 ? ' in-progress' : ''));

    const idxEl = document.createElement('button');
    idxEl.type = 'button';
    idxEl.className = 'chapter-thumb';
    idxEl.textContent = String(idx + 1).padStart(2, '0');
    idxEl.setAttribute('aria-label', `Read ${prettyChapter(ch.title)}`);

    const info = document.createElement('div');
    info.className = 'chapter-info';
    const titleEl = document.createElement('button');
    titleEl.type = 'button';
    titleEl.className = 'chapter-title';
    titleEl.textContent = prettyChapter(ch.title);
    const sub = document.createElement('span');
    sub.className = 'chapter-sub';
    sub.textContent = `${fmtBytes(ch.size)} · ${read ? 'Read' : (percent > 0 ? `${percent}% read` : 'Unread')}`;
    const mini = document.createElement('div');
    mini.className = 'chapter-mini-bar';
    const mi = document.createElement('i');
    mi.style.width = percent + '%';
    mini.appendChild(mi);
    info.append(titleEl, sub, mini);

    const actions = document.createElement('div');
    actions.className = 'chapter-row-actions';
    const readBtn = document.createElement('button');
    readBtn.type = 'button';
    readBtn.className = 'btn-mini accent';
    readBtn.textContent = read ? 'REREAD' : (percent > 0 ? 'RESUME' : 'READ');
    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn-mini danger';
    delBtn.textContent = 'DELETE';

    const open = () => openReader(s, idx);
    idxEl.addEventListener('click', open);
    readBtn.addEventListener('click', open);
    titleEl.addEventListener('click', open);
    delBtn.addEventListener('click', async e => {
      e.stopPropagation();
      if (!confirm(`Delete ${prettyChapter(ch.title)}? This cannot be undone.`)) return;
      try {
        const res = await fetch('/api/delete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ series: s.key, chapter: ch.name })
        });
        if (!res.ok) throw new Error('Delete failed');
        await loadLibrary();
      } catch (err) {
        alert(err.message || 'Delete failed');
      }
    });
    actions.append(readBtn, delBtn);
    row.append(idxEl, info, actions);
    list.appendChild(row);
  });
}

/* ================= MANGA READER ================= */
const READER_WIDTHS = [560, 760, 1000, 1280];
let readerState = null;
let readerZoom = 1;
let readerDoc = null;
let readerObserver = null;

function destroyReaderDoc() {
  if (readerObserver) { readerObserver.disconnect(); readerObserver = null; }
  if (readerDoc) { try { readerDoc.destroy(); } catch (e) {} readerDoc = null; }
}

function saveReaderProgress() {
  if (!readerState || !readerState.pages) return;
  const s = readerState.series;
  const ch = s.chapters[readerState.chapterIndex];
  if (!ch) return;
  const prev = getProgress(s.key, ch.name);
  const percent = Math.min(100, Math.round(readerState.percent || 0));
  setProgress(s.key, ch.name, {
    page: readerState.currentPage || 1,
    percent,
    read: !!(prev.read || percent >= 95),
    updated: Date.now()
  });
}

function scheduleReaderSave() {
  if (!readerState || readerState.saveTimer) return;
  const st = readerState;
  st.saveTimer = setTimeout(() => {
    if (readerState !== st) return;
    st.saveTimer = null;
    saveReaderProgress();
  }, 400);
}

function scrollToReaderPage(n) {
  if (!readerState || !readerState.pageEls) return;
  const el = readerState.pageEls[n - 1];
  if (!el) return;
  const scroll = $('readerScroll');
  const top = el.getBoundingClientRect().top - scroll.getBoundingClientRect().top + scroll.scrollTop;
  scroll.scrollTop = Math.max(0, top);
}

async function openReader(series, chapterIndex) {
  if (!window.pdfjsLib) { alert('PDF reader failed to load.'); return; }
  const chapter = series.chapters[chapterIndex];
  if (!chapter) return;
  saveReaderProgress();
  destroyReaderDoc();
  const returnModal = (readerState && readerState.returnModal) || !$('seriesModal').classList.contains('hidden');
  readerState = {
    series, chapterIndex, pages: 0, currentPage: 1, percent: 0,
    pageEls: [], saveTimer: null, token: (readerState ? readerState.token : 0) + 1, returnModal
  };
  const token = readerState.token;
  const prev = getProgress(series.key, chapter.name);

  $('readerSeries').textContent = series.title;
  $('readerChapter').textContent = prettyChapter(chapter.title);
  $('readerPage').textContent = '… / …';
  $('readerBar').style.width = Math.min(100, prev.percent || 0) + '%';
  $('readerPrev').disabled = chapterIndex <= 0;
  $('readerNext').disabled = chapterIndex >= series.chapters.length - 1;
  $('reader').classList.remove('hidden');
  $('seriesModal').classList.add('hidden');
  document.body.classList.add('no-scroll');

  const scroll = $('readerScroll');
  const pagesEl = $('readerPages');
  pagesEl.replaceChildren();
  pagesEl.style.maxWidth = READER_WIDTHS[readerZoom] + 'px';
  $('readerZoomOut').disabled = readerZoom === 0;
  $('readerZoomIn').disabled = readerZoom === READER_WIDTHS.length - 1;
  scroll.scrollTop = 0;

  const loading = document.createElement('div');
  loading.className = 'reader-loading';
  loading.textContent = 'Loading chapter…';
  pagesEl.appendChild(loading);

  const url = '/pdfs/' + encodeURIComponent(series.key) + '/' + encodeURIComponent(chapter.name);
  let doc;
  try {
    doc = await pdfjsLib.getDocument(url).promise;
  } catch (e) {
    if (readerState && readerState.token === token) {
      loading.textContent = 'Could not open this PDF: ' + (e.message || e);
      loading.classList.add('error-text');
    }
    return;
  }
  if (!readerState || readerState.token !== token) { try { doc.destroy(); } catch (e) {} return; }
  readerDoc = doc;
  readerState.pages = doc.numPages;

  let pageObjs = [];
  try {
    pageObjs = await Promise.all(Array.from({ length: doc.numPages }, (_, i) => doc.getPage(i + 1)));
  } catch (e) { pageObjs = []; }
  if (!readerState || readerState.token !== token) return;

  pagesEl.replaceChildren();
  const pageEls = [];
  for (let n = 1; n <= doc.numPages; n++) {
    let ratio = 1.4;
    try {
      const vp = pageObjs[n - 1].getViewport({ scale: 1 });
      if (vp.width > 0) ratio = vp.height / vp.width;
    } catch (e) {}
    const el = document.createElement('div');
    el.className = 'reader-page';
    el.dataset.page = String(n);
    el.style.aspectRatio = `1 / ${ratio}`;
    const num = document.createElement('span');
    num.className = 'reader-page-num';
    num.textContent = String(n);
    el.appendChild(num);
    pagesEl.appendChild(el);
    pageEls.push(el);
  }

  const endCard = document.createElement('div');
  endCard.className = 'reader-end';
  const endTitle = document.createElement('div');
  endTitle.className = 'reader-end-title';
  endTitle.textContent = 'Chapter complete!';
  const endP = document.createElement('p');
  endP.textContent = `You finished ${prettyChapter(chapter.title)}.`;
  const endActions = document.createElement('div');
  endActions.className = 'reader-end-actions';
  if (chapterIndex < series.chapters.length - 1) {
    const next = document.createElement('button');
    next.type = 'button';
    next.className = 'btn-main';
    next.textContent = 'NEXT CHAPTER →';
    next.addEventListener('click', () => readerStep(1));
    endActions.appendChild(next);
  }
  const back = document.createElement('button');
  back.type = 'button';
  back.className = 'btn-stop';
  back.textContent = 'BACK TO SERIES';
  back.addEventListener('click', closeReader);
  endActions.appendChild(back);
  endCard.append(endTitle, endP, endActions);
  pagesEl.appendChild(endCard);

  readerState.pageEls = pageEls;
  $('readerPage').textContent = `1 / ${doc.numPages}`;

  readerObserver = new IntersectionObserver(entries => {
    entries.forEach(en => {
      if (en.isIntersecting) renderReaderPage(doc, parseInt(en.target.dataset.page, 10));
    });
  }, { root: scroll, rootMargin: '1500px 0px' });
  pageEls.forEach(el => readerObserver.observe(el));

  const targetPage = Math.min(Math.max(1, prev.page || 1), doc.numPages);
  requestAnimationFrame(() => {
    if (!readerState || readerState.token !== token) return;
    if (targetPage > 1) scrollToReaderPage(targetPage);
    onReaderScroll();
  });
}

async function renderReaderPage(doc, n) {
  if (!readerState || readerDoc !== doc || !readerState.pageEls) return;
  const el = readerState.pageEls[n - 1];
  if (!el || el.dataset.rendered === '1') return;
  el.dataset.rendered = '1';
  try {
    const page = await doc.getPage(n);
    if (!readerState || readerDoc !== doc) return;
    const base = page.getViewport({ scale: 1 });
    const cssW = Math.min(el.clientWidth || 760, 1280);
    const viewport = page.getViewport({ scale: cssW / base.width });
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let pxScale = dpr;
    const estPixels = viewport.width * dpr * viewport.height * dpr;
    const maxPixels = 6000000; // cap canvas memory on long webtoon strips / phones
    if (estPixels > maxPixels) pxScale *= Math.sqrt(maxPixels / estPixels);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(viewport.width * pxScale));
    canvas.height = Math.max(1, Math.floor(viewport.height * pxScale));
    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport, transform: [pxScale, 0, 0, pxScale, 0, 0] }).promise;
    if (!readerState || readerDoc !== doc) return;
    const img = document.createElement('img');
    img.alt = `Page ${n}`;
    img.decoding = 'async';
    img.src = canvas.toDataURL('image/jpeg', 0.9);
    const num = document.createElement('span');
    num.className = 'reader-page-num';
    num.textContent = String(n);
    el.replaceChildren(img, num);
    el.classList.add('rendered');
    onReaderScroll();
  } catch (e) {
    el.classList.remove('rendered');
    el.dataset.rendered = '';
    if (!el.querySelector('.reader-page-error')) {
      const msg = document.createElement('span');
      msg.className = 'reader-page-error';
      msg.textContent = 'Page failed to render';
      el.appendChild(msg);
    }
  }
}

function onReaderScroll() {
  if (!readerState || !readerState.pages) return;
  const scroll = $('readerScroll');
  const max = scroll.scrollHeight - scroll.clientHeight;
  const pct = max > 0 ? Math.min(100, Math.max(0, (scroll.scrollTop / max) * 100)) : 100;
  const mid = scroll.getBoundingClientRect().top + Math.min(140, scroll.clientHeight * 0.3);
  let cur = 1;
  (readerState.pageEls || []).forEach(el => {
    if (el.getBoundingClientRect().top <= mid) cur = parseInt(el.dataset.page, 10);
  });
  readerState.currentPage = cur;
  readerState.percent = pct;
  $('readerPage').textContent = `${cur} / ${readerState.pages}`;
  $('readerBar').style.width = pct + '%';
  scheduleReaderSave();
}

function readerStep(dir) {
  if (!readerState) return;
  const idx = readerState.chapterIndex + dir;
  if (idx < 0 || idx >= readerState.series.chapters.length) return;
  const series = readerState.series;
  saveReaderProgress();
  openReader(series, idx);
}

function closeReader() {
  if (!readerState) return;
  saveReaderProgress();
  if (readerState.saveTimer) clearTimeout(readerState.saveTimer);
  const returnModal = readerState.returnModal;
  destroyReaderDoc();
  readerState = null;
  $('reader').classList.add('hidden');
  $('readerPages').replaceChildren();
  if (returnModal && currentSeriesKey) {
    $('seriesModal').classList.remove('hidden');
    document.body.classList.add('no-scroll');
    renderSeriesModal();
  } else {
    document.body.classList.remove('no-scroll');
  }
  renderLibrary();
}

function zoomReader(delta) {
  readerZoom = Math.min(READER_WIDTHS.length - 1, Math.max(0, readerZoom + delta));
  $('readerPages').style.maxWidth = READER_WIDTHS[readerZoom] + 'px';
  $('readerZoomOut').disabled = readerZoom === 0;
  $('readerZoomIn').disabled = readerZoom === READER_WIDTHS.length - 1;
}

function showTab(name) {
  const btns = Array.from(document.querySelectorAll('[data-tab]')).filter(el => el.classList.contains('segmented-btn') || el.classList.contains('tab'));
  btns.forEach(t => {
    const active = t.dataset.tab === name;
    t.classList.toggle('active', active);
    t.setAttribute('aria-selected', active ? 'true' : 'false');
  });
  const home = $('tab-home');
  const lib = $('tab-library');
  if (home) home.classList.toggle('hidden', name !== 'home');
  if (lib) lib.classList.toggle('hidden', name !== 'library');
  const indicator = $('tabIndicator');
  const activeBtn = btns.find(t => t.dataset.tab === name);
  if (indicator && activeBtn) {
    const wrap = activeBtn.parentElement;
    const wrapRect = wrap.getBoundingClientRect();
    const r = activeBtn.getBoundingClientRect();
    indicator.style.width = r.width + 'px';
    indicator.style.transform = `translateX(${r.left - wrapRect.left - 4}px)`;
  }
}
window.addEventListener('resize', () => {
  const active = document.querySelector('.segmented-btn.active');
  if (active) showTab(active.dataset.tab);
});

/* ================= EVENTS ================= */
document.querySelectorAll('[data-tab].segmented-btn, [data-tab].tab').forEach(btn => btn.addEventListener('click', () => showTab(btn.dataset.tab)));
requestAnimationFrame(() => showTab('home'));
$('go').addEventListener('click', loadPreview);
$('url').addEventListener('keydown', e => { if (e.key === 'Enter') loadPreview(); });
$('refresh').addEventListener('click', loadLibrary);
$('librarySearch').addEventListener('input', e => { librarySearch = e.target.value; renderLibrary(); });
$('startDownload').addEventListener('click', startDownload);
$('stopDownload').addEventListener('click', stopDownload);
const stopStatus = $('stopDownloadStatus');
if (stopStatus) stopStatus.addEventListener('click', stopDownload);
$('selAll').addEventListener('click', () => setSelectionFor(() => true));
$('selNone').addEventListener('click', () => setSelectionFor(() => false));
$('selInvert').addEventListener('click', () => setSelectionFor(label => {
  const isHidden = label.classList.contains('hidden');
  return isHidden ? selected.has(label.dataset.url) : !selected.has(label.dataset.url);
}));
$('pickShown').addEventListener('click', () => setSelectionFor(label => !label.classList.contains('hidden')));
$('chapterFilter').addEventListener('input', applyFilter);

document.querySelectorAll('.sample-card[data-url]').forEach(btn => btn.addEventListener('click', () => {
  $('url').value = btn.dataset.url || '';
  previewMeta = { desc: btn.dataset.desc || '', rating: btn.dataset.rating || '' };
  window.scrollTo({ top: 0, behavior: 'smooth' });
  loadPreview();
}));

$('seriesClose').addEventListener('click', closeSeries);
document.querySelectorAll('[data-close-series]').forEach(el => el.addEventListener('click', closeSeries));
$('seriesContinue').addEventListener('click', () => {
  const s = library.find(x => x.key === currentSeriesKey);
  if (!s) return;
  const ch = chapterToResume(s);
  const idx = s.chapters.indexOf(ch);
  if (idx >= 0) openReader(s, idx);
});
$('seriesDelete').addEventListener('click', async () => {
  const s = library.find(x => x.key === currentSeriesKey);
  if (!s) return;
  if (!confirm(`Finished reading?\n\nDelete "${s.title}" (${s.chapters.length} chapters, ${fmtBytes(s.size)}) from your library? This cannot be undone.`)) return;
  try {
    const res = await fetch('/api/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ series: s.key })
    });
    if (!res.ok) throw new Error('Delete failed');
    closeSeries();
    await loadLibrary();
  } catch (e) {
    alert(e.message || 'Delete failed');
  }
});

$('readerBack').addEventListener('click', closeReader);
$('readerClose').addEventListener('click', closeReader);
$('readerPrev').addEventListener('click', () => readerStep(-1));
$('readerNext').addEventListener('click', () => readerStep(1));
$('readerZoomOut').addEventListener('click', () => zoomReader(-1));
$('readerZoomIn').addEventListener('click', () => zoomReader(1));
$('readerScroll').addEventListener('scroll', () => {
  if (!readerState || !readerState.pages || readerState.scrollRaf) return;
  readerState.scrollRaf = requestAnimationFrame(() => {
    if (!readerState) return;
    readerState.scrollRaf = 0;
    onReaderScroll();
  });
}, { passive: true });

document.addEventListener('keydown', e => {
  if ($('reader').classList.contains('hidden')) {
    if (e.key === 'Escape' && !$('seriesModal').classList.contains('hidden')) closeSeries();
    return;
  }
  if (e.key === 'Escape') { e.preventDefault(); closeReader(); }
  else if (e.key === 'ArrowLeft') { e.preventDefault(); readerStep(-1); }
  else if (e.key === 'ArrowRight') { e.preventDefault(); readerStep(1); }
  else if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomReader(1); }
  else if (e.key === '-') { e.preventDefault(); zoomReader(-1); }
});

setInterval(poll, 2000);
poll();
loadLibrary();
