const $ = (id) => document.getElementById(id);

if (window.pdfjsLib) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.min.js';
}

let preview = null;
let selected = new Set();
let previewLoading = false;
let previewMeta = { desc: '', rating: '' };
let previewMetaUrl = '';
let previewRequest = 0;
let previewAbort = null;
let previewTrigger = null;
const previewCache = new Map();
const PREVIEW_TTL = 5 * 60 * 1000;
let jobState = { running: false, stopping: false };
let sawRunning = false;

const CATALOG = new Map();
const normTitle = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const SEARCH_INDEX = [];
const SHELF_URLS = new Map();
let posterObserver = null;
const SHELF_PREVIEW_LIMIT = 10;

function observePoster(img) {
  if (!img || !img.dataset.src) return;
  if (posterObserver) posterObserver.observe(img);
  else {
    const src = img.dataset.src;
    img.removeAttribute('data-src');
    img.src = src;
  }
}

function makeSampleCard(item) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'sample-card';
  btn.dataset.url = item.u;
  btn.dataset.desc = item.d || '';
  btn.dataset.rating = item.r || '';

  const coverWrap = document.createElement('span');
  coverWrap.className = 'sample-cover';
  coverWrap.setAttribute('aria-hidden', 'true');
  if (item.c) {
    const img = document.createElement('img');
    img.className = 'sample-poster';
    img.dataset.src = item.c;
    img.alt = (item.t || '') + ' poster';
    img.loading = 'lazy';
    img.decoding = 'async';
    img.fetchPriority = 'low';
    img.onerror = () => img.remove();
    coverWrap.appendChild(img);
    observePoster(img);
  }

  const body = document.createElement('span');
  body.className = 'sample-body';
  const meta = document.createElement('span');
  meta.className = 'sample-meta';
  const tag = document.createElement('span');
  const gType = item.g || 'manga';
  tag.className = 'sample-tag ' + gType;
  tag.dataset.type = gType;
  tag.textContent = gType.toUpperCase();
  const src = document.createElement('span');
  src.className = 'sample-source';
  src.textContent = item.s || '';
  meta.appendChild(tag);
  meta.appendChild(src);

  const name = document.createElement('span');
  name.className = 'sample-name';
  name.textContent = item.t || 'Untitled';
  const desc = document.createElement('span');
  desc.className = 'sample-desc';
  desc.textContent = item.d || '';

  body.appendChild(meta);
  body.appendChild(name);
  body.appendChild(desc);
  btn.appendChild(coverWrap);
  btn.appendChild(body);
  return btn;
}

function openShelfInBrowse(shelfTitle) {
  initBrowse();
  browseState.shelf = shelfTitle || '';
  browseState.type = '';
  browseState.genre = '';
  browseState.source = '';
  browseState.letter = '';
  browseState.query = '';
  browseState.sort = 'trending';
  browseState.limit = BROWSE_PAGE;
  if ($('browseSearch')) $('browseSearch').value = '';
  if ($('browseSource')) $('browseSource').value = '';
  if ($('browseType')) $('browseType').value = '';
  if ($('browseSort')) $('browseSort').value = 'trending';
  const gWrap = $('browseGenres');
  if (gWrap) gWrap.querySelectorAll('.genre-chip').forEach(x => x.classList.toggle('active', x.dataset.genre === ''));
  const aWrap = $('browseAlpha');
  if (aWrap) aWrap.querySelectorAll('.alpha-btn').forEach(x => x.classList.toggle('active', x.dataset.letter === ''));
  showTab('browse');
  renderBrowse(true);
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function renderTopPicks(shelves) {
  const host = $('topPicksShelves');
  if (!host) return;
  host.innerHTML = '';
  const frag = document.createDocumentFragment();
  shelves.forEach(sh => {
    const items = Array.isArray(sh.items) ? sh.items : [];
    const shelf = document.createElement('div');
    shelf.className = 'shelf';

    const head = document.createElement('div');
    head.className = 'shelf-head';
    const h3 = document.createElement('h3');
    h3.className = 'shelf-title';
    h3.textContent = sh.title;
    const cnt = document.createElement('span');
    cnt.className = 'shelf-count';
    cnt.textContent = `${items.length} titles`;
    head.appendChild(h3);
    head.appendChild(cnt);

    const row = document.createElement('div');
    row.className = 'shelf-row';
    const cf = document.createDocumentFragment();
    items.slice(0, SHELF_PREVIEW_LIMIT).forEach(item => cf.appendChild(makeSampleCard(item)));
    row.appendChild(cf);

    shelf.appendChild(head);
    shelf.appendChild(row);

    const extra = items.length - SHELF_PREVIEW_LIMIT;
    if (extra > 0) {
      const wrap = document.createElement('div');
      wrap.className = 'shelf-more-wrap';
      const moreBtn = document.createElement('button');
      moreBtn.type = 'button';
      moreBtn.className = 'shelf-more-btn';
      moreBtn.textContent = `MORE (+${extra} TITLES) →`;
      moreBtn.addEventListener('click', () => openShelfInBrowse(sh.title));
      wrap.appendChild(moreBtn);
      shelf.appendChild(wrap);
    }

    frag.appendChild(shelf);
  });
  host.appendChild(frag);
}

async function loadCatalog() {
  try {
    const res = await fetch('/catalog.json?v=7');
    const data = await res.json();
    const shelves = Array.isArray(data && data.shelves) ? data.shelves : [];
    CATALOG.clear();
    SEARCH_INDEX.length = 0;
    SHELF_URLS.clear();
    let totalCards = 0;
    shelves.forEach(sh => {
      const shelfSet = new Set();
      (sh.items || []).forEach(it => {
        totalCards++;
        const url = it.u || '';
        if (!url) return;
        shelfSet.add(url);
        const title = it.t || '';
        const cur = CATALOG.get(url);
        if (!cur) {
          CATALOG.set(url, {
            title, desc: it.d || '', rating: it.r || '', rank: it.i || 0,
            names: new Set([title].filter(Boolean)),
            tag: (it.g || 'manga').toLowerCase(),
            genres: Array.isArray(it.k) ? it.k : [],
            source: it.s || '',
            cover: it.c || ''
          });
        } else {
          if (title) cur.names.add(title);
          if (!cur.desc && it.d) cur.desc = it.d;
          if (!cur.cover && it.c) cur.cover = it.c;
          if (Array.isArray(it.k) && it.k.length) {
            it.k.forEach(g => { if (!cur.genres.includes(g)) cur.genres.push(g); });
          }
        }
      });
      if (sh.title) SHELF_URLS.set(sh.title, shelfSet);
    });
    CATALOG.forEach((info, url) => {
      const names = Array.from(info.names).filter(Boolean);
      const primary = (names[0] || 'Untitled').replace(/\s+Manhwa$/i, '');
      const normNames = Array.from(new Set(names.map(normTitle).concat(normTitle(primary)).filter(Boolean)));
      SEARCH_INDEX.push({
        url, desc: info.desc || '', rating: info.rating || '', rank: info.rank || 0,
        tag: info.tag || '', genres: info.genres || [], source: info.source || '', cover: info.cover || '',
        title: primary, normPrimary: normTitle(primary), normNames, normAll: normNames.join(' ')
      });
    });
    renderTopPicks(shelves);
    CATALOG.clear();
    browseItemMap.clear();
    SEARCH_INDEX.forEach(item => browseItemMap.set(item.url, item));
    renderBrowseGenres();
    renderLibrary();
    const srcSel = $('browseSource');
    if (srcSel && srcSel.options.length <= 1) {
      const sources = Array.from(new Set(SEARCH_INDEX.map(e => e.source).filter(Boolean))).sort((a, b) => a.localeCompare(b));
      sources.forEach(src => {
        const opt = document.createElement('option');
        opt.value = src;
        opt.textContent = src;
        srcSel.appendChild(opt);
      });
    }
    const countEl = $('browseCount');
    if (countEl) countEl.textContent = String(SEARCH_INDEX.length);
    const briefNote = $('homeBriefNote');
    if (briefNote) briefNote.textContent = `${SEARCH_INDEX.length} unique titles · click to load`;
    const shelvesNote = $('homeShelvesNote');
    if (shelvesNote) shelvesNote.textContent = `${SEARCH_INDEX.length} unique titles · ${shelves.length} shelves · no duplicates`;
    if (!$('tab-browse').classList.contains('hidden')) renderBrowse(true);
    if ($('titleSearch') && $('titleSearch').value.trim()) renderSearchResults();
  } catch (e) {
    const host = $('topPicksShelves');
    if (host) host.innerHTML = '<div class="browse-empty">Could not load catalog.</div>';
  }
}

function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch (e) { return url; }
}

function openPreviewModal() {
  const el = $('preview');
  if (!el.classList.contains('hidden')) return;
  if (!el.contains(document.activeElement)) {
    const searchPanel = $('titleSearchPanel');
    previewTrigger = searchPanel && searchPanel.contains(document.activeElement) ? $('titleSearch') : document.activeElement;
  }
  el.classList.remove('hidden');
  document.body.classList.add('no-scroll');
  const close = $('previewClose');
  if (close) close.focus({ preventScroll: true });
}

function closePreview() {
  const el = $('preview');
  if (el.classList.contains('hidden')) return;
  if (previewAbort) previewAbort.abort();
  previewAbort = null;
  previewRequest++;
  previewLoading = false;
  el.classList.add('hidden');
  $('go').disabled = false;
  updateButtons();
  if ($('reader').classList.contains('hidden') && $('seriesModal').classList.contains('hidden')) {
    document.body.classList.remove('no-scroll');
  }
  if (previewTrigger && document.contains(previewTrigger)) previewTrigger.focus({ preventScroll: true });
  previewTrigger = null;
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
  const readBtn = $('readManga');
  if (readBtn) readBtn.disabled = previewLoading || !preview || !preview.chapters || !preview.chapters.length;
  const dlBtn = $('startDownload');
  if (dlBtn) {
    dlBtn.disabled = previewLoading || !preview || selected.size === 0;
    const label = jobState.running ? '＋ QUEUE DOWNLOAD' : 'START DOWNLOAD';
    if (!dlBtn.dataset.busy) dlBtn.innerHTML = `<span class="btn-icon">⬇</span> ${label}`;
  }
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

function previewMetaFor(url) {
  if (previewMetaUrl === url) return;
  const cat = CATALOG.get(url);
  previewMeta = cat ? { desc: cat.desc, rating: cat.rating } : { desc: '', rating: '' };
  previewMetaUrl = url;
}

function clearPoster() {
  const img = $('posterImg');
  img.onload = null;
  img.onerror = null;
  img.classList.add('hidden');
  img.removeAttribute('src');
}

function decodeEntities(str) {
  let s = String(str || '');
  if (!s.includes('&')) return s;
  const el = document.createElement('textarea');
  for (let i = 0; i < 2; i++) {
    el.innerHTML = s;
    const next = el.value;
    if (next === s) break;
    s = next;
  }
  return s;
}

const CHAPTER_PAGE = 50;
let chapterPage = 1;

async function loadPreview(cardInfo = null) {
  const input = $('url');
  const url = ((cardInfo && cardInfo.url) || input.value || '').trim();
  if (!/^https?:\/\//i.test(url)) {
    if (input && input.offsetParent !== null) {
      input.setCustomValidity('Enter a full http:// or https:// series URL.');
      input.reportValidity();
      input.focus();
    }
    return;
  }
  input.value = url;
  input.setCustomValidity('');
  if (cardInfo) {
    previewMeta = { desc: cardInfo.desc || '', rating: cardInfo.rating || '' };
    previewMetaUrl = url;
  } else {
    previewMetaFor(url);
  }
  openPreviewModal();

  const cached = previewCache.get(url);
  if (cached && Date.now() - cached.t < PREVIEW_TTL) {
    if (previewAbort) { previewAbort.abort(); previewAbort = null; }
    previewRequest++;
    previewLoading = false;
    $('go').disabled = false;
    if (cached.data.description && cached.data.description.length > (previewMeta.desc || '').length) {
      previewMeta.desc = cached.data.description;
    }
    preview = { url, title: cached.data.title, cover: cached.data.cover, chapters: cached.data.chapters };
    selected = new Set(preview.chapters.map(c => c.url));
    markViewedFromPreview(preview);
    renderPreview();
    return;
  }
  if (cached) previewCache.delete(url);

  if (previewAbort) previewAbort.abort();
  const reqId = ++previewRequest;
  const ac = new AbortController();
  previewAbort = ac;
  previewLoading = true;
  preview = null;
  selected = new Set();
  $('go').disabled = true;
  setPreviewBadge('running', 'LOADING');
  chapterPage = 1;
  $('seriesTitle').textContent = (cardInfo && cardInfo.title) || 'Scanning series…';
  $('previewDesc').textContent = decodeEntities(previewMeta.desc || '');
  $('chapterCountPill').textContent = 'Scanning…';
  $('selectedCount').textContent = '0 selected';
  $('sourcePill').textContent = (cardInfo && cardInfo.source) || hostOf(url);
  $('chapterList').innerHTML = '<div class="chapter-empty">Loading chapters…</div>';
  const pager = $('chapterPager');
  if (pager) pager.innerHTML = '';
  const img = $('posterImg');
  const fb = $('posterFallback');
  if (cardInfo && cardInfo.cover) {
    img.onload = () => { img.classList.remove('hidden'); fb.classList.add('hidden'); };
    img.onerror = () => { img.classList.add('hidden'); fb.classList.remove('hidden'); };
    img.decoding = 'async';
    img.src = cardInfo.cover;
  } else {
    clearPoster();
    fb.classList.remove('hidden');
    $('posterInitials').textContent = (cardInfo && cardInfo.title) ? twoInitials(cardInfo.title) : '…';
  }
  const ratingEl = $('previewRating');
  if (ratingEl) {
    ratingEl.textContent = previewMeta.rating ? `★ ${previewMeta.rating}` : '';
    ratingEl.style.display = previewMeta.rating ? '' : 'none';
  }
  updateButtons();

  try {
    const res = await fetch('/api/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
      signal: ac.signal
    });
    const data = await res.json().catch(() => ({}));
    if (reqId !== previewRequest) return;
    if (!res.ok || data.error) throw new Error(data.error || `Preview failed (${res.status})`);
    const fullDesc = (data.description || '').trim();
    if (fullDesc && fullDesc.length >= (previewMeta.desc || '').length) {
      previewMeta.desc = fullDesc;
    }
    preview = {
      url,
      title: data.title || (cardInfo && cardInfo.title) || 'Untitled',
      cover: data.cover || '',
      chapters: Array.isArray(data.chapters) ? data.chapters : []
    };
    previewCache.set(url, {
      t: Date.now(),
      data: { title: preview.title, cover: preview.cover, description: fullDesc, chapters: preview.chapters }
    });
    selected = new Set(preview.chapters.map(c => c.url));
    markViewedFromPreview(preview);
    renderPreview();
  } catch (e) {
    if (reqId !== previewRequest || (e && e.name === 'AbortError')) return;
    preview = null;
    setPreviewBadge('error', 'FAILED');
    $('seriesTitle').textContent = "Couldn't load series";
    $('chapterCountPill').textContent = '0 chapters';
    $('selectedCount').textContent = '0 selected';
    $('posterInitials').textContent = '!';
    clearPoster();
    $('posterFallback').classList.remove('hidden');
    const d = document.createElement('div');
    d.className = 'chapter-empty error-text';
    d.textContent = e.message || String(e);
    $('chapterList').innerHTML = '';
    $('chapterList').appendChild(d);
  } finally {
    if (reqId === previewRequest) {
      previewLoading = false;
      previewAbort = null;
      $('go').disabled = false;
      updateButtons();
    }
  }
}

function renderPreview() {
  setPreviewBadge(preview.chapters.length ? 'done' : 'error', preview.chapters.length ? 'READY' : 'NO CHAPTERS');
  $('seriesTitle').textContent = preview.title;
  $('sourcePill').textContent = hostOf(preview.url);
  $('posterInitials').textContent = twoInitials(preview.title);

  const descEl = $('previewDesc');
  if (descEl) descEl.textContent = decodeEntities(previewMeta.desc || '');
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
    img.classList.add('hidden');
    fb.classList.remove('hidden');
    img.decoding = 'async';
    img.src = `/api/cover?url=${encodeURIComponent(preview.cover)}&ref=${encodeURIComponent(preview.url)}`;
  } else {
    clearPoster();
    fb.classList.remove('hidden');
  }

  renderChapters();
  updateCounts();
  updateButtons();
  updatePreviewActionPills();
}

function updatePreviewActionPills() {
  const wBtn = $('wishlistBtn');
  const cBtn = $('completedBtn');
  const url = preview && preview.url ? preview.url : '';
  if (wBtn) {
    const wished = !!(url && isWishlisted(url));
    wBtn.textContent = wished ? '★ IN WISHLIST' : '☆ WISHLIST';
    wBtn.classList.toggle('active-wish', wished);
    wBtn.setAttribute('aria-pressed', wished ? 'true' : 'false');
    wBtn.disabled = !url;
  }
  if (cBtn) {
    const done = !!(url && isSeriesCompleted(url));
    cBtn.textContent = done ? '✓ COMPLETED' : '✓ MARK COMPLETED';
    cBtn.classList.toggle('active-done', done);
    cBtn.setAttribute('aria-pressed', done ? 'true' : 'false');
    cBtn.disabled = !url;
  }
}

function getFilteredChapters() {
  if (!preview || !preview.chapters.length) return [];
  const v = ($('chapterFilter') ? $('chapterFilter').value : '').trim();
  if (!v) return preview.chapters;
  const range = rangeFromFilter(v);
  const low = v.toLowerCase();
  return preview.chapters.filter(ch => {
    if (range) {
      const num = parseFloat(String(ch.number || '').replace('-', '.'));
      return Number.isFinite(num) && num >= range[0] && num <= range[1];
    }
    const label = String(ch.name || ch.url).replace(/^Chapter-/, 'Chapter ').toLowerCase();
    return label.includes(low);
  });
}

function renderChapterPager(totalPages) {
  const pager = $('chapterPager');
  if (!pager) return;
  pager.innerHTML = '';
  if (totalPages <= 1) return;

  const addBtn = (text, page, { disabled = false, active = false } = {}) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'pager-btn' + (active ? ' active' : '');
    b.textContent = text;
    b.disabled = disabled;
    if (!disabled && !active) {
      b.addEventListener('click', () => {
        chapterPage = page;
        renderChapters();
      });
    }
    pager.appendChild(b);
  };

  const addDots = () => {
    const s = document.createElement('span');
    s.className = 'pager-ellipsis';
    s.textContent = '…';
    pager.appendChild(s);
  };

  addBtn('‹', chapterPage - 1, { disabled: chapterPage <= 1 });

  // Always show: 1, 2, 3 (or around current), ellipsis, and last page
  const pages = new Set([1, totalPages]);
  if (chapterPage <= 3) {
    pages.add(2);
    pages.add(3);
  } else if (chapterPage >= totalPages - 2) {
    pages.add(totalPages - 2);
    pages.add(totalPages - 1);
  } else {
    pages.add(chapterPage - 1);
    pages.add(chapterPage);
    pages.add(chapterPage + 1);
  }

  const sorted = Array.from(pages).filter(p => p >= 1 && p <= totalPages).sort((a, b) => a - b);
  let prev = 0;
  sorted.forEach(p => {
    if (prev && p - prev > 1) addDots();
    addBtn(String(p), p, { active: p === chapterPage });
    prev = p;
  });

  addBtn('›', chapterPage + 1, { disabled: chapterPage >= totalPages });
}

function renderChapters() {
  const list = $('chapterList');
  list.innerHTML = '';
  const filtered = getFilteredChapters();
  if (!filtered.length) {
    const d = document.createElement('div');
    d.className = 'chapter-empty';
    d.textContent = preview && preview.chapters.length ? 'No chapters match your filter.' : 'No chapters found for this URL.';
    list.appendChild(d);
    renderChapterPager(0);
    updateCounts();
    return;
  }

  const totalPages = Math.max(1, Math.ceil(filtered.length / CHAPTER_PAGE));
  if (chapterPage > totalPages) chapterPage = totalPages;
  if (chapterPage < 1) chapterPage = 1;
  const start = (chapterPage - 1) * CHAPTER_PAGE;
  const slice = filtered.slice(start, start + CHAPTER_PAGE);

  const frag = document.createDocumentFragment();
  slice.forEach(ch => {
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
  renderChapterPager(totalPages);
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
  chapterPage = 1;
  renderChapters();
}

function setSelectionFor(pred) {
  if (!preview || !preview.chapters.length) return;
  const filteredSet = new Set(getFilteredChapters().map(c => c.url));
  preview.chapters.forEach(ch => {
    const on = pred(ch, filteredSet.has(ch.url));
    if (on) selected.add(ch.url);
    else selected.delete(ch.url);
  });
  renderChapters();
  updateCounts();
  updateButtons();
  updatePreviewActionPills();
}

function updatePreviewActionPills() {
  const wBtn = $('wishlistBtn');
  const cBtn = $('completedBtn');
  const url = preview && preview.url ? preview.url : '';
  if (wBtn) {
    const wished = !!(url && isWishlisted(url));
    wBtn.textContent = wished ? '★ IN WISHLIST' : '☆ WISHLIST';
    wBtn.classList.toggle('active-wish', wished);
    wBtn.setAttribute('aria-pressed', wished ? 'true' : 'false');
    wBtn.disabled = !url;
  }
  if (cBtn) {
    const done = !!(url && isSeriesCompleted(url));
    cBtn.textContent = done ? '✓ COMPLETED' : '✓ MARK COMPLETED';
    cBtn.classList.toggle('active-done', done);
    cBtn.setAttribute('aria-pressed', done ? 'true' : 'false');
    cBtn.disabled = !url;
  }
}

async function startDownload() {
  if (!preview || selected.size === 0) return;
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
  const dlBtn = $('startDownload');
  dlBtn.disabled = true;
  dlBtn.dataset.busy = '1';
  try {
    const res = await fetch('/api/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: preview.url,
        title: preview.title || '',
        chapters: [...selected],
        page_from,
        page_to,
        quality: $('quality').value,
        make_book: $('makeBook').checked
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) throw new Error(data.error || `Start failed (${res.status})`);
    if (data.queued) {
      $('statusText').textContent = `Queued "${preview.title || 'series'}" at position #${data.position || 1}.`;
      setBadge('running', 'QUEUED');
    } else {
      jobState = { running: true, stopping: false };
    }
    delete dlBtn.dataset.busy;
    updateButtons();
    poll();
  } catch (e) {
    delete dlBtn.dataset.busy;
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
    const logText = (s.log || []).length ? (s.log || []).slice(-60).join('\n') : 'No activity yet.';
    if ($('log').textContent !== logText) $('log').textContent = logText;
    $('go').disabled = previewLoading;

    const qLen = Array.isArray(s.queue) ? s.queue.length : 0;
    const qBadge = $('queueBadge');
    const clearQBtn = $('clearQueueBtn');
    if (qBadge) {
      qBadge.textContent = `${qLen} QUEUED`;
      qBadge.classList.toggle('hidden', qLen === 0);
    }
    if (clearQBtn) clearQBtn.classList.toggle('hidden', qLen === 0);

    const fLen = Array.isArray(s.failed) ? s.failed.length : 0;
    const retryBtn = $('retryFailedBtn');
    if (retryBtn) {
      retryBtn.textContent = `↻ RETRY FAILED (${fLen})`;
      retryBtn.classList.toggle('hidden', s.running || fLen === 0);
    }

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
  return String(title || '').replace(/\.(?:pdf|cbz)$/i, '').replace(/^Chapter-0*(\d)/i, 'Chapter $1');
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

function makeCover(coverUrl, title, cls, fallbackUrl = '') {
  const wrap = document.createElement('div');
  wrap.className = cls;
  const fb = document.createElement('div');
  fb.className = 'cover-fallback';
  fb.textContent = twoInitials(title);
  const first = coverUrl || fallbackUrl;
  let triedFallback = !coverUrl;
  if (first) {
    const img = document.createElement('img');
    img.alt = title + ' cover';
    img.loading = 'lazy';
    img.decoding = 'async';
    img.onload = () => { fb.classList.add('hidden'); };
    img.onerror = () => {
      if (!triedFallback && fallbackUrl && fallbackUrl !== first) {
        triedFallback = true;
        img.src = fallbackUrl;
        return;
      }
      img.remove();
      fb.classList.remove('hidden');
    };
    img.src = first;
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

const VIEWED_STORAGE_KEY = 'manga2pdf.viewed.v1';
const WISHLIST_STORAGE_KEY = 'manga2pdf.wishlist.v1';

function toCoverProxyUrl(cover, refUrl) {
  if (!cover) return '';
  if (String(cover).startsWith('/')) return cover;
  return `/api/cover?url=${encodeURIComponent(cover)}&ref=${encodeURIComponent(refUrl || '')}`;
}

function getViewedList() {
  try {
    const arr = JSON.parse(localStorage.getItem(VIEWED_STORAGE_KEY) || '[]');
    return Array.isArray(arr) ? arr : [];
  } catch (e) { return []; }
}

function setViewedList(arr) {
  try { localStorage.setItem(VIEWED_STORAGE_KEY, JSON.stringify(arr.slice(0, 100))); } catch (e) {}
  scheduleBackupSync();
}

function isSeriesCompleted(url) {
  if (!url) return false;
  return getViewedList().some(x => x.url === url && !!x.completed);
}

function upsertViewedEntry(patch) {
  if (!patch || !patch.url) return;
  const list = getViewedList();
  const idx = list.findIndex(x => x.url === patch.url);
  const prev = idx >= 0 ? list[idx] : {};
  const merged = Object.assign({}, prev, patch, { updated: Date.now() });
  if (idx >= 0) list.splice(idx, 1);
  list.unshift(merged);
  setViewedList(list);
  renderLibrary();
  updatePreviewActionPills();
}

function toggleSeriesCompleted(item) {
  if (!item || !item.url) return;
  const list = getViewedList();
  const prev = list.find(x => x.url === item.url);
  const nextDone = !(prev && prev.completed);
  upsertViewedEntry({
    url: item.url,
    title: item.title || (prev && prev.title) || 'Untitled',
    cover: toCoverProxyUrl(item.cover, item.url) || (prev && prev.cover) || '',
    source: item.source || (prev && prev.source) || hostOf(item.url),
    chaptersTotal: Number(item.chaptersTotal || (prev && prev.chaptersTotal) || 0),
    completed: nextDone
  });
}

function removeViewedEntry(url) {
  const list = getViewedList().filter(x => x.url !== url);
  setViewedList(list);
  renderLibrary();
  updatePreviewActionPills();
}

function clearViewedEntries() {
  setViewedList([]);
  renderLibrary();
  updatePreviewActionPills();
}

function getWishlist() {
  try {
    const arr = JSON.parse(localStorage.getItem(WISHLIST_STORAGE_KEY) || '[]');
    return Array.isArray(arr) ? arr : [];
  } catch (e) { return []; }
}

function setWishlist(arr) {
  try { localStorage.setItem(WISHLIST_STORAGE_KEY, JSON.stringify(arr.slice(0, 500))); } catch (e) {}
}

function isWishlisted(url) {
  if (!url) return false;
  return getWishlist().some(x => x.url === url);
}

function toggleWishlist(item) {
  if (!item || !item.url) return;
  const list = getWishlist();
  const idx = list.findIndex(x => x.url === item.url);
  if (idx >= 0) {
    list.splice(idx, 1);
  } else {
    list.unshift({
      url: item.url,
      title: item.title || 'Untitled',
      cover: toCoverProxyUrl(item.cover, item.url),
      source: item.source || hostOf(item.url),
      chaptersTotal: Number(item.chaptersTotal || 0),
      updated: Date.now()
    });
  }
  setWishlist(list);
  scheduleBackupSync();
  renderLibrary();
  updatePreviewActionPills();
}

function removeWishlistEntry(url) {
  setWishlist(getWishlist().filter(x => x.url !== url));
  scheduleBackupSync();
  renderLibrary();
  updatePreviewActionPills();
}

function clearWishlistEntries() {
  setWishlist([]);
  scheduleBackupSync();
  renderLibrary();
  updatePreviewActionPills();
}

function buildBackupPayload() {
  const viewed = getViewedList();
  const wishlist = getWishlist();
  const progress = {};
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(PROGRESS_PREFIX)) {
        try { progress[k] = JSON.parse(localStorage.getItem(k) || '{}'); } catch (e) {}
      }
    }
  } catch (e) {}
  return {
    app: 'Manga2PDF',
    version: 1,
    exportedAt: new Date().toISOString(),
    wishlist,
    viewed,
    progress,
    bookmarks: getReaderBookmarks()
  };
}

let _backupSyncTimer = null;
function scheduleBackupSync() {
  clearTimeout(_backupSyncTimer);
  _backupSyncTimer = setTimeout(() => {
    try {
      const payload = buildBackupPayload();
      fetch('/api/backup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      }).catch(() => {});
    } catch (e) {}
  }, 1500);
}

async function hydrateBackupIfEmpty() {
  try {
    if (getWishlist().length > 0 || getViewedList().length > 0) return;
    const res = await fetch('/api/backup');
    if (!res.ok) return;
    const data = await res.json().catch(() => null);
    if (!data || typeof data !== 'object') return;
    let changed = false;
    if (Array.isArray(data.wishlist) && data.wishlist.length) {
      setWishlist(data.wishlist); changed = true;
    }
    if (Array.isArray(data.viewed) && data.viewed.length) {
      try { localStorage.setItem(VIEWED_STORAGE_KEY, JSON.stringify(data.viewed)); } catch (e) {}
      changed = true;
    }
    if (data.progress && typeof data.progress === 'object') {
      Object.entries(data.progress).forEach(([k, v]) => {
        if (k.startsWith(PROGRESS_PREFIX) && v && typeof v === 'object') {
          try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {}
        }
      });
    }
    if (changed) renderLibrary();
  } catch (e) {}
}

function exportLibraryJson() {
  const payload = buildBackupPayload();
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href;
  a.download = `manga2pdf-library-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 1500);
  const btn = $('exportLibraryJson');
  if (btn) {
    const orig = btn.textContent;
    btn.textContent = '✓ SAVED JSON';
    setTimeout(() => { btn.textContent = orig; }, 2200);
  }
}

async function importLibraryJsonFile(file) {
  if (!file) return;
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch (e) {
    alert('Invalid JSON backup file.');
    return;
  }
  if (!data || typeof data !== 'object' || (!Array.isArray(data.viewed) && !Array.isArray(data.wishlist) && (!data.progress || typeof data.progress !== 'object'))) {
    alert('Unrecognized Manga2PDF backup format.');
    return;
  }

  let restored = 0;
  if (Array.isArray(data.wishlist)) {
    const map = new Map();
    [...getWishlist(), ...data.wishlist].forEach(item => {
      if (!item || !item.url) return;
      const prev = map.get(item.url);
      if (!prev || (item.updated || 0) >= (prev.updated || 0)) {
        map.set(item.url, Object.assign({}, prev || {}, item));
      }
    });
    const mergedWish = Array.from(map.values()).sort((a, b) => (b.updated || 0) - (a.updated || 0));
    setWishlist(mergedWish);
    restored += data.wishlist.length;
  }

  if (Array.isArray(data.viewed)) {
    const map = new Map();
    [...getViewedList(), ...data.viewed].forEach(item => {
      if (!item || !item.url) return;
      const prev = map.get(item.url);
      if (!prev) {
        map.set(item.url, item);
      } else {
        const newer = (item.updated || 0) >= (prev.updated || 0) ? item : prev;
        const older = newer === item ? prev : item;
        map.set(item.url, Object.assign({}, older, newer, {
          completed: !!(prev.completed || item.completed)
        }));
      }
    });
    const mergedViewed = Array.from(map.values()).sort((a, b) => (b.updated || 0) - (a.updated || 0));
    setViewedList(mergedViewed);
    restored += data.viewed.length;
  }

  if (data.progress && typeof data.progress === 'object') {
    Object.entries(data.progress).forEach(([k, val]) => {
      if (!k.startsWith(PROGRESS_PREFIX) || !val || typeof val !== 'object') return;
      try {
        const cur = JSON.parse(localStorage.getItem(k) || 'null');
        if (!cur || (val.updated || 0) >= (cur.updated || 0) || (val.percent || 0) > (cur.percent || 0)) {
          localStorage.setItem(k, JSON.stringify(val));
        }
        restored += 1;
      } catch (e) {}
    });
  }

  renderLibrary();
  updatePreviewActionPills();
  const btn = $('importLibraryJson');
  if (btn) {
    const orig = btn.textContent;
    btn.textContent = `✓ LOADED (${restored})`;
    setTimeout(() => { btn.textContent = orig; }, 2500);
  }
}

function markViewedFromPreview(pv) {
  if (!pv || !pv.url) return;
  upsertViewedEntry({
    url: pv.url,
    title: pv.title || 'Untitled',
    cover: toCoverProxyUrl(pv.cover, pv.url),
    source: hostOf(pv.url),
    chaptersTotal: Array.isArray(pv.chapters) ? pv.chapters.length : 0
  });
}

async function openViewedInStream(entry) {
  if (!entry || !entry.url) return;
  $('url').value = entry.url;
  const cached = previewCache.get(entry.url);
  let pv = cached && Date.now() - cached.t < PREVIEW_TTL
    ? { url: entry.url, title: cached.data.title, cover: cached.data.cover, chapters: cached.data.chapters }
    : null;
  if (!pv) {
    try {
      const res = await fetch('/api/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: entry.url })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.error) throw new Error(data.error || `Preview failed (${res.status})`);
      pv = {
        url: entry.url,
        title: data.title || entry.title || 'Untitled',
        cover: data.cover || '',
        chapters: Array.isArray(data.chapters) ? data.chapters : []
      };
      previewCache.set(entry.url, {
        t: Date.now(),
        data: { title: pv.title, cover: pv.cover, description: data.description || '', chapters: pv.chapters }
      });
    } catch (e) {
      alert(e.message || 'Could not load series chapters.');
      return;
    }
  }
  if (!pv.chapters.length) { alert('No chapters found for this series.'); return; }
  preview = pv;
  selected = new Set(pv.chapters.map(c => c.url));
  let idx = 0;
  if (entry.lastChapterUrl) {
    const found = pv.chapters.findIndex(c => c.url === entry.lastChapterUrl);
    if (found >= 0) idx = found;
  } else if (Number.isFinite(entry.lastChapterIdx) && entry.lastChapterIdx >= 0 && entry.lastChapterIdx < pv.chapters.length) {
    idx = entry.lastChapterIdx;
  }
  openStreamReader(pv, idx);
}

function resolveSeriesCover(series) {
  if (series && series.cover) return series.cover;
  const nt = normTitle((series && series.title) || '');
  if (!nt) return '';
  const vHit = getViewedList().find(v => v.cover && normTitle(v.title) === nt);
  if (vHit) return vHit.cover;
  const cHit = SEARCH_INDEX.find(e => e.cover && (e.normPrimary === nt || e.normNames.includes(nt) || e.normPrimary.includes(nt.slice(0, 18))));
  return cHit ? cHit.cover : '';
}

function renderLibrary() {
  updateLibraryStatsBar();
  const viewed = getViewedList();
  const wishlist = getWishlist();
  const viewedByUrl = new Map(viewed.map(v => [v.url, v]));
  const uniqueTracked = new Set([...viewed.map(v => v.url), ...wishlist.map(w => w.url)]).size;
  const count = $('libCount');
  if (count) count.textContent = String(library.length + uniqueTracked);

  const q = librarySearch.trim().toLowerCase();

  // 0. Render Wishlist section
  const wGrid = $('wishlistLibrary');
  const wCount = $('wishlistCount');
  const clearWishBtn = $('clearWishlist');
  if (wCount) wCount.textContent = `${wishlist.length} series`;
  if (clearWishBtn) clearWishBtn.classList.toggle('hidden', wishlist.length === 0);
  if (wGrid) {
    wGrid.innerHTML = '';
    const wList = q ? wishlist.filter(w => (w.title || '').toLowerCase().includes(q)) : wishlist;
    if (!wishlist.length) {
      const d = document.createElement('div');
      d.className = 'empty-stash';
      d.textContent = 'No wishlisted manga yet. Open any series and tap ☆ WISHLIST to save it for later.';
      wGrid.appendChild(d);
    } else if (!wList.length) {
      const d = document.createElement('div');
      d.className = 'empty-stash';
      d.textContent = 'No wishlisted series match your search.';
      wGrid.appendChild(d);
    } else {
      wList.forEach(w => {
        const vEntry = viewedByUrl.get(w.url);
        const pct = vEntry ? Math.min(100, Math.max(0, Math.round(vEntry.percent || 0))) : 0;
        const isCompleted = !!(vEntry && vEntry.completed);
        const isHalf = !!(vEntry && !isCompleted && ((vEntry.page || 0) > 0 || pct > 0));

        const card = document.createElement('article');
        card.className = 'series-card';
        card.tabIndex = 0;
        card.setAttribute('role', 'button');
        card.setAttribute('aria-label', `Open ${w.title}`);

        const main = document.createElement('div');
        main.className = 'series-card-main';

        const badgesRow = document.createElement('div');
        badgesRow.className = 'series-badges-row';
        const wishBadge = document.createElement('span');
        wishBadge.className = 'series-serial wish-tag';
        wishBadge.textContent = '★ WISHLIST';
        badgesRow.appendChild(wishBadge);
        if (isCompleted) {
          const cb = document.createElement('span');
          cb.className = 'series-serial completed';
          cb.textContent = '✓ COMPLETED';
          badgesRow.appendChild(cb);
        } else if (isHalf) {
          const hb = document.createElement('span');
          hb.className = 'series-serial half';
          hb.textContent = `HALF-READ · ${pct}%`;
          badgesRow.appendChild(hb);
        }

        const body = document.createElement('div');
        body.className = 'series-body';
        const h3 = document.createElement('h3');
        h3.textContent = w.title || 'Untitled';
        const meta = document.createElement('p');
        meta.className = 'series-meta';
        const chTotal = w.chaptersTotal ? `${w.chaptersTotal} chapters` : '';
        meta.textContent = [w.source || hostOf(w.url), chTotal].filter(Boolean).join(' · ');

        const bar = document.createElement('div');
        bar.className = 'mini-bar';
        const fill = document.createElement('i');
        fill.style.width = (isCompleted ? 100 : pct) + '%';
        bar.appendChild(fill);

        const ptxt = document.createElement('p');
        ptxt.className = 'series-progress-text';
        ptxt.textContent = isCompleted
          ? (vEntry.lastChapterName ? `Completed · ${vEntry.lastChapterName}` : 'Series completed')
          : (vEntry && vEntry.lastChapterName
            ? `${vEntry.lastChapterName}${vEntry.pages ? ` · Page ${vEntry.page || 1} / ${vEntry.pages}` : ''} (${pct}%)`
            : 'Saved to Wishlist');
        body.append(badgesRow, h3, meta, bar, ptxt);

        const cover = resolveSeriesCover(w);
        main.append(makeCover(cover, w.title || 'M', 'series-cover'), body);

        const footer = document.createElement('div');
        footer.className = 'series-card-footer';
        const readBtn = document.createElement('button');
        readBtn.type = 'button';
        readBtn.className = 'lib-btn primary';
        readBtn.textContent = isHalf ? '▶ CONTINUE' : (isCompleted ? '↻ REREAD' : '📖 READ');
        readBtn.addEventListener('click', e => {
          e.stopPropagation();
          openViewedInStream(vEntry || w);
        });

        const pvBtn = document.createElement('button');
        pvBtn.type = 'button';
        pvBtn.className = 'lib-btn secondary';
        pvBtn.textContent = 'PREVIEW';
        pvBtn.addEventListener('click', e => {
          e.stopPropagation();
          loadPreview({ url: w.url, title: w.title, cover, source: w.source });
        });

        const rmBtn = document.createElement('button');
        rmBtn.type = 'button';
        rmBtn.className = 'lib-btn icon-del';
        rmBtn.textContent = '✕';
        rmBtn.setAttribute('aria-label', `Remove ${w.title} from wishlist`);
        rmBtn.addEventListener('click', e => { e.stopPropagation(); removeWishlistEntry(w.url); });
        footer.append(readBtn, pvBtn, rmBtn);

        card.append(main, footer);
        const go = () => openViewedInStream(vEntry || w);
        card.addEventListener('click', go);
        card.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
        wGrid.appendChild(card);
      });
    }
  }

  // 1. Render Viewed, Half-Read & Completed section
  const vGrid = $('viewedLibrary');
  const vCount = $('viewedCount');
  const clearBtn = $('clearViewed');
  const completedTotal = viewed.filter(v => !!v.completed).length;
  if (vCount) vCount.textContent = completedTotal ? `${viewed.length} series · ${completedTotal} completed` : `${viewed.length} series`;
  if (clearBtn) clearBtn.classList.toggle('hidden', viewed.length === 0);
  if (vGrid) {
    vGrid.innerHTML = '';
    const vList = q ? viewed.filter(v => (v.title || '').toLowerCase().includes(q)) : viewed;
    if (!viewed.length) {
      const d = document.createElement('div');
      d.className = 'empty-stash';
      d.textContent = 'No viewed, half-read, or completed manga yet. Open any title or click 📖 READ MANGA to track your reading here.';
      vGrid.appendChild(d);
    } else if (!vList.length) {
      const d = document.createElement('div');
      d.className = 'empty-stash';
      d.textContent = 'No viewed series match your search.';
      vGrid.appendChild(d);
    } else {
      vList.forEach(v => {
        const pct = Math.min(100, Math.max(0, Math.round(v.percent || 0)));
        const isCompleted = !!v.completed;
        const isDone = !!(v.read || pct >= 95);
        const isHalf = !isCompleted && !isDone && ((v.page || 0) > 0 || pct > 0);
        const wished = isWishlisted(v.url);

        const card = document.createElement('article');
        card.className = 'series-card';
        card.tabIndex = 0;
        card.setAttribute('role', 'button');
        card.setAttribute('aria-label', `Resume ${v.title}`);

        const main = document.createElement('div');
        main.className = 'series-card-main';

        const badgesRow = document.createElement('div');
        badgesRow.className = 'series-badges-row';
        const badge = document.createElement('span');
        badge.className = 'series-serial ' + (isCompleted ? 'completed' : (isHalf ? 'half' : 'viewed'));
        badge.textContent = isCompleted ? '✓ COMPLETED' : (isDone ? 'READ' : (isHalf ? `HALF-READ · ${pct}%` : 'VIEWED'));
        badgesRow.appendChild(badge);
        if (wished) {
          const wb = document.createElement('span');
          wb.className = 'series-serial wish-tag';
          wb.textContent = '★ WISHLIST';
          badgesRow.appendChild(wb);
        }

        const body = document.createElement('div');
        body.className = 'series-body';
        const h3 = document.createElement('h3');
        h3.textContent = v.title || 'Untitled';
        const meta = document.createElement('p');
        meta.className = 'series-meta';
        const chTotal = v.chaptersTotal ? `${v.chaptersTotal} chapters` : '';
        meta.textContent = [v.source || hostOf(v.url), chTotal].filter(Boolean).join(' · ');

        const bar = document.createElement('div');
        bar.className = 'mini-bar';
        const fill = document.createElement('i');
        fill.style.width = (isCompleted ? 100 : pct) + '%';
        bar.appendChild(fill);

        const ptxt = document.createElement('p');
        ptxt.className = 'series-progress-text';
        if (isCompleted && !v.lastChapterName) {
          ptxt.textContent = chTotal ? `Completed · ${chTotal}` : 'Series completed';
        } else if (v.lastChapterName) {
          const pgPart = v.pages ? ` · Page ${v.page || 1} / ${v.pages}` : '';
          ptxt.textContent = isCompleted ? `Completed · ${v.lastChapterName}` : `${v.lastChapterName}${pgPart} (${pct}%)`;
        } else {
          ptxt.textContent = 'Viewed · Not started reading';
        }
        body.append(badgesRow, h3, meta, bar, ptxt);

        const cover = resolveSeriesCover(v);
        main.append(makeCover(cover, v.title || 'M', 'series-cover'), body);

        const footer = document.createElement('div');
        footer.className = 'series-card-footer';
        const contBtn = document.createElement('button');
        contBtn.type = 'button';
        contBtn.className = 'lib-btn primary';
        contBtn.textContent = isCompleted || isDone ? '↻ REREAD' : (isHalf ? '▶ CONTINUE' : '📖 READ');
        contBtn.addEventListener('click', e => { e.stopPropagation(); openViewedInStream(v); });

        const pvBtn = document.createElement('button');
        pvBtn.type = 'button';
        pvBtn.className = 'lib-btn secondary';
        pvBtn.textContent = 'PREVIEW';
        pvBtn.addEventListener('click', e => {
          e.stopPropagation();
          loadPreview({ url: v.url, title: v.title, cover, source: v.source });
        });

        const rmBtn = document.createElement('button');
        rmBtn.type = 'button';
        rmBtn.className = 'lib-btn icon-del';
        rmBtn.textContent = '✕';
        rmBtn.setAttribute('aria-label', `Remove ${v.title} from viewed`);
        rmBtn.addEventListener('click', e => { e.stopPropagation(); removeViewedEntry(v.url); });
        footer.append(contBtn, pvBtn, rmBtn);

        card.append(main, footer);
        const go = () => openViewedInStream(v);
        card.addEventListener('click', go);
        card.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
        vGrid.appendChild(card);
      });
    }
  }

  // 2. Render Downloaded PDF section
  const dCount = $('downloadedCount');
  if (dCount) dCount.textContent = `${library.length} series`;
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
    d.textContent = 'No downloaded PDF series yet. Load any title and click START DOWNLOAD to save PDFs offline!';
    grid.appendChild(d);
    return;
  }
  const list = q ? library.filter(s => s.title.toLowerCase().includes(q)) : library;
  if (!list.length) {
    const d = document.createElement('div');
    d.className = 'empty-stash';
    d.textContent = 'No downloaded series match your search.';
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

    const main = document.createElement('div');
    main.className = 'series-card-main';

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
    body.append(serialEl, h3, meta, bar, ptxt);

    const catalogCover = resolveSeriesCover({ title: s.title });
    const cover = s.cover || catalogCover;
    main.append(makeCover(cover, s.title, 'series-cover', catalogCover), body);

    const footer = document.createElement('div');
    footer.className = 'series-card-footer';
    const readBtn = document.createElement('button');
    readBtn.type = 'button';
    readBtn.className = 'lib-btn primary';
    readBtn.textContent = '▶ READ OFFLINE';
    readBtn.addEventListener('click', e => {
      e.stopPropagation();
      const ch = chapterToResume(s);
      const idx = s.chapters.indexOf(ch);
      openReader(s, Math.max(0, idx));
    });
    const chBtn = document.createElement('button');
    chBtn.type = 'button';
    chBtn.className = 'lib-btn secondary';
    chBtn.textContent = 'CHAPTERS';
    chBtn.addEventListener('click', e => { e.stopPropagation(); openSeries(s.key); });
    footer.append(readBtn, chBtn);

    card.append(main, footer);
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

const seriesTotalFetch = new Set();

function resolveDownloadedMeta(s) {
  const nt = normTitle((s && s.title) || '');
  const vHit = nt ? getViewedList().find(v => normTitle(v.title) === nt) : null;
  const wHit = nt ? getWishlist().find(w => normTitle(w.title) === nt) : null;
  const cHit = nt ? SEARCH_INDEX.find(e => e.normPrimary === nt || e.normNames.includes(nt) || (nt.length >= 12 && (e.normPrimary.includes(nt) || nt.includes(e.normPrimary)))) : null;
  const url = (s && s.url) || (vHit && vHit.url) || (wHit && wHit.url) || (cHit && cHit.url) || '';
  const cachedPv = url ? previewCache.get(url) : null;
  const totalChapters = Number(
    (s && s.totalChapters)
    || (cachedPv && cachedPv.data && Array.isArray(cachedPv.data.chapters) && cachedPv.data.chapters.length)
    || (vHit && vHit.chaptersTotal)
    || (wHit && wHit.chaptersTotal)
    || 0
  );
  return {
    url,
    totalChapters,
    desc: (cHit && cHit.desc) || '',
    rating: (cHit && cHit.rating) || '',
    cover: (s && s.cover) || (cHit && cHit.cover) || (vHit && vHit.cover) || (wHit && wHit.cover) || ''
  };
}

function maybeHydrateDownloadedTotal(s, url) {
  if (!url || !s || seriesTotalFetch.has(url)) return;
  seriesTotalFetch.add(url);
  fetch('/api/preview', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url })
  })
    .then(r => r.json().catch(() => ({})))
    .then(data => {
      const chs = Array.isArray(data.chapters) ? data.chapters : [];
      if (!chs.length) return;
      previewCache.set(url, {
        t: Date.now(),
        data: { title: data.title || s.title, cover: data.cover || '', description: data.description || '', chapters: chs }
      });
      s.totalChapters = chs.length;
      if (currentSeriesKey === s.key) renderSeriesModal();
    })
    .catch(() => {});
}

function renderSeriesModal() {
  const s = library.find(x => x.key === currentSeriesKey);
  if (!s) { closeSeries(); return; }
  const dlMeta = resolveDownloadedMeta(s);
  $('seriesModalTitle').textContent = s.title;
  $('seriesMeta').textContent = `${s.chapters.length} chapter${s.chapters.length === 1 ? '' : 's'} · ${fmtBytes(s.size)}`;
  const stats = seriesReadStats(s);
  const pct = s.chapters.length ? Math.round((stats.read / s.chapters.length) * 100) : 0;
  $('seriesProgressPill').textContent = `${pct}% read`;
  $('seriesBar').style.width = pct + '%';

  const dlCount = s.chapters.length;
  const totalOut = dlMeta.totalChapters;
  $('chapterListCount').textContent = totalOut > 0
    ? `${dlCount} downloaded chapter${dlCount === 1 ? '' : 's'} out of ${totalOut} chapters`
    : `${dlCount} downloaded chapter${dlCount === 1 ? '' : 's'}`;
  if (!totalOut && dlMeta.url) maybeHydrateDownloadedTotal(s, dlMeta.url);

  const viewBtn = $('seriesViewTitle');
  if (viewBtn) {
    viewBtn.disabled = !dlMeta.url;
    viewBtn.title = dlMeta.url ? 'View full title page & all chapters' : 'Title URL unavailable for this downloaded series';
  }

  const coverWrap = $('seriesCover');
  coverWrap.replaceChildren();
  const fallbackCover = resolveSeriesCover({ title: s.title });
  coverWrap.appendChild(makeCover(s.cover || fallbackCover, s.title, 'cover-fit', fallbackCover));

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
const AUTO_SCROLL_SPEED_KEY = 'manga2pdf.autoScrollSpeed';
const AUTO_SCROLL_PX_BASE = 72; // px/sec at 1x speed
let readerState = null;
let readerZoom = 1;
let readerDoc = null;
let readerObserver = null;

const autoScroll = {
  enabled: false,
  speed: (() => {
    try {
      const v = parseFloat(localStorage.getItem(AUTO_SCROLL_SPEED_KEY) || '1');
      return [0.5, 1, 1.5, 2, 3].includes(v) ? v : 1;
    } catch (e) { return 1; }
  })(),
  hoverPaused: false,
  hoverReverse: false,
  clickReverse: false,
  clickPaused: false,
  touchPaused: false,
  wheelPauseUntil: 0,
  ended: false,
  atTop: false,
  carry: 0,
  raf: 0,
  lastTs: 0,
  guideTimer: null,
};

function isAutoReversing() {
  return !!(autoScroll.hoverReverse || autoScroll.clickReverse);
}

function isAutoPaused() {
  if (isAutoReversing()) {
    return !!(autoScroll.touchPaused || performance.now() < autoScroll.wheelPauseUntil);
  }
  return !!(
    autoScroll.hoverPaused ||
    autoScroll.clickPaused ||
    autoScroll.touchPaused ||
    autoScroll.ended ||
    performance.now() < autoScroll.wheelPauseUntil
  );
}

function updateAutoScrollUI() {
  const btn = $('readerAutoBtn');
  const toggle = $('readerAutoToggle');
  const revZone = $('readerRevZone');
  const revPill = $('readerRevPill');
  const zone = $('readerHoldZone');
  const pill = $('readerHoldPill');
  const reversing = autoScroll.enabled && isAutoReversing() && !isAutoPaused();
  const paused = autoScroll.enabled && isAutoPaused();

  if (btn) {
    btn.classList.toggle('active', autoScroll.enabled && !paused && !reversing);
    btn.classList.toggle('reversing', reversing);
    btn.classList.toggle('paused', autoScroll.enabled && paused);
    if (!autoScroll.enabled) {
      btn.textContent = '▶ AUTO ▾';
    } else if (reversing) {
      btn.textContent = autoScroll.atTop ? '▲ TOP ▾' : `▲ ${autoScroll.speed}× ▾`;
    } else if (autoScroll.ended) {
      btn.textContent = '✓ END ▾';
    } else if (paused) {
      btn.textContent = `⏸ ${autoScroll.speed}× ▾`;
    } else {
      btn.textContent = `▶ ${autoScroll.speed}× ▾`;
    }
  }
  if (toggle) {
    toggle.classList.toggle('on', autoScroll.enabled);
    toggle.textContent = autoScroll.enabled ? 'ON' : 'OFF';
    toggle.setAttribute('aria-pressed', autoScroll.enabled ? 'true' : 'false');
  }
  document.querySelectorAll('#readerAutoSpeeds .auto-speed-chip').forEach(ch => {
    ch.classList.toggle('active', parseFloat(ch.dataset.speed) === autoScroll.speed);
  });
  if (revZone) {
    revZone.classList.toggle('hidden', !autoScroll.enabled);
    revZone.classList.toggle('is-reversing', reversing);
  }
  if (revPill) {
    revPill.classList.toggle('hidden', !reversing);
    if (reversing) {
      revPill.textContent = autoScroll.atTop
        ? '▲ AT TOP OF CHAPTER'
        : (autoScroll.clickReverse ? '▲ SCROLLING UP · TAP TOP TO STOP' : '▲ SCROLLING UP · MOVE DOWN TO RESUME');
    }
  }
  if (zone) {
    zone.classList.toggle('hidden', !autoScroll.enabled);
    zone.classList.toggle('is-paused', paused && !autoScroll.ended && !reversing);
  }
  if (pill) {
    const showPill = autoScroll.enabled && !reversing && (autoScroll.hoverPaused || autoScroll.clickPaused || autoScroll.touchPaused);
    pill.classList.toggle('hidden', !showPill);
    if (showPill) {
      if (autoScroll.touchPaused) pill.textContent = '⏸ HOLDING TO PAUSE';
      else if (autoScroll.clickPaused) pill.textContent = '⏸ PAUSED · CLICK BOTTOM TO RESUME';
      else pill.textContent = '⏸ PAUSED · MOVE UP TO RESUME';
    }
  }
  const sr = $('speedReadout');
  if (sr) sr.textContent = `${autoScroll.speed}×`;
  syncWakeLock();
}

function stopAutoScrollLoop() {
  if (autoScroll.raf) {
    cancelAnimationFrame(autoScroll.raf);
    autoScroll.raf = 0;
  }
  autoScroll.lastTs = 0;
  autoScroll.carry = 0;
}

function resetAutoScrollHolds() {
  autoScroll.hoverPaused = false;
  autoScroll.hoverReverse = false;
  autoScroll.clickReverse = false;
  autoScroll.clickPaused = false;
  autoScroll.touchPaused = false;
  autoScroll.wheelPauseUntil = 0;
  autoScroll.ended = false;
  autoScroll.atTop = false;
  autoScroll.carry = 0;
}

function tickAutoScroll(ts) {
  autoScroll.raf = 0;
  if (!autoScroll.enabled || !readerState || $('reader').classList.contains('hidden')) {
    stopAutoScrollLoop();
    return;
  }
  if (!autoScroll.lastTs) autoScroll.lastTs = ts;
  const dt = Math.min(0.1, Math.max(0, (ts - autoScroll.lastTs) / 1000));
  autoScroll.lastTs = ts;

  const scroll = $('readerScroll');
  if (scroll && !isAutoPaused() && readerState.pages) {
    const maxTop = Math.max(0, scroll.scrollHeight - scroll.clientHeight);
    if (isAutoReversing()) {
      autoScroll.ended = false;
      if (scroll.scrollTop <= 1) {
        if (!autoScroll.atTop) { autoScroll.atTop = true; updateAutoScrollUI(); }
      } else {
        if (autoScroll.atTop) { autoScroll.atTop = false; updateAutoScrollUI(); }
        const dist = AUTO_SCROLL_PX_BASE * autoScroll.speed * dt + autoScroll.carry;
        const step = Math.floor(dist);
        autoScroll.carry = dist - step;
        if (step >= 1) scroll.scrollTop = Math.max(0, scroll.scrollTop - step);
      }
    } else if (scroll.scrollTop >= maxTop - 2 && maxTop > 0) {
      autoScroll.atTop = false;
      if (!autoScroll.ended) {
        autoScroll.ended = true;
        updateAutoScrollUI();
        maybeStartChapterChain();
      }
    } else if (maxTop > 0) {
      autoScroll.atTop = false;
      const dist = AUTO_SCROLL_PX_BASE * autoScroll.speed * dt + autoScroll.carry;
      const step = Math.floor(dist);
      autoScroll.carry = dist - step;
      if (step >= 1) scroll.scrollTop = Math.min(maxTop, scroll.scrollTop + step);
    }
  }
  autoScroll.raf = requestAnimationFrame(tickAutoScroll);
}

function setAutoScrollEnabled(on) {
  autoScroll.enabled = !!on;
  resetAutoScrollHolds();
  if (autoScroll.enabled) {
    const zone = $('readerHoldZone');
    const revZone = $('readerRevZone');
    clearTimeout(autoScroll.guideTimer);
    if (zone) { zone.classList.remove('hidden'); zone.classList.add('flash-guide'); }
    if (revZone) { revZone.classList.remove('hidden'); revZone.classList.add('flash-guide'); }
    autoScroll.guideTimer = setTimeout(() => {
      if (zone) zone.classList.remove('flash-guide');
      if (revZone) revZone.classList.remove('flash-guide');
    }, 1400);
    if (!autoScroll.raf) autoScroll.raf = requestAnimationFrame(tickAutoScroll);
  } else {
    stopAutoScrollLoop();
  }
  updateAutoScrollUI();
}

const READER_PREFS_KEY = 'm2p:readerPrefs';
const READER_BOOKMARKS_KEY = 'm2p:bookmarks';
const readerPrefs = (() => {
  try {
    const p = JSON.parse(localStorage.getItem(READER_PREFS_KEY) || '{}');
    return {
      autoNext: !!p.autoNext,
      trimGaps: !!p.trimGaps,
      warmTint: !!p.warmTint,
      brightness: Number.isFinite(p.brightness) ? Math.min(100, Math.max(55, p.brightness)) : 100
    };
  } catch (e) {
    return { autoNext: false, trimGaps: false, warmTint: false, brightness: 100 };
  }
})();

function saveReaderPrefs() {
  try { localStorage.setItem(READER_PREFS_KEY, JSON.stringify(readerPrefs)); } catch (e) {}
}

function getReaderBookmarks() {
  try {
    const arr = JSON.parse(localStorage.getItem(READER_BOOKMARKS_KEY) || '[]');
    return Array.isArray(arr) ? arr : [];
  } catch (e) { return []; }
}

function setReaderBookmarks(arr) {
  try { localStorage.setItem(READER_BOOKMARKS_KEY, JSON.stringify(arr.slice(0, 80))); } catch (e) {}
  scheduleBackupSync();
}

let _readerToastTimer = null;
function showReaderToast(msg) {
  const el = $('readerToast');
  if (!el) return;
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(_readerToastTimer);
  _readerToastTimer = setTimeout(() => el.classList.add('hidden'), 1800);
}

let _wakeLockSentinel = null;
async function syncWakeLock() {
  const want = autoScroll.enabled && !isAutoPaused() && readerState && !$('reader').classList.contains('hidden');
  if (want && !_wakeLockSentinel && navigator.wakeLock && typeof navigator.wakeLock.request === 'function') {
    try {
      _wakeLockSentinel = await navigator.wakeLock.request('screen');
      _wakeLockSentinel.addEventListener('release', () => { _wakeLockSentinel = null; });
    } catch (e) {}
  } else if (!want && _wakeLockSentinel) {
    try { await _wakeLockSentinel.release(); } catch (e) {}
    _wakeLockSentinel = null;
  }
}

let _chainTimer = null;
let _chainSecs = 0;
function cancelChapterChain() {
  if (_chainTimer) { clearInterval(_chainTimer); _chainTimer = null; }
  _chainSecs = 0;
  const pill = $('readerChainPill');
  if (pill) pill.classList.add('hidden');
}

function maybeStartChapterChain() {
  if (!readerPrefs.autoNext || _chainTimer || !readerState) return;
  const s = readerState.series;
  if (!s || !Array.isArray(s.chapters) || readerState.chapterIndex >= s.chapters.length - 1) return;
  const pill = $('readerChainPill');
  const txt = $('readerChainText');
  _chainSecs = 3;
  if (txt) txt.textContent = `Next chapter in ${_chainSecs}s…`;
  if (pill) pill.classList.remove('hidden');
  _chainTimer = setInterval(() => {
    _chainSecs -= 1;
    if (_chainSecs <= 0) {
      cancelChapterChain();
      if (readerState && !$('reader').classList.contains('hidden')) {
        readerStep(1);
      }
    } else if (txt) {
      txt.textContent = `Next chapter in ${_chainSecs}s…`;
    }
  }, 1000);
}

function applyReaderPrefsUI() {
  const setPill = (id, on) => {
    const el = $(id);
    if (!el) return;
    el.classList.toggle('on', !!on);
    el.textContent = on ? 'ON' : 'OFF';
    el.setAttribute('aria-pressed', on ? 'true' : 'false');
  };
  setPill('prefAutoNext', readerPrefs.autoNext);
  setPill('prefTrimGaps', readerPrefs.trimGaps);
  setPill('prefWarmTint', readerPrefs.warmTint);
  const fitKey = readerState && readerState.series ? (readerState.series.key || readerState.series.url || readerState.series.title) : '';
  const fitOn = getSeriesFitHeight(fitKey);
  setPill('prefFitHeight', fitOn);
  const pagesEl = $('readerPages');
  if (pagesEl) {
    pagesEl.classList.toggle('trim-gaps', readerPrefs.trimGaps);
    pagesEl.classList.toggle('fit-height', fitOn);
  }
  const scroll = $('readerScroll');
  if (scroll) scroll.style.filter = readerPrefs.brightness < 100 ? `brightness(${readerPrefs.brightness}%)` : '';
  const slider = $('prefBrightness');
  if (slider) slider.value = String(readerPrefs.brightness);
  const bv = $('brightnessVal');
  if (bv) bv.textContent = `${readerPrefs.brightness}%`;
  const warm = $('readerWarmOverlay');
  if (warm) warm.classList.toggle('hidden', !readerPrefs.warmTint);
}

function renderReaderBookmarks() {
  const host = $('readerBookmarksList');
  if (!host || !readerState || !readerState.series) return;
  const skey = readerState.series.key || readerState.series.url || readerState.series.title;
  const list = getReaderBookmarks().filter(b => b.seriesKey === skey);
  if (!list.length) {
    host.classList.add('hidden');
    host.replaceChildren();
    return;
  }
  host.classList.remove('hidden');
  host.replaceChildren(...list.slice(0, 8).map(bm => {
    const row = document.createElement('div');
    row.className = 'reader-bm-row';
    const jump = document.createElement('button');
    jump.type = 'button';
    jump.className = 'reader-bm-jump';
    jump.textContent = `★ ${prettyChapter(bm.chapterTitle).slice(0, 18)} · p.${bm.page}`;
    jump.addEventListener('click', async () => {
      closeAutoMenu();
      const s = readerState.series;
      if (bm.chapterIndex !== readerState.chapterIndex && bm.chapterIndex < s.chapters.length) {
        if (readerState.mode === 'stream') await openStreamReader(s, bm.chapterIndex);
        else await openReader(s, bm.chapterIndex);
      }
      setTimeout(() => scrollToReaderPage(bm.page), 180);
    });
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'reader-bm-del';
    del.textContent = '✕';
    del.addEventListener('click', () => {
      setReaderBookmarks(getReaderBookmarks().filter(x => x.id !== bm.id));
      renderReaderBookmarks();
    });
    row.append(jump, del);
    return row;
  }));
}

function addCurrentPageBookmark() {
  if (!readerState || !readerState.series) return;
  const s = readerState.series;
  const ch = s.chapters[readerState.chapterIndex];
  if (!ch) return;
  const skey = s.key || s.url || s.title;
  const page = readerState.currentPage || 1;
  const list = getReaderBookmarks().filter(b => !(b.seriesKey === skey && b.chapterIndex === readerState.chapterIndex && b.page === page));
  list.unshift({
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    seriesKey: skey,
    seriesTitle: s.title,
    chapterIndex: readerState.chapterIndex,
    chapterTitle: ch.title || ch.name || `Ch. ${readerState.chapterIndex + 1}`,
    page,
    updated: Date.now()
  });
  setReaderBookmarks(list);
  renderReaderBookmarks();
  showReaderToast(`★ Bookmarked page ${page}`);
}

function updateLibraryStatsBar() {
  const el = $('libStatsText');
  if (!el) return;
  let chRead = 0;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith(PROGRESS_PREFIX)) continue;
      const obj = JSON.parse(localStorage.getItem(k) || '{}');
      if (obj && obj.read) chRead++;
    }
  } catch (e) {}
  const completed = getViewedList().filter(x => x.completed).length;
  const bms = (typeof getReaderBookmarks === 'function' ? getReaderBookmarks() : []).length;
  el.textContent = `${chRead} chapter${chRead === 1 ? '' : 's'} read · ${completed} completed · ${bms} bookmark${bms === 1 ? '' : 's'}`;
}

const FIT_MODE_KEY = 'm2p:fitMode';
function getSeriesFitHeight(key) {
  if (!key) return false;
  try {
    const map = JSON.parse(localStorage.getItem(FIT_MODE_KEY) || '{}');
    return !!map[key];
  } catch (e) { return false; }
}
function setSeriesFitHeight(key, on) {
  if (!key) return;
  try {
    const map = JSON.parse(localStorage.getItem(FIT_MODE_KEY) || '{}');
    if (on) map[key] = 1;
    else delete map[key];
    localStorage.setItem(FIT_MODE_KEY, JSON.stringify(map));
  } catch (e) {}
}

function setReaderBarHidden(hide) {
  const bar = document.querySelector('.reader-bar');
  const menuOpen = $('readerAutoMenu') && !$('readerAutoMenu').classList.contains('hidden');
  if (!bar) return;
  if (hide && !menuOpen) bar.classList.add('bar-hidden');
  else bar.classList.remove('bar-hidden');
}

function nudgeAutoSpeed(delta) {
  const next = Math.min(5, Math.max(0.25, Math.round((autoScroll.speed + delta) * 4) / 4));
  setAutoScrollSpeed(next);
  showReaderToast(`Speed ${next}×`);
}

function setAutoScrollSpeed(val) {
  const sp = parseFloat(val);
  if (!Number.isFinite(sp) || sp <= 0) return;
  autoScroll.speed = Math.min(5, Math.max(0.25, sp));
  try { localStorage.setItem(AUTO_SCROLL_SPEED_KEY, String(autoScroll.speed)); } catch (e) {}
  updateAutoScrollUI();
}

function closeAutoMenu() {
  const menu = $('readerAutoMenu');
  const btn = $('readerAutoBtn');
  if (menu) menu.classList.add('hidden');
  if (btn) btn.setAttribute('aria-expanded', 'false');
}

function destroyReaderDoc() {
  if (readerObserver) { readerObserver.disconnect(); readerObserver = null; }
  if (readerDoc) { try { readerDoc.destroy(); } catch (e) {} readerDoc = null; }
}

function saveReaderProgress() {
  if (!readerState || !readerState.pages) return;
  const s = readerState.series;
  const ch = s.chapters[readerState.chapterIndex];
  if (!ch) return;
  const key = s.key || ('stream:' + (s.url || s.title));
  const chId = ch.name || ch.url;
  const prev = getProgress(key, chId);
  const percent = Math.min(100, Math.round(readerState.percent || 0));
  const readDone = !!(prev.read || percent >= 95);
  setProgress(key, chId, {
    page: readerState.currentPage || 1,
    percent,
    read: readDone,
    updated: Date.now()
  });
  if (readerState.mode === 'stream' && s.url) {
    const isFinalCh = Array.isArray(s.chapters) && readerState.chapterIndex >= s.chapters.length - 1;
    const completedNow = isSeriesCompleted(s.url) || !!(isFinalCh && readDone);
    upsertViewedEntry({
      url: s.url,
      title: s.title || 'Untitled',
      cover: toCoverProxyUrl(s.cover, s.url),
      source: hostOf(s.url),
      chaptersTotal: Array.isArray(s.chapters) ? s.chapters.length : 0,
      lastChapterIdx: readerState.chapterIndex,
      lastChapterUrl: ch.url,
      lastChapterName: prettyChapter(ch.name || ch.title || ch.url),
      page: readerState.currentPage || 1,
      pages: readerState.pages || 0,
      percent,
      read: readDone,
      completed: completedNow
    });
  }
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

function populateReaderJump(chapters, activeIdx, onJump) {
  const sel = $('readerChapterJump');
  if (!sel) return;
  const row = sel.closest('.reader-chapter-row');
  if (!Array.isArray(chapters) || chapters.length <= 1) {
    sel.classList.add('hidden');
    if (row) row.classList.remove('has-jump');
    sel.replaceChildren();
    sel.onchange = null;
    return;
  }
  const frag = document.createDocumentFragment();
  chapters.forEach((ch, idx) => {
    const opt = document.createElement('option');
    opt.value = String(idx);
    opt.textContent = prettyChapter(ch.title || ch.name || `Ch. ${idx + 1}`).slice(0, 38);
    if (idx === activeIdx) opt.selected = true;
    frag.appendChild(opt);
  });
  sel.replaceChildren(frag);
  sel.classList.remove('hidden');
  if (row) row.classList.add('has-jump');
  sel.onchange = () => {
    const idx = parseInt(sel.value, 10);
    if (Number.isFinite(idx) && idx !== activeIdx) onJump(idx);
  };
}

async function openReader(series, chapterIndex) {
  const chapter = series.chapters[chapterIndex];
  if (!chapter) return;
  const isCbz = chapter.format === 'cbz' || /\.cbz$/i.test(chapter.name || '');
  if (!isCbz && !window.pdfjsLib) { alert('PDF reader failed to load.'); return; }
  saveReaderProgress();
  destroyReaderDoc();
  const returnModal = (readerState && readerState.returnModal) || !$('seriesModal').classList.contains('hidden');
  readerState = {
    series, chapterIndex, pages: 0, currentPage: 1, percent: 0,
    pageEls: [], saveTimer: null, token: (readerState ? readerState.token : 0) + 1, returnModal, isCbz
  };
  const token = readerState.token;
  const prev = getProgress(series.key, chapter.name);

  $('readerSeries').textContent = series.title;
  $('readerChapter').textContent = prettyChapter(chapter.title);
  populateReaderJump(series.chapters, chapterIndex, idx => openReader(series, idx));
  applyReaderPrefsUI();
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
  loading.textContent = isCbz ? 'Opening CBZ archive…' : 'Loading chapter…';
  pagesEl.appendChild(loading);

  if (isCbz) {
    let entries = [];
    try {
      const r = await fetch(`/api/cbz_pages?series=${encodeURIComponent(series.key)}&chapter=${encodeURIComponent(chapter.name)}`);
      const data = await r.json().catch(() => ({}));
      if (!r.ok || data.error) throw new Error(data.error || `HTTP ${r.status}`);
      entries = Array.isArray(data.pages) ? data.pages : [];
    } catch (e) {
      if (readerState && readerState.token === token) {
        loading.textContent = 'Could not open CBZ: ' + (e.message || e);
        loading.classList.add('error-text');
      }
      return;
    }
    if (!readerState || readerState.token !== token) return;
    if (!entries.length) {
      loading.textContent = 'No images found inside this CBZ archive.';
      loading.classList.add('error-text');
      return;
    }
    readerState.pages = entries.length;
    pagesEl.replaceChildren();
    const pageEls = entries.map((entry, idx) => {
      const el = document.createElement('div');
      el.className = 'reader-page stream-slot';
      el.dataset.page = String(idx + 1);
      const num = document.createElement('span');
      num.className = 'reader-page-num';
      num.textContent = String(idx + 1);
      const img = document.createElement('img');
      img.alt = `Page ${idx + 1}`;
      img.loading = idx < 4 ? 'eager' : 'lazy';
      img.decoding = 'async';
      img.src = `/api/cbz_page?series=${encodeURIComponent(series.key)}&chapter=${encodeURIComponent(chapter.name)}&entry=${encodeURIComponent(entry)}`;
      img.addEventListener('load', () => { el.classList.add('rendered'); });
      el.append(img, num);
      pagesEl.appendChild(el);
      return el;
    });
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
    $('readerPage').textContent = `1 / ${entries.length}`;
    const targetPage = Math.min(Math.max(1, prev.page || 1), entries.length);
    requestAnimationFrame(() => {
      if (!readerState || readerState.token !== token) return;
      if (targetPage > 1) scrollToReaderPage(targetPage);
      onReaderScroll();
    });
    return;
  }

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
  if (readerState.mode === 'stream' && readerState.pages > 40 && readerState.pageEls) {
    for (let i = 0; i < readerState.pageEls.length; i++) {
      const pNum = i + 1;
      if (Math.abs(pNum - cur) <= 22) continue;
      const el = readerState.pageEls[i];
      if (!el || el.dataset.loaded !== '1' || !el.classList.contains('rendered')) continue;
      const h = el.offsetHeight;
      if (h > 40) el.style.minHeight = h + 'px';
      el.dataset.loaded = '';
      el.classList.remove('rendered');
      const hint = document.createElement('span');
      hint.className = 'reader-stream-hint';
      hint.textContent = `Page ${pNum} / ${readerState.pages}`;
      const num = document.createElement('span');
      num.className = 'reader-page-num';
      num.textContent = String(pNum);
      el.replaceChildren(hint, num);
    }
  }
}

function renderReaderEndCard(pagesEl, series, chapterIndex, chapterLabel) {
  const endCard = document.createElement('div');
  endCard.className = 'reader-end';
  const endTitle = document.createElement('div');
  endTitle.className = 'reader-end-title';
  endTitle.textContent = 'Chapter complete!';
  const endP = document.createElement('p');
  endP.textContent = `You finished ${chapterLabel}.`;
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
  back.textContent = readerState && readerState.returnPreview ? 'BACK TO PREVIEW' : 'BACK TO SERIES';
  back.addEventListener('click', closeReader);
  endActions.appendChild(back);
  endCard.append(endTitle, endP, endActions);
  pagesEl.appendChild(endCard);
}

const STREAM_PREFETCH = 3;

function prefetchStreamAhead(st, fromIndex) {
  if (!readerState || readerState.token !== st.token || !st.images) return;
  for (let i = fromIndex + 1; i <= Math.min(st.images.length - 1, fromIndex + STREAM_PREFETCH); i++) {
    const el = st.pageEls[i];
    if (!el || el.dataset.loaded === '1' || el.dataset.prefetched === '1') continue;
    el.dataset.prefetched = '1';
    const pre = new Image();
    pre.src = `/api/page?url=${encodeURIComponent(st.images[i])}&ref=${encodeURIComponent(st.chapterUrl)}`;
  }
}

function loadStreamPage(st, idx) {
  if (!readerState || readerState.token !== st.token || !st.pageEls) return;
  const el = st.pageEls[idx];
  if (!el || el.dataset.loaded === '1') return;
  el.dataset.loaded = '1';
  const pageNum = idx + 1;
  const src = `/api/page?url=${encodeURIComponent(st.images[idx])}&ref=${encodeURIComponent(st.chapterUrl)}`;

  const img = document.createElement('img');
  img.alt = `Page ${pageNum}`;
  img.decoding = 'async';
  img.onload = () => {
    if (!readerState || readerState.token !== st.token) return;
    el.style.aspectRatio = 'auto';
    el.classList.add('rendered');
    const hint = el.querySelector('.reader-stream-hint');
    if (hint) hint.remove();
    prefetchStreamAhead(st, idx);
    onReaderScroll();
  };
  img.onerror = () => {
    if (!readerState || readerState.token !== st.token) return;
    el.dataset.loaded = '';
    el.classList.remove('rendered');
    const hint = el.querySelector('.reader-stream-hint');
    if (hint) {
      hint.textContent = `Page ${pageNum} failed to load — tap to retry`;
      hint.classList.add('error-text');
      hint.style.cursor = 'pointer';
      hint.onclick = () => { img.remove(); hint.textContent = `Buffering page ${pageNum}…`; hint.classList.remove('error-text'); loadStreamPage(st, idx); };
    }
  };
  img.src = src;
  el.prepend(img);
}

async function openStreamReader(series, chapterIndex) {
  const chapter = series.chapters[chapterIndex];
  if (!chapter) return;
  saveReaderProgress();
  destroyReaderDoc();
  const returnPreview = (readerState && readerState.returnPreview) || !$('preview').classList.contains('hidden');
  const chLabel = prettyChapter(chapter.name || chapter.title || chapter.url);
  const storeKey = 'stream:' + (series.url || series.title);
  const prev = getProgress(storeKey, chapter.url);

  const st = {
    mode: 'stream',
    series,
    chapterIndex,
    chapterUrl: chapter.url,
    images: [],
    pages: 0,
    currentPage: 1,
    percent: 0,
    pageEls: [],
    saveTimer: null,
    token: (readerState ? readerState.token : 0) + 1,
    returnModal: false,
    returnPreview
  };
  readerState = st;
  const token = st.token;

  $('readerSeries').textContent = series.title;
  $('readerChapter').textContent = chLabel;
  populateReaderJump(series.chapters, chapterIndex, idx => openStreamReader(series, idx));
  applyReaderPrefsUI();
  $('readerPage').textContent = '… / …';
  $('readerBar').style.width = Math.min(100, prev.percent || 0) + '%';
  $('readerPrev').disabled = chapterIndex <= 0;
  $('readerNext').disabled = chapterIndex >= series.chapters.length - 1;
  $('reader').classList.remove('hidden');
  $('preview').classList.add('hidden');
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
  loading.textContent = `Buffering ${chLabel}…`;
  pagesEl.appendChild(loading);

  let images = [];
  try {
    const res = await fetch('/api/chapter_images', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: chapter.url })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) throw new Error(data.error || `Failed (${res.status})`);
    images = Array.isArray(data.images) ? data.images : [];
    if (!images.length) throw new Error('No pages found for this chapter.');
  } catch (e) {
    if (readerState && readerState.token === token) {
      pagesEl.replaceChildren();
      const box = document.createElement('div');
      box.className = 'reader-error-card';
      const msg = document.createElement('p');
      msg.textContent = e.message || String(e);
      const actions = document.createElement('div');
      actions.className = 'reader-error-actions';
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'btn-read';
      retry.textContent = '↻ RETRY';
      retry.addEventListener('click', () => openStreamReader(series, chapterIndex));
      const back = document.createElement('button');
      back.type = 'button';
      back.className = 'btn-stop';
      back.textContent = '← BACK';
      back.addEventListener('click', closeReader);
      actions.append(retry, back);
      box.append(msg, actions);
      pagesEl.appendChild(box);
    }
    return;
  }
  if (!readerState || readerState.token !== token) return;

  st.images = images;
  st.pages = images.length;
  pagesEl.replaceChildren();

  const pageEls = [];
  images.forEach((_, idx) => {
    const n = idx + 1;
    const el = document.createElement('div');
    el.className = 'reader-page stream-slot';
    el.dataset.page = String(n);
    const hint = document.createElement('span');
    hint.className = 'reader-stream-hint';
    hint.textContent = `Buffering page ${n} / ${images.length}…`;
    const num = document.createElement('span');
    num.className = 'reader-page-num';
    num.textContent = String(n);
    el.append(hint, num);
    pagesEl.appendChild(el);
    pageEls.push(el);
  });

  renderReaderEndCard(pagesEl, series, chapterIndex, chLabel);
  st.pageEls = pageEls;
  $('readerPage').textContent = `1 / ${images.length}`;

  readerObserver = new IntersectionObserver(entries => {
    entries.forEach(en => {
      if (en.isIntersecting) {
        const idx = parseInt(en.target.dataset.page, 10) - 1;
        loadStreamPage(st, idx);
      }
    });
  }, { root: scroll, rootMargin: '1400px 0px' });
  pageEls.forEach(el => readerObserver.observe(el));

  // Immediately buffer the first 3 pages
  for (let i = 0; i < Math.min(3, images.length); i++) loadStreamPage(st, i);

  const targetPage = Math.min(Math.max(1, prev.page || 1), images.length);
  requestAnimationFrame(() => {
    if (!readerState || readerState.token !== token) return;
    if (targetPage > 1) scrollToReaderPage(targetPage);
    onReaderScroll();
  });
}

function startStreamRead() {
  if (!preview || !preview.chapters || !preview.chapters.length) return;
  let startIdx = 0;
  if (selected && selected.size > 0 && selected.size < preview.chapters.length) {
    const firstPicked = preview.chapters.findIndex(c => selected.has(c.url));
    if (firstPicked >= 0) startIdx = firstPicked;
  }
  openStreamReader(preview, startIdx);
}

function readerStep(dir) {
  if (!readerState) return;
  const idx = readerState.chapterIndex + dir;
  if (idx < 0 || idx >= readerState.series.chapters.length) return;
  const series = readerState.series;
  const isStream = readerState.mode === 'stream';
  resetAutoScrollHolds();
  saveReaderProgress();
  if (isStream) openStreamReader(series, idx);
  else openReader(series, idx);
}

function closeReader() {
  if (!readerState) return;
  saveReaderProgress();
  if (readerState.saveTimer) clearTimeout(readerState.saveTimer);
  cancelChapterChain();
  setReaderBarHidden(false);
  setAutoScrollEnabled(false);
  closeAutoMenu();
  const returnModal = readerState.returnModal;
  const returnPreview = readerState.returnPreview;
  destroyReaderDoc();
  readerState = null;
  $('reader').classList.add('hidden');
  $('readerPages').replaceChildren();
  if (returnPreview && preview) {
    $('preview').classList.remove('hidden');
    document.body.classList.add('no-scroll');
  } else if (returnModal && currentSeriesKey) {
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
  const browse = $('tab-browse');
  const lib = $('tab-library');
  if (home) home.classList.toggle('hidden', name !== 'home');
  if (browse) browse.classList.toggle('hidden', name !== 'browse');
  if (lib) lib.classList.toggle('hidden', name !== 'library');
  if (name === 'browse' && typeof renderBrowse === 'function') renderBrowse();
  else {
    const bg = $('browseGrid');
    if (bg && bg.childElementCount > BROWSE_PAGE) {
      bg.replaceChildren();
      browseState.limit = BROWSE_PAGE;
      lastBrowseKey = '';
    }
  }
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

/* ================= CATALOG + LIVE TITLE SEARCH ================= */
let searchMatches = [];
let searchActive = -1;
const SEARCH_LIMIT = 12;
const liveSearchCache = new Map();
let liveSearchTimer = null;
let liveSearchSeq = 0;

function scoreTitle(entry, q, tokens) {
  if (!tokens.every(t => entry.normAll.includes(t))) return 0;
  const p = entry.normPrimary;
  let score = 0;
  if (p === q) score = 1000;
  else if (p.startsWith(q)) score = 520;
  else if (p.includes(q)) score = 320;
  for (const n of entry.normNames) {
    if (n === q) { score = Math.max(score, 900); break; }
    if (n.startsWith(q)) score = Math.max(score, 420);
    else if (n.includes(q)) score = Math.max(score, 240);
  }
  if (!score && tokens.every(t => p.split(' ').some(w => w.startsWith(t)))) score = 110;
  if (!score) score = 20;
  return score - p.length * 0.01;
}

async function fetchLiveSearch(rawQuery) {
  const q = rawQuery.trim();
  if (q.length < 2) return [];
  const key = q.toLowerCase();
  const cached = liveSearchCache.get(key);
  if (cached && Date.now() - cached.t < 300000) return cached.items;
  const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`);
  const data = await res.json().catch(() => ({}));
  const items = Array.isArray(data.results) ? data.results : [];
  if (liveSearchCache.size >= 15) {
    const firstKey = liveSearchCache.keys().next().value;
    liveSearchCache.delete(firstKey);
  }
  liveSearchCache.set(key, { t: Date.now(), items });
  return items;
}

function makeSearchResultRow(entry, i, activeIdx, isLive = false) {
  const row = document.createElement('button');
  row.type = 'button';
  row.className = 'title-result' + (i === activeIdx ? ' active' : '');
  row.id = 'titleSearchOpt' + i;
  row.setAttribute('role', 'option');
  row.setAttribute('aria-selected', i === activeIdx ? 'true' : 'false');

  const cover = document.createElement('span');
  cover.className = 'title-result-cover';
  cover.setAttribute('aria-hidden', 'true');
  if (entry.cover) {
    const img = document.createElement('img');
    img.alt = '';
    img.loading = 'lazy';
    img.decoding = 'async';
    img.onerror = () => { img.remove(); cover.textContent = twoInitials(entry.title); };
    img.src = entry.cover;
    cover.appendChild(img);
  } else {
    cover.textContent = twoInitials(entry.title);
  }

  const info = document.createElement('span');
  info.className = 'title-result-info';
  const name = document.createElement('span');
  name.className = 'title-result-name';
  name.textContent = entry.title;
  const meta = document.createElement('span');
  meta.className = 'title-result-meta';
  if (entry.tag) {
    const tag = document.createElement('span');
    tag.className = 'sample-tag ' + entry.tag;
    tag.dataset.type = entry.tag;
    tag.textContent = entry.tag.toUpperCase();
    meta.appendChild(tag);
  }
  if (entry.source) {
    const src = document.createElement('span');
    src.className = 'title-result-source';
    src.textContent = entry.source;
    meta.appendChild(src);
  }
  const ok = document.createElement('span');
  ok.className = 'link-ok';
  ok.textContent = isLive ? '🌐 LIVE MATCH' : '✓ WORKING LINK';
  meta.appendChild(ok);
  info.append(name, meta);

  const open = document.createElement('span');
  open.className = 'title-result-open';
  open.textContent = 'OPEN →';
  row.append(cover, info, open);
  row.addEventListener('click', () => openSearchResult(entry));
  return row;
}

function renderSearchResults(includeLive = false) {
  const input = $('titleSearch');
  const box = $('titleSearchResults');
  const count = $('titleSearchCount');
  if (!input || !box) return;
  const raw = input.value.trim();
  const q = normTitle(raw);
  if (!q) {
    clearTimeout(liveSearchTimer);
    box.replaceChildren();
    box.classList.add('hidden');
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    if (count) count.textContent = '';
    searchMatches = [];
    searchActive = -1;
    return;
  }
  const tokens = q.split(/\s+/);
  const scored = [];
  for (const entry of SEARCH_INDEX) {
    const sc = scoreTitle(entry, q, tokens);
    if (sc > 0) scored.push([sc, entry]);
  }
  scored.sort((a, b) => b[0] - a[0] || a[1].normPrimary.length - b[1].normPrimary.length || a[1].title.localeCompare(b[1].title));
  const localHits = scored.slice(0, SEARCH_LIMIT).map(pair => pair[1]);
  const localUrls = new Set(localHits.map(e => e.url));

  const cachedLive = liveSearchCache.get(raw.toLowerCase());
  const liveHits = cachedLive ? cachedLive.items.filter(e => !localUrls.has(e.url)).slice(0, 14) : [];

  searchMatches = [...localHits, ...liveHits];
  searchActive = searchMatches.length ? 0 : -1;
  box.replaceChildren();
  box.classList.remove('hidden');
  input.setAttribute('aria-expanded', 'true');

  if (count) {
    const tot = scored.length + liveHits.length;
    count.textContent = tot ? `${tot} match${tot === 1 ? '' : 'es'}` : 'Search web…';
  }

  const frag = document.createDocumentFragment();
  if (!localHits.length && !liveHits.length) {
    const empty = document.createElement('div');
    empty.className = 'title-search-empty';
    empty.append('No local catalog match for “');
    const b = document.createElement('b');
    b.textContent = raw;
    empty.append(b, '”. Search live across MangaDex, MangaPill, WeebCentral, MangaRead & Webtoons:');
    frag.appendChild(empty);
  } else {
    localHits.forEach((entry, i) => frag.appendChild(makeSearchResultRow(entry, i, searchActive, false)));
    if (liveHits.length) {
      const div = document.createElement('div');
      div.className = 'title-search-divider';
      div.innerHTML = `<span>🌐 LIVE WEB RESULTS (${liveHits.length})</span>`;
      frag.appendChild(div);
      liveHits.forEach((entry, j) => frag.appendChild(makeSearchResultRow(entry, localHits.length + j, searchActive, true)));
    }
  }

  if (raw.length >= 2 && !cachedLive) {
    const liveBtn = document.createElement('button');
    liveBtn.type = 'button';
    liveBtn.className = 'title-search-live-btn';
    liveBtn.textContent = `🌐 SEARCH MORE FOR “${raw}” ACROSS ALL SOURCES`;
    liveBtn.addEventListener('click', () => triggerLiveSearch(raw, liveBtn));
    frag.appendChild(liveBtn);
    if (!includeLive && raw.length >= 3 && localHits.length < 4) {
      clearTimeout(liveSearchTimer);
      liveSearchTimer = setTimeout(() => triggerLiveSearch(raw), 380);
    }
  }

  box.appendChild(frag);
  if (searchMatches.length) input.setAttribute('aria-activedescendant', 'titleSearchOpt' + Math.max(0, searchActive));
  else input.removeAttribute('aria-activedescendant');
}

async function triggerLiveSearch(rawQuery, btnEl = null) {
  const input = $('titleSearch');
  const q = (rawQuery || (input && input.value) || '').trim();
  if (q.length < 2) return;
  const seq = ++liveSearchSeq;
  if (btnEl) {
    btnEl.disabled = true;
    btnEl.textContent = `🌐 Searching MangaDex, MangaPill, WeebCentral, MangaRead & Webtoons…`;
  }
  const count = $('titleSearchCount');
  if (count && !searchMatches.length) count.textContent = 'Searching online…';
  try {
    await fetchLiveSearch(q);
    if (seq === liveSearchSeq && input && input.value.trim().toLowerCase() === q.toLowerCase()) {
      renderSearchResults(true);
    }
  } catch (e) {
    if (btnEl) {
      btnEl.disabled = false;
      btnEl.textContent = `🌐 RETRY ONLINE SEARCH FOR “${q}”`;
    }
  }
}

function paintSearchActive() {
  const box = $('titleSearchResults');
  const input = $('titleSearch');
  if (!box || !searchMatches.length) return;
  box.querySelectorAll('.title-result').forEach((row, i) => {
    const on = i === searchActive;
    row.classList.toggle('active', on);
    row.setAttribute('aria-selected', on ? 'true' : 'false');
    if (on) row.scrollIntoView({ block: 'nearest' });
  });
  if (searchActive >= 0) input.setAttribute('aria-activedescendant', 'titleSearchOpt' + searchActive);
}

function closeSearchBox() {
  const box = $('titleSearchResults');
  const input = $('titleSearch');
  if (!box || box.classList.contains('hidden')) return;
  box.classList.add('hidden');
  if (input) {
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  }
}

function openSearchResult(entry) {
  if (!entry) return;
  $('url').value = entry.url;
  $('url').setCustomValidity('');
  previewMeta = { desc: entry.desc || '', rating: entry.rating || '' };
  previewMetaUrl = entry.url;
  closeSearchBox();
  loadPreview();
}

const titleSearch = $('titleSearch');
if (titleSearch) {
  titleSearch.addEventListener('input', renderSearchResults);
  titleSearch.addEventListener('focus', () => { if (titleSearch.value.trim()) renderSearchResults(); });
  titleSearch.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if ($('titleSearchResults').classList.contains('hidden')) { renderSearchResults(); return; }
      if (!searchMatches.length) return;
      searchActive = (searchActive + 1) % searchMatches.length;
      paintSearchActive();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!searchMatches.length) return;
      searchActive = (searchActive - 1 + searchMatches.length) % searchMatches.length;
      paintSearchActive();
    } else if (e.key === 'Enter') {
      if (searchMatches.length) {
        e.preventDefault();
        openSearchResult(searchMatches[Math.max(0, searchActive)]);
      } else if (titleSearch.value.trim().length >= 2) {
        e.preventDefault();
        triggerLiveSearch(titleSearch.value.trim());
      }
    } else if (e.key === 'Escape') {
      closeSearchBox();
    }
  });
  document.addEventListener('pointerdown', e => {
    const panel = $('titleSearchPanel');
    if (panel && !panel.contains(e.target)) closeSearchBox();
  });
}

/* ================= EVENTS ================= */
document.querySelectorAll('[data-tab].segmented-btn, [data-tab].tab').forEach(btn => btn.addEventListener('click', () => showTab(btn.dataset.tab)));
requestAnimationFrame(() => showTab('home'));
$('go').addEventListener('click', loadPreview);
$('url').addEventListener('keydown', e => { if (e.key === 'Enter') loadPreview(); });
$('url').addEventListener('input', e => e.target.setCustomValidity(''));
$('refresh').addEventListener('click', loadLibrary);
const exportLibBtn = $('exportLibraryJson');
if (exportLibBtn) exportLibBtn.addEventListener('click', exportLibraryJson);
const importLibBtn = $('importLibraryJson');
const importLibFile = $('importLibraryFile');
if (importLibBtn && importLibFile) {
  importLibBtn.addEventListener('click', () => importLibFile.click());
  importLibFile.addEventListener('change', async e => {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    if (f) await importLibraryJsonFile(f);
  });
}

async function uploadLocalFiles(fileList, targetSeries = '') {
  const files = Array.from(fileList || []).filter(f => /\.(cbz|pdf)$/i.test(f.name));
  if (!files.length) { alert('Please select .cbz or .pdf files.'); return; }
  const btn = targetSeries ? $('seriesImportBtn') : $('importComicBtn');
  const orig = btn ? btn.textContent : '';
  let ok = 0;
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    if (btn) btn.textContent = `⬆ ${i + 1}/${files.length}…`;
    try {
      const qs = new URLSearchParams({ filename: f.name });
      if (targetSeries) qs.set('series', targetSeries);
      const res = await fetch('/api/import?' + qs.toString(), { method: 'POST', body: f });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.error) throw new Error(data.error || `HTTP ${res.status}`);
      ok++;
    } catch (e) {
      alert(`Failed to import "${f.name}": ${e.message || e}`);
    }
  }
  if (btn) {
    btn.textContent = ok ? `✓ IMPORTED ${ok}` : orig;
    setTimeout(() => { btn.textContent = orig; }, 2200);
  }
  if (ok) {
    await loadLibrary();
    if (currentSeriesKey) renderSeriesModal();
  }
}

const importComicBtn = $('importComicBtn');
const importComicFile = $('importComicFile');
let _importTargetSeries = '';
if (importComicBtn && importComicFile) {
  importComicBtn.addEventListener('click', () => { _importTargetSeries = ''; importComicFile.click(); });
  importComicFile.addEventListener('change', async e => {
    const files = e.target.files;
    const target = _importTargetSeries;
    _importTargetSeries = '';
    if (files && files.length) await uploadLocalFiles(files, target);
    e.target.value = '';
  });
}
const seriesImportBtn = $('seriesImportBtn');
if (seriesImportBtn && importComicFile) {
  seriesImportBtn.addEventListener('click', () => {
    const s = library.find(x => x.key === currentSeriesKey);
    if (!s) return;
    _importTargetSeries = s.title;
    importComicFile.click();
  });
}
const libPanel = document.querySelector('.library-panel');
if (libPanel) {
  ['dragenter', 'dragover'].forEach(ev => libPanel.addEventListener(ev, e => {
    e.preventDefault();
    libPanel.classList.add('drop-active');
  }));
  ['dragleave', 'drop'].forEach(ev => libPanel.addEventListener(ev, e => {
    e.preventDefault();
    libPanel.classList.remove('drop-active');
  }));
  libPanel.addEventListener('drop', async e => {
    const files = e.dataTransfer && e.dataTransfer.files;
    if (files && files.length) await uploadLocalFiles(files, '');
  });
}

const scanFolderBtn = $('scanFolderBtn');
if (scanFolderBtn) {
  scanFolderBtn.addEventListener('click', async () => {
    const orig = scanFolderBtn.textContent;
    scanFolderBtn.disabled = true;
    scanFolderBtn.textContent = '↻ SCANNING…';
    try {
      const res = await fetch('/api/scan_library', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.error) throw new Error(data.error || `HTTP ${res.status}`);
      await loadLibrary();
      scanFolderBtn.textContent = `✓ ${data.organized || 0} NEW · ${data.enriched || 0} META`;
      setTimeout(() => { scanFolderBtn.textContent = orig; scanFolderBtn.disabled = false; }, 2600);
    } catch (e) {
      alert('Scan failed: ' + (e.message || e));
      scanFolderBtn.textContent = orig;
      scanFolderBtn.disabled = false;
    }
  });
}

const checkUpdatesBtn = $('checkUpdatesBtn');
if (checkUpdatesBtn) {
  checkUpdatesBtn.addEventListener('click', async () => {
    const orig = checkUpdatesBtn.textContent;
    checkUpdatesBtn.disabled = true;
    const targets = [];
    const seen = new Set();
    getWishlist().forEach(w => { if (w.url && !seen.has(w.url)) { seen.add(w.url); targets.push({ url: w.url, known: w.chaptersTotal || 0, title: w.title, kind: 'wish' }); } });
    library.forEach(s => {
      const m = resolveDownloadedMeta(s);
      if (m.url && !seen.has(m.url)) { seen.add(m.url); targets.push({ url: m.url, known: m.totalChapters || s.chapters.length, title: s.title, kind: 'dl', s }); }
    });
    if (!targets.length) {
      checkUpdatesBtn.textContent = 'NO SERIES';
      setTimeout(() => { checkUpdatesBtn.textContent = orig; checkUpdatesBtn.disabled = false; }, 1600);
      return;
    }
    let foundNew = 0;
    const wl = getWishlist();
    for (let i = 0; i < targets.length; i++) {
      const t = targets[i];
      checkUpdatesBtn.textContent = `↻ ${i + 1}/${targets.length}…`;
      try {
        const res = await fetch('/api/preview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: t.url }) });
        const data = await res.json().catch(() => ({}));
        const count = Array.isArray(data.chapters) ? data.chapters.length : 0;
        if (count > t.known && t.known > 0) foundNew++;
        if (count > 0) {
          const wItem = wl.find(x => x.url === t.url);
          if (wItem) { wItem.chaptersTotal = count; wItem.newChapters = Math.max(0, count - (t.known || count)); }
          if (t.s) t.s.totalChapters = count;
        }
      } catch (e) {}
    }
    setWishlist(wl);
    scheduleBackupSync();
    renderLibrary();
    checkUpdatesBtn.textContent = foundNew ? `★ ${foundNew} UPDATED` : '✓ UP TO DATE';
    setTimeout(() => { checkUpdatesBtn.textContent = orig; checkUpdatesBtn.disabled = false; }, 3200);
  });
}

const retryFailedBtn = $('retryFailedBtn');
if (retryFailedBtn) {
  retryFailedBtn.addEventListener('click', async () => {
    retryFailedBtn.disabled = true;
    try {
      const res = await fetch('/api/retry_failed', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      const data = await res.json().catch(() => ({}));
      if (data.ok) {
        $('statusText').textContent = `Retrying ${data.count || ''} failed chapter(s)…`;
        poll();
      }
    } catch (e) {}
    retryFailedBtn.disabled = false;
  });
}
const clearQueueBtn = $('clearQueueBtn');
if (clearQueueBtn) {
  clearQueueBtn.addEventListener('click', async () => {
    try {
      await fetch('/api/queue/clear', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      poll();
    } catch (e) {}
  });
}

hydrateBackupIfEmpty();
const clearWishBtnEl = $('clearWishlist');
if (clearWishBtnEl) clearWishBtnEl.addEventListener('click', () => {
  if (confirm('Clear all series from Wishlist?')) clearWishlistEntries();
});
const clearViewedBtn = $('clearViewed');
if (clearViewedBtn) clearViewedBtn.addEventListener('click', () => {
  if (confirm('Clear all viewed, half-read, and completed history from Library?')) clearViewedEntries();
});
const wishPreviewBtn = $('wishlistBtn');
if (wishPreviewBtn) wishPreviewBtn.addEventListener('click', () => {
  if (!preview || !preview.url) return;
  toggleWishlist({
    url: preview.url,
    title: preview.title,
    cover: preview.cover,
    source: hostOf(preview.url),
    chaptersTotal: preview.chapters ? preview.chapters.length : 0
  });
});
const donePreviewBtn = $('completedBtn');
if (donePreviewBtn) donePreviewBtn.addEventListener('click', () => {
  if (!preview || !preview.url) return;
  toggleSeriesCompleted({
    url: preview.url,
    title: preview.title,
    cover: preview.cover,
    source: hostOf(preview.url),
    chaptersTotal: preview.chapters ? preview.chapters.length : 0
  });
});
$('librarySearch').addEventListener('input', e => { librarySearch = e.target.value; renderLibrary(); });
$('startDownload').addEventListener('click', startDownload);
const readMangaBtn = $('readManga');
if (readMangaBtn) readMangaBtn.addEventListener('click', startStreamRead);
$('stopDownload').addEventListener('click', stopDownload);
const stopStatus = $('stopDownloadStatus');
if (stopStatus) stopStatus.addEventListener('click', stopDownload);
$('selAll').addEventListener('click', () => setSelectionFor(() => true));
$('selNone').addEventListener('click', () => setSelectionFor(() => false));
$('selInvert').addEventListener('click', () => setSelectionFor((ch, isShown) => isShown ? !selected.has(ch.url) : selected.has(ch.url)));
$('pickShown').addEventListener('click', () => setSelectionFor((ch, isShown) => isShown));
$('chapterFilter').addEventListener('input', applyFilter);

const topShelvesHost = $('topPicksShelves');
if (topShelvesHost) {
  topShelvesHost.addEventListener('click', e => {
    const btn = e.target.closest('.sample-card[data-url]');
    if (!btn || !topShelvesHost.contains(btn)) return;
    const url = btn.dataset.url || '';
    const nameEl = btn.querySelector('.sample-name');
    const srcEl = btn.querySelector('.sample-source');
    const imgEl = btn.querySelector('.sample-poster');
    loadPreview({
      url,
      title: nameEl ? nameEl.textContent.trim() : '',
      desc: btn.dataset.desc || '',
      rating: btn.dataset.rating || '',
      source: srcEl ? srcEl.textContent.trim() : '',
      cover: imgEl ? (imgEl.dataset.src || imgEl.getAttribute('src') || '') : ''
    });
  });
}

/* ================= BROWSE TAB ================= */
const browseState = { shelf: '', sort: 'trending', type: '', genre: '', source: '', letter: '', query: '', limit: 36 };
const BROWSE_PAGE = 36;
let browseInited = false;
let lastBrowseKey = '';
let browseSearchTimer = null;
const browseItemMap = new Map();

function renderBrowseGenres() {
  const wrap = $('browseGenres');
  if (!wrap) return;
  wrap.innerHTML = '';
  const counts = new Map();
  SEARCH_INDEX.forEach(e => {
    (e.genres || []).forEach(g => counts.set(g, (counts.get(g) || 0) + 1));
  });
  const genres = Array.from(counts.keys()).sort((a, b) => a.localeCompare(b));
  const addChip = (label, value) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'genre-chip' + (browseState.genre === value ? ' active' : '');
    b.dataset.genre = value;
    b.textContent = label;
    b.addEventListener('click', () => {
      browseState.genre = value;
      browseState.limit = BROWSE_PAGE;
      wrap.querySelectorAll('.genre-chip').forEach(x => x.classList.toggle('active', x.dataset.genre === value));
      renderBrowse();
    });
    wrap.appendChild(b);
  };
  addChip('All Genres', '');
  genres.forEach(g => addChip(`${g} (${counts.get(g)})`, g));
}

function initBrowse() {
  if (browseInited) return;
  browseInited = true;
  SEARCH_INDEX.forEach(item => browseItemMap.set(item.url, item));
  const countEl = $('browseCount');
  if (countEl) countEl.textContent = String(SEARCH_INDEX.length);

  // Single delegated click listener for the entire Browse grid (fast!)
  const grid = $('browseGrid');
  if (grid) {
    grid.addEventListener('click', e => {
      const btn = e.target.closest('.sample-card[data-url]');
      if (!btn || !grid.contains(btn)) return;
      const item = browseItemMap.get(btn.dataset.url || '');
      loadPreview(item || { url: btn.dataset.url || '', desc: btn.dataset.desc || '', rating: btn.dataset.rating || '' });
    });
  }

  const srcSel = $('browseSource');
  if (srcSel) {
    const sources = Array.from(new Set(SEARCH_INDEX.map(e => e.source).filter(Boolean))).sort((a, b) => a.localeCompare(b));
    sources.forEach(src => {
      const opt = document.createElement('option');
      opt.value = src;
      opt.textContent = src;
      srcSel.appendChild(opt);
    });
    srcSel.addEventListener('change', () => {
      browseState.source = srcSel.value;
      browseState.limit = BROWSE_PAGE;
      renderBrowse();
    });
  }

  const typeSel = $('browseType');
  if (typeSel) {
    typeSel.addEventListener('change', () => {
      browseState.type = typeSel.value;
      browseState.limit = BROWSE_PAGE;
      renderBrowse();
    });
  }

  const sortSel = $('browseSort');
  if (sortSel) {
    sortSel.addEventListener('change', () => {
      browseState.sort = sortSel.value;
      browseState.limit = BROWSE_PAGE;
      renderBrowse();
    });
  }

  renderBrowseGenres();

  const alphaWrap = $('browseAlpha');
  if (alphaWrap) {
    const letters = ['', '#'].concat('ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split(''));
    letters.forEach(l => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'alpha-btn' + (l === '' ? ' active' : '');
      b.dataset.letter = l;
      b.textContent = l === '' ? 'ALL' : l;
      b.addEventListener('click', () => {
        browseState.letter = l;
        browseState.limit = BROWSE_PAGE;
        alphaWrap.querySelectorAll('.alpha-btn').forEach(x => x.classList.toggle('active', x.dataset.letter === l));
        renderBrowse();
      });
      alphaWrap.appendChild(b);
    });
  }

  const searchIn = $('browseSearch');
  const browseLiveBtn = $('browseLiveBtn');
  if (searchIn) {
    searchIn.addEventListener('input', () => {
      if (browseLiveBtn) browseLiveBtn.classList.toggle('hidden', searchIn.value.trim().length < 2);
      clearTimeout(browseSearchTimer);
      browseSearchTimer = setTimeout(() => {
        browseState.query = searchIn.value;
        browseState.limit = BROWSE_PAGE;
        renderBrowse();
      }, 180);
    });
    searchIn.addEventListener('keydown', e => {
      if (e.key === 'Enter' && searchIn.value.trim().length >= 2) {
        e.preventDefault();
        runBrowseLiveSearch();
      }
    });
  }
  if (browseLiveBtn) {
    browseLiveBtn.addEventListener('click', runBrowseLiveSearch);
  }

  const moreBtn = $('browseMore');
  if (moreBtn) {
    moreBtn.addEventListener('click', () => {
      browseState.limit += BROWSE_PAGE;
      renderBrowse();
    });
  }
}

function getBrowseItems() {
  const q = normTitle(browseState.query);
  const tokens = q ? q.split(' ') : [];
  const shelfUrls = browseState.shelf ? SHELF_URLS.get(browseState.shelf) : null;
  let items = SEARCH_INDEX.filter(e => {
    if (shelfUrls && !shelfUrls.has(e.url)) return false;
    if (browseState.type && e.tag !== browseState.type) return false;
    if (browseState.genre && !(e.genres || []).includes(browseState.genre)) return false;
    if (browseState.source && e.source !== browseState.source) return false;
    if (browseState.letter) {
      const ch = (e.normPrimary[0] || '').toUpperCase();
      if (browseState.letter === '#') {
        if (ch >= 'A' && ch <= 'Z') return false;
      } else if (ch !== browseState.letter) {
        return false;
      }
    }
    if (tokens.length && !tokens.every(t => e.normAll.includes(t))) return false;
    return true;
  });

  if (browseState.sort === 'az') {
    items.sort((a, b) => a.title.localeCompare(b.title));
  } else if (browseState.sort === 'za') {
    items.sort((a, b) => b.title.localeCompare(a.title));
  } else if (browseState.sort === 'latest') {
    items.sort((a, b) => b.rank - a.rank);
  } else {
    items.sort((a, b) => a.rank - b.rank);
  }
  return items;
}

function renderBrowse(force = false) {
  initBrowse();
  const key = JSON.stringify(browseState);
  if (!force && key === lastBrowseKey) return;
  lastBrowseKey = key;

  const grid = $('browseGrid');
  const note = $('browseResultNote');
  const moreBtn = $('browseMore');
  const shelfBar = $('browseShelfBar');
  if (!grid) return;

  const items = getBrowseItems();
  const qRaw = browseState.query.trim();
  const cachedLive = qRaw.length >= 2 ? liveSearchCache.get(qRaw.toLowerCase()) : null;
  let merged = items;
  if (cachedLive && cachedLive.items.length) {
    const seen = new Set(items.map(x => x.url));
    const extras = cachedLive.items.filter(it => {
      if (seen.has(it.url)) return false;
      if (browseState.type && it.tag !== browseState.type) return false;
      if (browseState.source && it.source !== browseState.source) return false;
      return true;
    });
    extras.forEach(it => browseItemMap.set(it.url, it));
    merged = items.concat(extras);
  }
  const shown = merged.slice(0, browseState.limit);
  if (note) note.textContent = `Showing ${shown.length} of ${merged.length} titles` + (cachedLive ? ' (incl. live web)' : '');
  if (shelfBar) {
    if (browseState.shelf) {
      shelfBar.classList.remove('hidden');
      shelfBar.replaceChildren();
      const lbl = document.createElement('span');
      lbl.innerHTML = 'SHELF: ';
      const b = document.createElement('b');
      b.textContent = `${browseState.shelf} (${items.length} titles)`;
      lbl.appendChild(b);
      const clr = document.createElement('button');
      clr.type = 'button';
      clr.className = 'btn-mini';
      clr.textContent = '✕ SHOW ALL';
      clr.addEventListener('click', () => {
        browseState.shelf = '';
        browseState.limit = BROWSE_PAGE;
        renderBrowse(true);
      });
      shelfBar.append(lbl, clr);
    } else {
      shelfBar.classList.add('hidden');
      shelfBar.replaceChildren();
    }
  }

  grid.innerHTML = '';
  if (!shown.length) {
    const empty = document.createElement('div');
    empty.className = 'browse-empty';
    empty.textContent = qRaw.length >= 2
      ? 'No titles matched locally — click 🌐 SEARCH ONLINE above to search 50,000+ titles across all sources.'
      : 'No titles match your filters.';
    grid.appendChild(empty);
  } else {
    const frag = document.createDocumentFragment();
    shown.forEach(item => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sample-card';
      btn.dataset.url = item.url;
      btn.dataset.desc = item.desc;
      btn.dataset.rating = item.rating;

      const coverWrap = document.createElement('span');
      coverWrap.className = 'sample-cover';
      coverWrap.setAttribute('aria-hidden', 'true');
      if (item.cover) {
        const img = document.createElement('img');
        img.className = 'sample-poster';
        img.dataset.src = item.cover;
        img.alt = item.title + ' poster';
        img.loading = 'lazy';
        img.decoding = 'async';
        img.fetchPriority = 'low';
        img.onerror = () => img.remove();
        coverWrap.appendChild(img);
        observePoster(img);
      }

      const body = document.createElement('span');
      body.className = 'sample-body';
      const meta = document.createElement('span');
      meta.className = 'sample-meta';
      const tag = document.createElement('span');
      const gType = item.tag || 'manga';
      tag.className = 'sample-tag ' + gType;
      tag.dataset.type = gType;
      tag.textContent = gType.toUpperCase();
      const src = document.createElement('span');
      src.className = 'sample-source';
      src.textContent = item.source || '';
      meta.appendChild(tag);
      meta.appendChild(src);

      const name = document.createElement('span');
      name.className = 'sample-name';
      name.textContent = item.title;
      const desc = document.createElement('span');
      desc.className = 'sample-desc';
      desc.textContent = item.desc || '';

      body.appendChild(meta);
      body.appendChild(name);
      body.appendChild(desc);
      btn.appendChild(coverWrap);
      btn.appendChild(body);
      frag.appendChild(btn);
    });
    grid.appendChild(frag);
  }

  if (moreBtn) {
    const remaining = merged.length - shown.length;
    moreBtn.classList.toggle('hidden', remaining <= 0);
    if (remaining > 0) moreBtn.textContent = `LOAD MORE (${remaining} LEFT)`;
  }
}

async function runBrowseLiveSearch() {
  const searchIn = $('browseSearch');
  const btn = $('browseLiveBtn');
  const q = (searchIn && searchIn.value || '').trim();
  if (q.length < 2) return;
  browseState.query = q;
  if (btn) { btn.disabled = true; btn.textContent = '🌐 SEARCHING…'; }
  try {
    await fetchLiveSearch(q);
    renderBrowse(true);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '🌐 SEARCH ONLINE'; }
  }
}
initBrowse();
$('previewClose').addEventListener('click', closePreview);
document.querySelectorAll('[data-close-preview]').forEach(el => el.addEventListener('click', closePreview));
$('preview').addEventListener('keydown', e => {
  if (e.key !== 'Tab') return;
  const items = Array.from($('preview').querySelectorAll('.preview-card button, .preview-card input, .preview-card select'))
    .filter(el => !el.disabled && !el.closest('.hidden') && el.getClientRects().length);
  if (!items.length) return;
  const first = items[0], last = items[items.length - 1];
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
});

(() => {
  const setups = [
    { kitty: $('kittyMascot'), speech: $('kittySpeech'), words: ['hehe~', 'haha!', 'HAHAHA!', 'AHAHAHA!', 'HA HA HA!!'], pops: ['hehe', 'ha!', 'HA!', 'HAHA!', 'HA HA!'], idle: 'tap me!' },
    { kitty: $('kittyMascotLeft'), speech: $('kittySpeechLeft'), words: ['hehe~', 'hihi!', 'HAHAHA!', 'AHAHAHA!', 'HA HA HA!!'], pops: ['hehe', 'hi!', 'HIHI!', 'HAHA!', 'HA HA!'], idle: 'hiya!' },
  ];
  setups.forEach(({ kitty, speech, words, pops, idle }) => {
    if (!kitty) return;
    let level = 0;
    let stopTimer = null;
    let decayTimer = null;
    kitty.addEventListener('click', () => {
      level = Math.min(words.length - 1, level + 1);
      if (speech) speech.textContent = words[level];
      kitty.classList.remove('laughing');
      void kitty.offsetWidth;
      kitty.classList.add('laughing');
      for (let i = 0; i < level + 1; i++) {
        const pop = document.createElement('span');
        pop.className = 'laugh-pop';
        pop.setAttribute('aria-hidden', 'true');
        pop.textContent = pops[Math.min(level, pops.length - 1)];
        pop.style.left = (26 + Math.random() * 48) + '%';
        pop.style.top = (18 + Math.random() * 28) + '%';
        pop.style.setProperty('--dx', Math.round((Math.random() - 0.5) * 96) + 'px');
        pop.style.setProperty('--dy', -(38 + Math.random() * 48) + 'px');
        pop.style.setProperty('--rot', Math.round((Math.random() - 0.5) * 36) + 'deg');
        pop.style.animationDelay = (i * 65) + 'ms';
        kitty.appendChild(pop);
        setTimeout(() => pop.remove(), 900 + i * 65);
      }
      clearTimeout(stopTimer);
      clearTimeout(decayTimer);
      stopTimer = setTimeout(() => kitty.classList.remove('laughing'), 900 + level * 260);
      decayTimer = setTimeout(() => {
        level = 0;
        if (speech) speech.textContent = idle;
      }, 2600);
    });
  });
})();

if ('IntersectionObserver' in window) {
  posterObserver = new IntersectionObserver(entries => {
    entries.forEach(en => {
      if (!en.isIntersecting) return;
      posterObserver.unobserve(en.target);
      const src = en.target.dataset.src;
      if (!src) return;
      en.target.removeAttribute('data-src');
      en.target.src = src;
    });
  }, { rootMargin: '240px 160px' });
}

$('seriesClose').addEventListener('click', closeSeries);
document.querySelectorAll('[data-close-series]').forEach(el => el.addEventListener('click', closeSeries));
$('seriesContinue').addEventListener('click', () => {
  const s = library.find(x => x.key === currentSeriesKey);
  if (!s) return;
  const ch = chapterToResume(s);
  const idx = s.chapters.indexOf(ch);
  if (idx >= 0) openReader(s, idx);
});
const seriesViewTitleBtn = $('seriesViewTitle');
if (seriesViewTitleBtn) seriesViewTitleBtn.addEventListener('click', () => {
  const s = library.find(x => x.key === currentSeriesKey);
  if (!s) return;
  const dlMeta = resolveDownloadedMeta(s);
  if (!dlMeta.url) return;
  closeSeries();
  loadPreview({
    url: dlMeta.url,
    title: s.title,
    cover: dlMeta.cover,
    source: hostOf(dlMeta.url),
    desc: dlMeta.desc,
    rating: dlMeta.rating
  });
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

const rAutoBtn = $('readerAutoBtn');
const rAutoMenu = $('readerAutoMenu');
const rAutoToggle = $('readerAutoToggle');
if (rAutoBtn && rAutoMenu) {
  rAutoBtn.addEventListener('click', e => {
    e.stopPropagation();
    const opening = rAutoMenu.classList.contains('hidden');
    rAutoMenu.classList.toggle('hidden', !opening);
    rAutoBtn.setAttribute('aria-expanded', opening ? 'true' : 'false');
    if (opening) {
      setReaderBarHidden(false);
      renderReaderBookmarks();
      applyReaderPrefsUI();
    }
    updateAutoScrollUI();
  });
  rAutoMenu.addEventListener('click', e => e.stopPropagation());
}
if (rAutoToggle) {
  rAutoToggle.addEventListener('click', () => {
    setAutoScrollEnabled(!autoScroll.enabled);
    if (autoScroll.enabled) setReaderBarHidden(true);
    else setReaderBarHidden(false);
  });
}
const stepDownBtn = $('speedStepDown');
const stepUpBtn = $('speedStepUp');
if (stepDownBtn) stepDownBtn.addEventListener('click', () => nudgeAutoSpeed(-0.25));
if (stepUpBtn) stepUpBtn.addEventListener('click', () => nudgeAutoSpeed(0.25));
const prefAutoNextEl = $('prefAutoNext');
if (prefAutoNextEl) prefAutoNextEl.addEventListener('click', () => {
  readerPrefs.autoNext = !readerPrefs.autoNext;
  if (!readerPrefs.autoNext) cancelChapterChain();
  saveReaderPrefs(); applyReaderPrefsUI();
});
const prefTrimGapsEl = $('prefTrimGaps');
if (prefTrimGapsEl) prefTrimGapsEl.addEventListener('click', () => {
  readerPrefs.trimGaps = !readerPrefs.trimGaps;
  saveReaderPrefs(); applyReaderPrefsUI();
});
const prefWarmTintEl = $('prefWarmTint');
if (prefWarmTintEl) prefWarmTintEl.addEventListener('click', () => {
  readerPrefs.warmTint = !readerPrefs.warmTint;
  saveReaderPrefs(); applyReaderPrefsUI();
});
const prefFitHeightEl = $('prefFitHeight');
if (prefFitHeightEl) prefFitHeightEl.addEventListener('click', () => {
  if (!readerState || !readerState.series) return;
  const fk = readerState.series.key || readerState.series.url || readerState.series.title;
  setSeriesFitHeight(fk, !getSeriesFitHeight(fk));
  applyReaderPrefsUI();
  showReaderToast(getSeriesFitHeight(fk) ? 'Fit Height ON' : 'Fit Width ON');
});
const prefBrightnessEl = $('prefBrightness');
if (prefBrightnessEl) prefBrightnessEl.addEventListener('input', e => {
  readerPrefs.brightness = Math.min(100, Math.max(55, parseInt(e.target.value, 10) || 100));
  saveReaderPrefs(); applyReaderPrefsUI();
});
const readerBmBtn = $('readerBookmarkBtn');
if (readerBmBtn) readerBmBtn.addEventListener('click', addCurrentPageBookmark);
const readerChainCancelBtn = $('readerChainCancel');
if (readerChainCancelBtn) readerChainCancelBtn.addEventListener('click', cancelChapterChain);
const readerScrollForDbl = $('readerScroll');
if (readerScrollForDbl) {
  readerScrollForDbl.addEventListener('dblclick', e => {
    if (!readerState || e.target.closest('button, a, input, select')) return;
    addCurrentPageBookmark();
  });
  let lastScrollTop = 0;
  readerScrollForDbl.addEventListener('scroll', () => {
    const cur = readerScrollForDbl.scrollTop;
    const diff = cur - lastScrollTop;
    if (diff > 18 && cur > 90) setReaderBarHidden(true);
    else if (diff < -18 || cur < 40) setReaderBarHidden(false);
    lastScrollTop = cur;
  }, { passive: true });
}
document.addEventListener('mousemove', e => {
  if ($('reader').classList.contains('hidden')) return;
  if (e.clientY < 52) setReaderBarHidden(false);
}, { passive: true });
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') syncWakeLock();
});
applyReaderPrefsUI();
document.querySelectorAll('#readerAutoSpeeds .auto-speed-chip').forEach(chip => {
  chip.addEventListener('click', () => setAutoScrollSpeed(chip.dataset.speed));
});
document.addEventListener('pointerdown', e => {
  const wrap = $('readerAutoWrap');
  if (wrap && !wrap.contains(e.target)) closeAutoMenu();
});
updateAutoScrollUI();

(() => {
  const scroll = $('readerScroll');
  if (!scroll) return;
  const zoneOf = (clientY) => {
    const h = window.innerHeight || 1;
    if (clientY < h / 3) return 'top';
    if (clientY >= (h * 2) / 3) return 'bottom';
    return 'mid';
  };
  let touchStart = null;
  let lastTouchEnd = 0;

  scroll.addEventListener('mousemove', e => {
    if (!autoScroll.enabled) return;
    const z = zoneOf(e.clientY);
    const nextRev = z === 'top';
    const nextHoverPause = z === 'bottom';
    if (nextRev !== autoScroll.hoverReverse || nextHoverPause !== autoScroll.hoverPaused) {
      autoScroll.hoverReverse = nextRev;
      autoScroll.hoverPaused = nextHoverPause;
      autoScroll.carry = 0;
      if (nextRev) autoScroll.ended = false;
      updateAutoScrollUI();
    }
  }, { passive: true });

  scroll.addEventListener('mouseleave', () => {
    if (autoScroll.hoverPaused || autoScroll.hoverReverse) {
      autoScroll.hoverPaused = false;
      autoScroll.hoverReverse = false;
      updateAutoScrollUI();
    }
  });

  scroll.addEventListener('click', e => {
    if (!autoScroll.enabled) return;
    if (performance.now() - lastTouchEnd < 450) return;
    if (e.target.closest('button, a, input, select')) return;
    const z = zoneOf(e.clientY);
    if (z === 'bottom') {
      autoScroll.clickReverse = false;
      autoScroll.clickPaused = !autoScroll.clickPaused;
      updateAutoScrollUI();
    } else if (z === 'top') {
      autoScroll.clickPaused = false;
      autoScroll.clickReverse = !autoScroll.clickReverse;
      autoScroll.ended = false;
      autoScroll.carry = 0;
      updateAutoScrollUI();
    } else if (autoScroll.clickReverse || autoScroll.clickPaused) {
      autoScroll.clickReverse = false;
      autoScroll.clickPaused = false;
      autoScroll.carry = 0;
      updateAutoScrollUI();
    }
  });

  scroll.addEventListener('touchstart', e => {
    if (!autoScroll.enabled) return;
    const t = e.touches && e.touches[0];
    touchStart = t ? { x: t.clientX, y: t.clientY, time: performance.now() } : null;
    autoScroll.touchPaused = true;
    updateAutoScrollUI();
  }, { passive: true });

  scroll.addEventListener('touchend', e => {
    if (!autoScroll.enabled) { touchStart = null; return; }
    lastTouchEnd = performance.now();
    autoScroll.touchPaused = false;
    const t = e.changedTouches && e.changedTouches[0];
    if (touchStart && t) {
      const dt = lastTouchEnd - touchStart.time;
      const dist = Math.hypot(t.clientX - touchStart.x, t.clientY - touchStart.y);
      if (dt < 260 && dist < 12 && !e.target.closest('button, a')) {
        const z = zoneOf(t.clientY);
        if (z === 'bottom') {
          autoScroll.clickReverse = false;
          autoScroll.clickPaused = !autoScroll.clickPaused;
        } else if (z === 'top') {
          autoScroll.clickPaused = false;
          autoScroll.clickReverse = !autoScroll.clickReverse;
          autoScroll.ended = false;
          autoScroll.carry = 0;
        } else if (autoScroll.clickReverse || autoScroll.clickPaused) {
          autoScroll.clickReverse = false;
          autoScroll.clickPaused = false;
          autoScroll.carry = 0;
        }
      }
    }
    touchStart = null;
    updateAutoScrollUI();
  }, { passive: true });

  scroll.addEventListener('touchcancel', () => {
    touchStart = null;
    if (autoScroll.touchPaused) {
      autoScroll.touchPaused = false;
      updateAutoScrollUI();
    }
  }, { passive: true });

  scroll.addEventListener('wheel', () => {
    if (!autoScroll.enabled) return;
    autoScroll.wheelPauseUntil = performance.now() + 700;
    autoScroll.ended = false;
    updateAutoScrollUI();
    clearTimeout(autoScroll._wheelUiTimer);
    autoScroll._wheelUiTimer = setTimeout(() => {
      if (autoScroll.enabled) updateAutoScrollUI();
    }, 720);
  }, { passive: true });
})();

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
    if (e.key === 'Escape') {
      if (!$('preview').classList.contains('hidden')) closePreview();
      else if (!$('seriesModal').classList.contains('hidden')) closeSeries();
    }
    return;
  }
  if (e.key === 'Escape') { e.preventDefault(); cancelChapterChain(); setReaderBarHidden(false); closeReader(); }
  else if (e.key === 'ArrowLeft') { e.preventDefault(); cancelChapterChain(); readerStep(-1); }
  else if (e.key === 'ArrowRight') { e.preventDefault(); cancelChapterChain(); readerStep(1); }
  else if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomReader(1); }
  else if (e.key === '-') { e.preventDefault(); zoomReader(-1); }
  else if (e.code === 'Space' && !e.target.closest('input, select, button')) {
    e.preventDefault();
    if (!autoScroll.enabled) { setAutoScrollEnabled(true); showReaderToast('▶ Auto-scroll ON'); }
    else { autoScroll.clickReverse = false; autoScroll.clickPaused = !autoScroll.clickPaused; updateAutoScrollUI(); }
  } else if ((e.key === 'r' || e.key === 'R') && !e.target.closest('input, select')) {
    e.preventDefault();
    if (!autoScroll.enabled) setAutoScrollEnabled(true);
    autoScroll.clickPaused = false;
    autoScroll.clickReverse = !autoScroll.clickReverse;
    autoScroll.ended = false;
    autoScroll.carry = 0;
    updateAutoScrollUI();
    showReaderToast(autoScroll.clickReverse ? '▲ Reverse scroll ON' : '▶ Forward scroll');
  } else if (e.key === 'ArrowUp' && autoScroll.enabled) {
    e.preventDefault(); nudgeAutoSpeed(0.25);
  } else if (e.key === 'ArrowDown' && autoScroll.enabled) {
    e.preventDefault(); nudgeAutoSpeed(-0.25);
  } else if ((e.key === 'b' || e.key === 'B') && !e.target.closest('input, select')) {
    e.preventDefault(); addCurrentPageBookmark();
  }
});

setInterval(() => {
  if (document.visibilityState === 'visible') poll();
}, 2500);
poll();
loadLibrary();
loadCatalog();
