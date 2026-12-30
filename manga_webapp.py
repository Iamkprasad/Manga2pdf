#!/usr/bin/env python3
import hashlib, io, json, logging, mimetypes, os, re, shutil, socket, threading, time, zipfile
import xml.etree.ElementTree as ET
from xml.sax.saxutils import escape as xml_esc
from collections import deque
from concurrent.futures import ThreadPoolExecutor, as_completed
from html import unescape
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, quote, unquote, urljoin, urlparse
import requests
from requests.adapters import HTTPAdapter
from PIL import Image
from pypdf import PdfWriter
from requests.utils import requote_uri

OUT = os.environ.get('MANGA_OUT', os.path.join(os.path.dirname(__file__), 'manga_downloads'))
LOG_DIR = os.path.join(OUT, 'logs')
os.makedirs(LOG_DIR, exist_ok=True)
LOG_FILE = os.path.join(LOG_DIR, 'manga2pdf.log')
_logger = logging.getLogger('manga2pdf')
_logger.setLevel(logging.INFO)
if not _logger.handlers:
    _fh = logging.FileHandler(LOG_FILE, encoding='utf-8')
    _fh.setFormatter(logging.Formatter('%(asctime)s %(levelname)s %(message)s'))
    _logger.addHandler(_fh)
HEADERS = {"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36"}
QUALITY = {'original': (None, None), 'balanced': (1000, 72), 'compact': (700, 62)}
state = {"running": False, "stopping": False, "stopped": False, "log": [], "done": 0, "total": 0,
         "title": "", "current": "", "page_done": 0, "page_total": 0, "error": "",
         "failed": [], "queue": []}
stop_event = threading.Event()
_queue_lock = threading.Lock()
_job_queue = deque()
_last_job = {}
BACKUP_FILE = os.path.join(OUT, '_library_backup.json')
IMAGE_EXTS = ('.jpg', '.jpeg', '.png', '.webp', '.gif', '.avif', '.bmp')

def _queue_summary():
    return [
        {
            'url': j['url'],
            'label': j.get('label') or j['url'].rstrip('/').split('/')[-1].replace('-', ' ')[:48],
            'count': len(j['selected']) if j.get('selected') else 0,
        }
        for j in _job_queue
    ]

def _sync_queue_state():
    state["queue"] = _queue_summary()

def _enqueue_job(job):
    with _queue_lock:
        if not state["running"]:
            state["running"] = True
            t = threading.Thread(target=run_job, kwargs=job, daemon=True)
            t.start()
            return {'ok': True, 'queued': False, 'position': 0}
        _job_queue.append(job)
        _sync_queue_state()
        return {'ok': True, 'queued': True, 'position': len(_job_queue)}

def _host_headers(url, referer=None):
    host = (urlparse(url).hostname or '').lower()
    if host.endswith(('mangadex.org', 'mangadex.network')):
        return {'User-Agent': 'Manga2PDF/1.0'}
    h = dict(HEADERS)
    if host.endswith('pstatic.net'):
        h['Referer'] = 'https://www.webtoons.com/'
    elif referer and referer.startswith(('http://', 'https://')):
        h['Referer'] = referer
    return h

def _get_with_retry(url, session, referer=None, tries=3, timeout=45):
    clean = requote_uri(url.split('#')[0])
    h = _host_headers(clean, referer)
    last_err = None
    for attempt in range(tries):
        if stop_event.is_set():
            raise Cancelled()
        try:
            r = session.get(clean, headers=h, timeout=timeout)
            if r.status_code in (429, 500, 502, 503, 504) and attempt < tries - 1:
                time.sleep(0.6 * (2 ** attempt))
                continue
            r.raise_for_status()
            return r
        except Cancelled:
            raise
        except Exception as e:
            last_err = e
            if attempt < tries - 1:
                time.sleep(0.6 * (2 ** attempt))
    raise last_err

def _mount_pool(session, size=10):
    adapter = HTTPAdapter(pool_connections=size, pool_maxsize=size, max_retries=0)
    session.mount('https://', adapter)
    session.mount('http://', adapter)
    return session

class Cancelled(Exception):
    pass

def log(msg, level='info'):
    line = str(msg)
    state["log"] = (state["log"] + [line])[-200:]
    getattr(_logger, level, _logger.info)(line)
    print(line, flush=True)

def log_event(level, msg, **ctx):
    entry = msg if not ctx else msg + ' | ' + ' '.join(f'{k}={v}' for k, v in ctx.items())
    log(entry, level=level)

def get(url, session, referer=None):
    h = dict(HEADERS)
    if referer:
        h["Referer"] = referer
    r = session.get(requote_uri(url.split('#')[0]), headers=h, timeout=60)
    r.raise_for_status()
    return r

def chapter_num(url):
    m = re.search(r'[?&](?:num|episode_no)=([0-9]+(?:[.\-][0-9]+)?)', url, re.I)
    if m: return m.group(1)
    m = re.search(r'chapter[-=/]([0-9]+(?:[.\-][0-9]+)?)', url, re.I)
    return m.group(1) if m else None

def chapter_key(url):
    num = chapter_num(url)
    if not num: return (10**9,)
    parts = re.split(r'[.\-]', num)
    return tuple(int(p) for p in parts)

def chapter_name(url):
    num = chapter_num(url)
    if not num: return 'chapter-unknown'
    parts = re.split(r'[.\-]', num)
    if len(parts) == 2:
        return f"Chapter-{int(parts[0]):03d}.{parts[1]}"
    return f"Chapter-{int(parts[0]):03d}"

def page_cover(html, page_url):
    for tag in re.findall(r'<meta[^>]+>', html, re.I):
        if re.search(r'(?:property|name)=["\'](?:og:image|twitter:image)["\']', tag, re.I):
            m = re.search(r'content=["\']([^"\']+)["\']', tag, re.I)
            if m:
                return urljoin(page_url, unescape(m.group(1).strip()))
    for tag in re.findall(r'<img[^>]+>', html, re.I):
        if re.search(r'(?:cover|poster|featured|thumb)', tag, re.I):
            m = re.search(r"""\bsrc=['"]([^'"]+)['"]""", tag, re.I)
            if m:
                return urljoin(page_url, unescape(m.group(1).strip()))
    return ''

def parse_series(series_url, html):
    base = re.match(r'https?://[^/]+', series_url).group(0)
    # prefer /comic/ or /manga/ chapter links
    pairs = re.findall(r'<a[^>]+href="((?:https?://[^"]+)?/(?:comic|manga)/[^"]*chapter[^"]*)"[^>]*>(.*?)</a>', html, re.I|re.S)
    if not pairs:
        # fallback: any link containing chapter
        pairs = re.findall(r'<a[^>]+href="((?:https?://[^"]+)?/[^"]*chapter[^"]*)"[^>]*>(.*?)</a>', html, re.I|re.S)
    norm=[]
    # some sites embed the full chapter list as page data instead of <a> tags
    series_base = series_url.split('#')[0].split('?')[0].rstrip('/')
    for slug in re.findall(r'slug:"(chapter-[^"]+)"', html):
        norm.append(series_base + '/' + slug + '/')
    for href, text in pairs:
        l = href
        if l.startswith('/'): l = base + l
        l = l.split('#')[0]
        label = re.sub(r'<[^>]+>', ' ', text)
        label = re.sub(r'\s+', ' ', label).strip()
        # if URL has no chapter number, derive from anchor text
        if not chapter_num(l):
            mnum = re.search(r'chapter\s*([0-9]+(?:[.\-][0-9]+)?)', label, re.I)
            if mnum:
                l = l + '#chapter-' + mnum.group(1).replace('.', '-')
        norm.append(l)
    # keep links under the series path when the page also lists other series
    sp = urlparse(series_url).path.rstrip('/') + '/'
    same = [l for l in norm if urlparse(l).path.startswith(sp)]
    if sp != '/' and same:
        norm = same
    # dedupe by path + chapter number (collapses cross-subdomain/redundant links), prefer same host
    by_path={}
    for l in norm:
        num = chapter_num(l)
        path = re.sub(r'^https?://[^/]+', '', l)
        key = ('num', num) if num else path
        if key not in by_path or (base in l and base not in by_path.get(key, '')) or (num and base in l):
            by_path[key] = l
    out = list(by_path.values())
    out.sort(key=chapter_key)
    m = re.search(r'<h1[^>]*>(.*?)</h1>', html, re.I|re.S)
    title = re.sub(r'\s+', ' ', re.sub(r'<[^>]+>', ' ', m.group(1))).strip() if m else urlparse(series_url).path.strip('/').split('/')[-1]
    return unescape(title), out, page_cover(html, series_url)

def list_chapters(series_url, session):
    html = get(series_url, session).text
    title, out, _ = parse_series(series_url, html)
    return title, out

def _mangadex_id(url):
    m = re.search(r'mangadex\.org/title/([a-f0-9-]+)', url, re.I)
    return m.group(1) if m else None

def _mangadex_chapter_id(url):
    m = re.search(r'mangadex\.org/chapter/([a-f0-9-]+)', url, re.I)
    return m.group(1) if m else None

def clean_synopsis(text, max_len=1400):
    if not text:
        return ''
    t = unescape(unescape(str(text)))
    t = re.sub(r'<br\s*/?>', '\n', t, flags=re.I)
    t = re.sub(r'</p\s*>', '\n', t, flags=re.I)
    t = re.sub(r'<[^>]+>', ' ', t)
    t = re.sub(r'\[([^\]]+)\]\([^\)]+\)', r'\1', t)
    t = re.sub(r'\*\*|\*|__|_', '', t)
    lines = [re.sub(r'[ \t]+', ' ', ln).strip() for ln in t.splitlines()]
    t = '\n'.join(ln for ln in lines if ln)
    if len(t) > max_len:
        t = t[:max_len - 1].rsplit(' ', 1)[0].rstrip(',;:') + '…'
    return t

def page_description(html):
    # Prefer rich Madara / theme summary blocks first
    for pat in (
        r'<div[^>]+class=["\'][^"\']*summary__content[^"\']*["\'][^>]*>(.*?)</div>',
        r'<div[^>]+class=["\'][^"\']*entry-content[^"\']*["\'][^>]*>(.*?)</div>',
        r'<div[^>]+class=["\'][^"\']*description-summary[^"\']*["\'][^>]*>(.*?)</div>',
        r'<p[^>]+class=["\'][^"\']*text-sm[^"\']*text-secondary[^"\']*["\'][^>]*>(.*?)</p>',
    ):
        mm = re.search(pat, html, re.I | re.S)
        if mm:
            d = clean_synopsis(mm.group(1))
            if len(d) >= 40:
                return d
    for pat in (
        r'<meta[^>]+property=["\']og:description["\'][^>]+content=["\']([^"\']+)["\']',
        r'<meta[^>]+name=["\']description["\'][^>]+content=["\']([^"\']+)["\']',
        r'<meta[^>]+content=["\']([^"\']+)["\'][^>]+(?:property|name)=["\'](?:og:)?description["\']',
    ):
        mm = re.search(pat, html, re.I)
        if mm:
            d = clean_synopsis(mm.group(1))
            if len(d) >= 20:
                return d
    return ''

def _mangadex_series_info(md_id, session):
    mdh = {'User-Agent': 'Manga2PDF/1.0'}
    r = session.get(f'https://api.mangadex.org/manga/{md_id}', params={'includes[]': 'cover_art'}, headers=mdh, timeout=30)
    r.raise_for_status()
    data = r.json().get('data', {}).get('attributes', {})
    titles = data.get('title', {})
    title = titles.get('en') or next(iter(titles.values()), 'MangaDex Series')
    desc_map = data.get('description') or {}
    description = clean_synopsis(desc_map.get('en') or next(iter(desc_map.values()), ''))
    cover = ''
    for rel in r.json().get('data', {}).get('relationships', []):
        if rel.get('type') == 'cover_art':
            fn = rel.get('attributes', {}).get('fileName')
            if fn:
                cover = f'https://uploads.mangadex.org/covers/{md_id}/{fn}.256.jpg'
            break
    chapters = []
    offset = 0
    while True:
        rr = session.get(f'https://api.mangadex.org/manga/{md_id}/feed', params={
            'translatedLanguage[]': 'en', 'order[chapter]': 'asc', 'limit': 500, 'offset': offset,
            'contentRating[]': ['safe','suggestive','erotica','pornographic'],
        }, headers=mdh, timeout=30)
        rr.raise_for_status()
        payload = rr.json()
        items = payload.get('data', [])
        for it in items:
            attrs = it.get('attributes', {})
            if attrs.get('externalUrl'): continue
            cid = it.get('id')
            num = (attrs.get('chapter') or '').strip()
            if not cid: continue
            name_num = num or '0'
            url = f'https://mangadex.org/chapter/{cid}?num={quote(name_num, safe=".-")}'
            chapters.append({'url': url, 'name': chapter_name(url), 'number': num})
        total = payload.get('total', 0)
        offset += len(items)
        if not items or offset >= total:
            break
    seen = set(); out = []
    for c in chapters:
        k = c['number'] or c['url']
        if k in seen: continue
        seen.add(k); out.append(c)
    return {'title': title, 'cover': cover, 'description': description, 'chapters': out}

_CHAPTER_IMG_CACHE = {}

def _mangadex_chapter_images(cid, session):
    try:
        r = session.get(
            f'https://api.mangadex.org/at-home/server/{cid}',
            headers={'User-Agent': 'Manga2PDF/1.0', 'Connection': 'close'},
            timeout=(5, 12),
        )
    except requests.exceptions.Timeout:
        raise RuntimeError('MangaDex image server timed out (rate-limited). Try again in a moment, or pick a MangaRead/MangaPill/WeebCentral source.')
    if 'edge/challenge' in r.url or 'text/html' in r.headers.get('Content-Type', '').lower():
        raise RuntimeError('MangaDex requested browser verification for this chapter. Try again later or use a MangaRead/MangaPill/WeebCentral source.')
    r.raise_for_status()
    d = r.json()
    base = d.get('baseUrl', '').rstrip('/')
    ch = d.get('chapter', {})
    h = ch.get('hash', '')
    data = ch.get('data', [])
    if not base or not h or not data:
        return []
    return [f'{base}/data/{h}/{fn}' for fn in data]

def _weebcentral_id(url):
    m = re.search(r'weebcentral\.com/series/([A-Za-z0-9]+)', url, re.I)
    return m.group(1) if m else None

def _weebcentral_chapter_id(url):
    m = re.search(r'weebcentral\.com/chapters/([A-Za-z0-9]+)', url, re.I)
    return m.group(1) if m else None

def _weebcentral_series_info(series_url, wc_id, session):
    r = get(series_url, session)
    html = r.text
    mh = re.search(r'<h1[^>]*>(.*?)</h1>', html, re.I | re.S)
    title = unescape(re.sub(r'\s+', ' ', re.sub(r'<[^>]+>', ' ', mh.group(1))).strip()) if mh else 'WeebCentral Series'
    cover = page_cover(html, series_url)
    description = page_description(html)
    rc = get(f'https://weebcentral.com/series/{wc_id}/full-chapter-list', session)
    chapters = []
    seen = set()
    for href, body in re.findall(r'<a[^>]+href=["\']([^"\']*?/chapters/[^"\']+)["\'][^>]*>(.*?)</a>', rc.text, re.I | re.S):
        cm = re.search(r'/chapters/([A-Za-z0-9]+)', href)
        if not cm:
            continue
        cid = cm.group(1)
        if cid in seen:
            continue
        seen.add(cid)
        label = re.sub(r'\s+', ' ', re.sub(r'<[^>]+>', ' ', body)).strip()
        nm = re.search(r'(?:chapter|episode|ep\.?|ch\.?)\s*([0-9]+(?:[.\-][0-9]+)?)', label, re.I)
        if not nm:
            nm = re.search(r'\b([0-9]+(?:\.[0-9]+)?)\b', label)
        num = nm.group(1) if nm else ''
        ch_url = f'https://weebcentral.com/chapters/{cid}' + (f'?num={quote(num, safe=".-")}' if num else '')
        chapters.append({'url': ch_url, 'name': chapter_name(ch_url) if num else (label or cid), 'number': num})
    chapters.sort(key=lambda c: chapter_key(c['url']))
    return {'title': title, 'cover': cover, 'description': description, 'chapters': chapters}

def _weebcentral_chapter_images(cid, session):
    r = get(f'https://weebcentral.com/chapters/{cid}/images?is_prev=False&current_page=1&reading_style=long_strip', session)
    out = []
    seen = set()
    for tag in re.findall(r'<img\b[^>]*>', r.text, re.I):
        mm = re.search(r'(?:^|\s)src=["\'](https?://[^"\']+)["\']', tag, re.I)
        if not mm:
            continue
        src = mm.group(1)
        if '/static/' in src or src.lower().endswith('.svg') or src in seen:
            continue
        seen.add(src)
        out.append(src)
    return out

def _mgeko_slug(url):
    m = re.search(r'mgeko\.cc/manga/([^/?#]+)', url, re.I)
    return m.group(1) if m else None

def _mgeko_series_info(series_url, slug, session):
    r = get(series_url, session)
    html = r.text
    mh = re.search(r'<h1[^>]*>(.*?)</h1>', html, re.I | re.S)
    title = unescape(re.sub(r'\s+', ' ', re.sub(r'<[^>]+>', ' ', mh.group(1))).strip()) if mh else slug.replace('-', ' ').title()
    cover = page_cover(html, series_url)
    description = page_description(html)
    rc = get(f'https://www.mgeko.cc/manga/{slug}/all-chapters/', session)
    links = []
    seen = set()
    for href in re.findall(r'href=["\']([^"\']*?/reader/en/[^"\']+)["\']', rc.text, re.I):
        u = urljoin('https://www.mgeko.cc', href.split('#')[0])
        if u not in seen:
            seen.add(u)
            links.append(u)
    links.sort(key=chapter_key)
    return {
        'title': title,
        'cover': cover,
        'description': description,
        'chapters': [{'url': u, 'name': chapter_name(u), 'number': chapter_num(u) or ''} for u in links],
    }

def _webtoons_meta(url):
    p = urlparse(url)
    host = (p.hostname or '').lower()
    if not host.endswith('webtoons.com'):
        return None
    m = re.search(r'(?:^|&)title_no=(\d+)', p.query)
    if not m:
        return None
    is_canvas = '/canvas/' in p.path.lower()
    return is_canvas, m.group(1)

def _webtoons_chapter_check(url):
    p = urlparse(url)
    host = (p.hostname or '').lower()
    return host.endswith('webtoons.com') and ('episode_no=' in p.query or '/viewer' in p.path.lower())

def _webtoons_series_info(series_url, is_canvas, title_no, session):
    r = get(series_url, session, referer='https://www.webtoons.com/')
    html = r.text
    mh = re.search(r'<h[1-3][^>]*class=["\'][^"\']*subj[^"\']*["\'][^>]*>(.*?)</h[1-3]>', html, re.I | re.S)
    if not mh:
        mh = re.search(r'<meta[^>]+property=["\']og:title["\'][^>]+content=["\']([^"\']+)["\']', html, re.I)
        title = unescape(mh.group(1)).strip() if mh else f'Webtoon {title_no}'
    else:
        title = unescape(re.sub(r'\s+', ' ', re.sub(r'<[^>]+>', ' ', mh.group(1))).strip())
    cover = page_cover(html, series_url)
    dm = re.search(r'<p[^>]*class=["\'][^"\']*summary[^"\']*["\'][^>]*>(.*?)</p>', html, re.I | re.S)
    description = clean_synopsis(dm.group(1)) if dm else page_description(html)

    chapters = []
    kind = 'canvas' if is_canvas else 'webtoon'
    try:
        rj = session.get(
            f'https://m.webtoons.com/api/v1/{kind}/{title_no}/episodes?pageSize=2000',
            headers={'User-Agent': HEADERS['User-Agent'], 'Referer': 'https://m.webtoons.com/'},
            timeout=20,
        )
        rj.raise_for_status()
        ep_list = ((rj.json() or {}).get('result') or {}).get('episodeList') or []
        seen_ep = set()
        for ep in sorted(ep_list, key=lambda e: int(e.get('episodeNo') or 0)):
            ep_no = int(ep.get('episodeNo') or 0)
            vlink = ep.get('viewerLink') or ''
            if not vlink or ep_no in seen_ep:
                continue
            seen_ep.add(ep_no)
            ep_url = urljoin('https://www.webtoons.com', vlink)
            ep_title = clean_synopsis(ep.get('episodeTitle') or f'Episode {ep_no}', 120)
            if ep_title and not re.match(rf'^Episode\s+{ep_no}$', ep_title, re.I):
                label = f'Ep. {ep_no} · {ep_title}'
            else:
                label = f'Episode {ep_no}'
            chapters.append({'url': ep_url, 'name': label, 'number': str(ep_no)})
    except Exception:
        pass

    if not chapters:
        seen_ep = set()
        for ep_no_s, body in re.findall(r'<li[^>]+id=["\']episode_(\d+)["\'][^>]*>(.*?)</li>', html, re.I | re.S):
            ep_no = int(ep_no_s)
            if ep_no in seen_ep:
                continue
            hm = re.search(r'href=["\']([^"\']+)["\']', body, re.I)
            if not hm:
                continue
            seen_ep.add(ep_no)
            sm = re.search(r'class=["\']subj["\'][^>]*>.*?<span[^>]*>(.*?)</span>', body, re.I | re.S)
            ep_title = clean_synopsis(sm.group(1), 120) if sm else f'Episode {ep_no}'
            chapters.append({'url': unescape(hm.group(1)), 'name': ep_title or f'Episode {ep_no}', 'number': str(ep_no)})
        chapters.sort(key=lambda c: int(c['number']))

    return {'title': title, 'cover': cover, 'description': description, 'chapters': chapters}

def _webtoons_chapter_images(url, session):
    html = get(url, session, referer='https://www.webtoons.com/').text
    tags = [t for t in re.findall(r'<img\b[^>]*>', html, re.I) if re.search(r'\bclass=["\'][^"\']*\b_images\b', t, re.I)]
    if not tags:
        block = re.search(r'id=["\']_imageList["\'][^>]*>(.*?)<!--', html, re.I | re.S)
        tags = re.findall(r'<img\b[^>]*>', block.group(1) if block else html, re.I)
    out = []
    seen = set()
    for tag in tags:
        m = re.search(r'\bdata-url=["\'](https?://[^"\']+)["\']', tag, re.I) or re.search(r'\bsrc=["\'](https?://[^"\']+)["\']', tag, re.I)
        if not m:
            continue
        src = unescape(m.group(1).strip())
        if 'bg_transparency' in src or 'webtoons-static' in src:
            continue
        if src not in seen:
            seen.add(src)
            out.append(src)
    return out

def get_series_info(series_url, session):
    wt = _webtoons_meta(series_url)
    if wt:
        return _webtoons_series_info(series_url, wt[0], wt[1], session)
    md = _mangadex_id(series_url)
    if md:
        return _mangadex_series_info(md, session)
    wc = _weebcentral_id(series_url)
    if wc:
        return _weebcentral_series_info(series_url, wc, session)
    mg = _mgeko_slug(series_url)
    if mg:
        return _mgeko_series_info(series_url, mg, session)
    r = get(series_url, session)
    req_path = urlparse(series_url).path.rstrip('/') or '/'
    fin_path = urlparse(r.url).path.rstrip('/') or '/'
    if req_path != '/' and fin_path == '/':
        raise RuntimeError('series page redirected to homepage (broken or outdated URL)')
    title, out, cover = parse_series(series_url, r.text)
    return {
        'title': title,
        'cover': cover,
        'description': page_description(r.text),
        'chapters': [{'url': u, 'name': chapter_name(u), 'number': chapter_num(u) or ''} for u in out],
    }

def _is_valid_image_file(path):
    try:
        if not os.path.isfile(path) or os.path.getsize(path) < 64:
            return False
        with open(path, 'rb') as f:
            head = f.read(64).lstrip().lower()
        if head.startswith((b'<html', b'<!doctype', b'<?xml', b'{')):
            return False
        with Image.open(path) as im:
            im.verify()
        return True
    except Exception:
        return False

def save_series_meta(series_dir, title, cover_url, session, series_url=None, total_chapters=None):
    meta = {'title': title, 'cover': ''}
    if series_url:
        meta['url'] = series_url
    if total_chapters:
        meta['total_chapters'] = int(total_chapters)
    if cover_url:
        try:
            is_md = urlparse(cover_url).hostname in ('uploads.mangadex.org', 'mangadex.org')
            h = {'User-Agent': 'Manga2PDF/1.0'} if is_md else dict(HEADERS)
            r = session.get(requote_uri(cover_url), headers=h, timeout=30)
            r.raise_for_status()
            ctype = r.headers.get('Content-Type', '').split(';')[0].strip().lower()
            if not ctype.startswith('image/'):
                raise ValueError(f'cover not an image ({ctype})')
            img = Image.open(io.BytesIO(r.content))
            img = img.convert('RGB')
            if img.width > 480:
                img = img.resize((480, max(1, round(img.height * 480 / img.width))), Image.LANCZOS)
            fn = '_cover.jpg'
            img.save(os.path.join(series_dir, fn), quality=85)
            meta['cover'] = fn
        except Exception as e:
            log(f'Cover skipped: {e}')
    if not meta['cover']:
        for ext in ('.jpg', '.webp', '.png', '.gif'):
            cp = os.path.join(series_dir, '_cover' + ext)
            if _is_valid_image_file(cp):
                meta['cover'] = '_cover' + ext
                break
    try:
        with open(os.path.join(series_dir, '_meta.json'), 'w') as f:
            json.dump(meta, f)
    except OSError:
        pass

_LOG_HINTS_CACHE = {'sig': None, 'hints': {}}

def _log_series_hints():
    if not os.path.isfile(LOG_FILE):
        return {}
    try:
        st = os.stat(LOG_FILE)
        sig = (st.st_mtime_ns, st.st_size)
        if sig == _LOG_HINTS_CACHE['sig']:
            return _LOG_HINTS_CACHE['hints']
        hints = {}
        with open(LOG_FILE, encoding='utf-8', errors='replace') as f:
            for line in f:
                m = re.search(r'preview ok \| url=(\S+)\s+title=(.+?)\s+chapters=(\d+)', line)
                if not m:
                    continue
                u, t, ch = m.group(1), m.group(2).strip(), int(m.group(3))
                nk = re.sub(r'[^a-z0-9]+', ' ', t.lower()).strip()
                if nk:
                    hints[nk] = {'url': u, 'total_chapters': ch}
        _LOG_HINTS_CACHE['sig'] = sig
        _LOG_HINTS_CACHE['hints'] = hints
        return hints
    except OSError:
        return {}

def build_library():
    items = []
    if not os.path.isdir(OUT):
        return items
    hints = _log_series_hints()
    for d in sorted(os.listdir(OUT)):
        full_dir = os.path.join(OUT, d)
        if d.startswith('.') or not os.path.isdir(full_dir):
            continue
        meta = {}
        try:
            with open(os.path.join(full_dir, '_meta.json')) as f:
                meta = json.load(f)
        except (OSError, ValueError):
            pass
        chapters = []
        total = 0
        newest = 0
        for fn in sorted(os.listdir(full_dir)):
            low = fn.lower()
            if not (low.endswith('.pdf') or low.endswith('.cbz')):
                continue
            p = os.path.join(full_dir, fn)
            if not os.path.isfile(p):
                continue
            fmt = 'cbz' if low.endswith('.cbz') else 'pdf'
            name = fn[:-4]
            if fmt == 'pdf' and name == d:  # merged book PDF is not a chapter
                continue
            try:
                size = os.path.getsize(p)
                mtime = int(os.path.getmtime(p))
            except OSError:
                continue
            chapters.append({'name': fn, 'title': name, 'number': chapter_num(name) or '', 'size': size, 'mtime': mtime, 'format': fmt})
            total += size
            newest = max(newest, mtime)
        if not chapters:
            continue
        chapters.sort(key=lambda c: chapter_key(c['name']))
        cover = meta.get('cover') if isinstance(meta.get('cover'), str) else ''
        if cover and not _is_valid_image_file(os.path.join(full_dir, os.path.basename(cover))):
            cover = ''
        title = meta.get('title') if isinstance(meta.get('title'), str) and meta.get('title') else d.replace('-', ' ')
        series_url = meta.get('url') if isinstance(meta.get('url'), str) else ''
        total_chapters = int(meta.get('total_chapters') or 0)
        if not series_url or not total_chapters:
            nk = re.sub(r'[^a-z0-9]+', ' ', title.lower()).strip()
            hint = hints.get(nk) or {}
            if not series_url:
                series_url = hint.get('url', '')
            if not total_chapters:
                total_chapters = int(hint.get('total_chapters') or 0)
        items.append({
            'key': d,
            'title': title,
            'cover': ('/files/' + quote(d) + '/' + quote(os.path.basename(cover))) if cover else '',
            'url': series_url,
            'totalChapters': total_chapters,
            'chapters': chapters,
            'size': total,
            'mtime': newest,
            'summary': meta.get('summary') if isinstance(meta.get('summary'), str) else '',
            'writer': meta.get('writer') if isinstance(meta.get('writer'), str) else '',
            'genre': meta.get('genre') if isinstance(meta.get('genre'), str) else '',
        })
    items.sort(key=lambda x: x['mtime'], reverse=True)
    return items

def _cache_chapter_imgs(url, now, res):
    if not res:
        return
    if len(_CHAPTER_IMG_CACHE) >= 120:
        expired = [k for k, (t, _) in _CHAPTER_IMG_CACHE.items() if now - t >= 1800]
        for k in expired:
            _CHAPTER_IMG_CACHE.pop(k, None)
        while len(_CHAPTER_IMG_CACHE) >= 120:
            oldest = min(_CHAPTER_IMG_CACHE, key=lambda k: _CHAPTER_IMG_CACHE[k][0])
            _CHAPTER_IMG_CACHE.pop(oldest, None)
    _CHAPTER_IMG_CACHE[url] = (now, res)

def chapter_images(url, session):
    now = time.time()
    cached = _CHAPTER_IMG_CACHE.get(url)
    if cached and now - cached[0] < 1800:
        return list(cached[1])
    md = _mangadex_chapter_id(url)
    if md:
        res = _mangadex_chapter_images(md, session)
        _cache_chapter_imgs(url, now, res)
        return res
    wc = _weebcentral_chapter_id(url)
    if wc:
        res = _weebcentral_chapter_images(wc, session)
        _cache_chapter_imgs(url, now, res)
        return res
    if _webtoons_chapter_check(url):
        res = _webtoons_chapter_images(url, session)
        _cache_chapter_imgs(url, now, res)
        return res
    html = get(url, session).text
    tags = re.findall(r'<img[^>]+>', html, re.I)
    # trust explicit reader-page markers so site chrome images are ignored
    for marker in (r'\bdata-reader-page-image\b', r'\bclass=["\'][^"\']*\bimgholder\b', r'\bclass=["\'][^"\']*\bwp-manga-chapter-img\b'):
        marked = [t for t in tags if re.search(marker, t, re.I)]
        if marked:
            tags = marked
            break
    imgs = []
    for tag in tags:
        if re.search(r'\b(?:class|id)=["\'][^"\']*(?:logo|avatar|icon)', tag, re.I):
            continue
        # prefer lazy-load attributes when src is placeholder
        src = ''
        m = re.search(r"""\bsrc=['"]([^'"]+)['"]""", tag, re.I)
        if m: src = m.group(1).strip()
        low = src.lower()
        placeholder = (not src or low.startswith('data:') or any(x in low for x in ('placeholder', '1x1', 'loading', 'blank', 'spacer')) or low.split('?')[0].endswith('.svg'))
        for attr in ('data-src', 'data-lazy-src', 'data-original', 'data-url'):
            m2 = re.search(rf"""\b{attr}=['"]([^'"]+)['"]""", tag, re.I)
            if m2 and placeholder:
                src = m2.group(1).strip()
                break
        if src: imgs.append(src)
    out = []
    for src in imgs:
        s = src.lower()
        if s.startswith('data:'):
            continue
        if any(x in s for x in ['ko-fi', 'logo', 'icon', 'avatar', 'gravatar', 'cup-border', 'favicon', 'spinner', 'loading', '/theme/', '/featured/']):
            continue
        if s.endswith('.svg'):
            continue
        if any(x in s for x in ['laiond.com', 'cdn', '/images/', 'wp-content/uploads', 'mangap', 'mangaread', '/chapter', '/upload']):
            out.append(src)
            continue
        # fallback: image extension
        if s.split('?')[0].endswith(('.jpg','.jpeg','.png','.webp')):
            out.append(src)
    # dedupe keep order
    seen=set(); res=[]
    for u in out:
        if u not in seen: seen.add(u); res.append(u)
    return res

def _safe_series_slug(name):
    return re.sub(r'[^A-Za-z0-9._-]+', '-', (name or '').strip()).strip('-') or 'Imported-Series'

def _derive_series_from_filename(filename):
    stem = os.path.splitext(os.path.basename(filename or 'chapter'))[0]
    cleaned = re.sub(r'(?i)(?:[._\-\s]+(?:ch(?:apter)?|ep(?:isode)?|vol(?:ume)?|v|c|#)\s*\d+(?:[.\-]\d+)?.*)$', '', stem)
    cleaned = re.sub(r'[._\-]+', ' ', cleaned).strip()
    return cleaned or re.sub(r'[._\-]+', ' ', stem).strip() or 'Imported Series'

def _cbz_image_entries(cbz_path):
    entries = []
    with zipfile.ZipFile(cbz_path, 'r') as zf:
        for info in zf.infolist():
            if info.is_dir():
                continue
            nm = info.filename
            if nm.startswith('__MACOSX/') or '/._' in nm or os.path.basename(nm).startswith('.'):
                continue
            if nm.lower().endswith(IMAGE_EXTS):
                entries.append(nm)
    def nkey(s):
        return [int(t) if t.isdigit() else t.lower() for t in re.split(r'(\d+)', s)]
    entries.sort(key=nkey)
    return entries

def _extract_cbz_cover(cbz_path, series_dir):
    for ext in ('.jpg', '.webp', '.png', '.gif'):
        if _is_valid_image_file(os.path.join(series_dir, '_cover' + ext)):
            return '_cover' + ext
    try:
        entries = _cbz_image_entries(cbz_path)
        if not entries:
            return ''
        with zipfile.ZipFile(cbz_path, 'r') as zf:
            raw = zf.read(entries[0])
        im = Image.open(io.BytesIO(raw))
        im = im.convert('RGB')
        if im.width > 480:
            im = im.resize((480, max(1, round(im.height * 480 / im.width))), Image.LANCZOS)
        out_fn = '_cover.jpg'
        im.save(os.path.join(series_dir, out_fn), quality=85)
        return out_fn
    except Exception:
        return ''

def _parse_comic_info(cbz_path):
    """Extract standard ComicInfo.xml metadata from a CBZ archive, if present."""
    info = {}
    try:
        with zipfile.ZipFile(cbz_path, 'r') as zf:
            xml_name = next((n for n in zf.namelist() if os.path.basename(n).lower() == 'comicinfo.xml'), None)
            if not xml_name:
                return info
            root = ET.fromstring(zf.read(xml_name))
        tag_map = {}
        for child in root:
            tag = child.tag.split('}')[-1].lower()
            if child.text and child.text.strip():
                tag_map[tag] = child.text.strip()
        for src, dst in (('series', 'series'), ('title', 'title'), ('number', 'number'),
                         ('summary', 'summary'), ('writer', 'writer'), ('genre', 'genre')):
            if src in tag_map:
                info[dst] = tag_map[src][:600 if dst == 'summary' else 180]
    except Exception:
        pass
    return info

def _update_series_meta(series_dir, title, cover_fn='', extra=None):
    meta_path = os.path.join(series_dir, '_meta.json')
    meta = {}
    try:
        with open(meta_path, encoding='utf-8') as f:
            meta = json.load(f)
    except (OSError, ValueError):
        pass
    if title and not meta.get('title'):
        meta['title'] = title
    if cover_fn and not meta.get('cover'):
        meta['cover'] = cover_fn
    if isinstance(extra, dict):
        for k in ('summary', 'writer', 'genre'):
            if extra.get(k) and not meta.get(k):
                meta[k] = extra[k]
    try:
        with open(meta_path, 'w', encoding='utf-8') as f:
            json.dump(meta, f)
    except OSError:
        pass

def scan_local_library():
    """Organize loose CBZ/PDF files in OUT (or MANGA_WATCH) and enrich covers + ComicInfo.xml."""
    os.makedirs(OUT, exist_ok=True)
    moved = 0
    enriched = 0
    skipped = 0
    watch_dir = os.environ.get('MANGA_WATCH', '').strip()

    def organize_file(src_path, move_file=True):
        nonlocal moved, enriched, skipped
        base = os.path.basename(src_path)
        ext = os.path.splitext(base)[1].lower()
        if ext not in ('.pdf', '.cbz'):
            return
        if ext == '.cbz' and not zipfile.is_zipfile(src_path):
            skipped += 1
            return
        cinfo = _parse_comic_info(src_path) if ext == '.cbz' else {}
        series_title = cinfo.get('series') or _derive_series_from_filename(base)
        slug = _safe_series_slug(series_title)
        sdir = os.path.join(OUT, slug)
        os.makedirs(sdir, exist_ok=True)
        dest = os.path.join(sdir, base)
        if os.path.abspath(src_path) != os.path.abspath(dest):
            if os.path.exists(dest) and os.path.getsize(dest) == os.path.getsize(src_path):
                skipped += 1
                return
            if move_file:
                os.replace(src_path, dest)
            else:
                shutil.copy2(src_path, dest)
            moved += 1
        cover_fn = _extract_cbz_cover(dest, sdir) if ext == '.cbz' else ''
        _update_series_meta(sdir, series_title, cover_fn, extra=cinfo)
        if cover_fn or cinfo:
            enriched += 1

    # 1. Loose files placed directly inside OUT
    for entry in sorted(os.listdir(OUT)):
        full = os.path.join(OUT, entry)
        if os.path.isfile(full) and entry.lower().endswith(('.pdf', '.cbz')):
            organize_file(full, move_file=True)

    # 2. Optional external watch folder (copy new files only, never delete user originals)
    if watch_dir and os.path.isdir(watch_dir) and os.path.abspath(watch_dir) != os.path.abspath(OUT):
        for entry in sorted(os.listdir(watch_dir)):
            full = os.path.join(watch_dir, entry)
            if os.path.isfile(full) and entry.lower().endswith(('.pdf', '.cbz')):
                organize_file(full, move_file=False)

    # 3. Enrich existing series folders missing cover or ComicInfo metadata
    for d in sorted(os.listdir(OUT)):
        sdir = os.path.join(OUT, d)
        if d.startswith('.') or not os.path.isdir(sdir) or d in ('logs', 'cover_cache'):
            continue
        has_cover = any(_is_valid_image_file(os.path.join(sdir, '_cover' + ext)) for ext in ('.jpg', '.webp', '.png', '.gif'))
        meta_path = os.path.join(sdir, '_meta.json')
        meta = {}
        try:
            with open(meta_path, encoding='utf-8') as f:
                meta = json.load(f)
        except (OSError, ValueError):
            pass
        need_meta = not meta.get('summary') or not meta.get('genre')
        if has_cover and not need_meta:
            continue
        for fn in sorted(os.listdir(sdir)):
            if not fn.lower().endswith('.cbz'):
                continue
            fp = os.path.join(sdir, fn)
            cinfo = _parse_comic_info(fp) if need_meta else {}
            cover_fn = _extract_cbz_cover(fp, sdir) if not has_cover else ''
            if cover_fn or cinfo:
                _update_series_meta(sdir, cinfo.get('series') or meta.get('title') or d.replace('-', ' '), cover_fn, extra=cinfo)
                enriched += 1
                if cover_fn:
                    has_cover = True
                if cinfo:
                    need_meta = False
            if has_cover and not need_meta:
                break
    return {'ok': True, 'organized': moved, 'enriched': enriched, 'skipped': skipped}

def _opds_root_xml():
    items = build_library()
    now = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
    entries = []
    for s in items:
        key = s['key']
        title = xml_esc(s['title'])
        summary = xml_esc(f"{len(s['chapters'])} chapter(s)")
        href = f"/opds/series/{quote(key, safe='')}"
        cover_link = ''
        if s.get('cover'):
            chref = f"/files/{quote(key, safe='')}/{quote(os.path.basename(s['cover']), safe='')}"
            cover_link = f'<link rel="http://opds-spec.org/image/thumbnail" href="{xml_esc(chref)}" type="image/jpeg"/>'
        entries.append(
            f'<entry><title>{title}</title><id>urn:manga2pdf:series:{xml_esc(key)}</id>'
            f'<updated>{now}</updated><summary>{summary}</summary>'
            f'<link rel="subsection" href="{xml_esc(href)}" type="application/atom+xml;profile=opds-catalog;kind=acquisition"/>'
            f'{cover_link}</entry>'
        )
    return (
        '<?xml version="1.0" encoding="utf-8"?>'
        '<feed xmlns="http://www.w3.org/2005/Atom">'
        '<id>urn:manga2pdf:opds:root</id><title>Manga2PDF Library</title>'
        f'<updated>{now}</updated>'
        '<link rel="self" href="/opds" type="application/atom+xml;profile=opds-catalog;kind=navigation"/>'
        + ''.join(entries) + '</feed>'
    )

def _opds_series_xml(series_key):
    items = build_library()
    s = next((x for x in items if x['key'] == series_key), None)
    if not s:
        return None
    now = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
    entries = []
    for ch in s['chapters']:
        fn = ch['name']
        fmt = ch.get('format') or ('cbz' if fn.lower().endswith('.cbz') else 'pdf')
        mime = 'application/vnd.comicbook+zip' if fmt == 'cbz' else 'application/pdf'
        href = f"/opds/file/{quote(series_key, safe='')}/{quote(fn, safe='')}"
        entries.append(
            f'<entry><title>{xml_esc(ch["title"])}</title>'
            f'<id>urn:manga2pdf:ch:{xml_esc(series_key)}:{xml_esc(fn)}</id>'
            f'<updated>{now}</updated>'
            f'<link rel="http://opds-spec.org/acquisition" href="{xml_esc(href)}" type="{mime}" length="{int(ch.get("size") or 0)}"/>'
            '</entry>'
        )
    return (
        '<?xml version="1.0" encoding="utf-8"?>'
        '<feed xmlns="http://www.w3.org/2005/Atom">'
        f'<id>urn:manga2pdf:series:{xml_esc(series_key)}</id>'
        f'<title>{xml_esc(s["title"])}</title><updated>{now}</updated>'
        f'<link rel="self" href="/opds/series/{quote(series_key, safe="")}" type="application/atom+xml;profile=opds-catalog;kind=acquisition"/>'
        + ''.join(entries) + '</feed>'
    )

def download_pdf(url, out_path, session, page_from=None, page_to=None, quality='balanced', progress=None):
    img_urls = chapter_images(url, session)
    if not img_urls:
        raise RuntimeError('no images found')
    total = len(img_urls)
    if page_from or page_to:
        start = max(1, page_from or 1)
        end = min(total, page_to or total)
        if start > end or start > total:
            raise RuntimeError(f'page range {page_from or 1}-{page_to or total} out of bounds (chapter has {total} pages)')
        img_urls = img_urls[start - 1:end]
    max_w, jq = QUALITY.get(quality, QUALITY['balanced'])
    # shortcut: gap/max height trade image-break count vs reader canvas size; raise MAX_H if you don't use the built-in reader.
    GAP = 2
    MAX_H = 10000
    writer = PdfWriter(); tmps = []
    tmp = out_path[:-4] + '.tmp.pdf'
    chunk = []
    img = None

    def flush(items, page_i):
        w = max(im.width for im, _ in items)
        h = sum(ih for _, ih in items) + GAP * (len(items) - 1)
        canvas = Image.new('RGB', (w, h), 'white')
        y = 0
        for im, ih in items:
            canvas.paste(im, ((w - im.width) // 2, y))
            y += ih + GAP
            im.close()
        name = out_path[:-4] + f'.p{page_i}.tmp.pdf'
        if jq:
            canvas.save(name, quality=jq)
        else:
            canvas.save(name)
        canvas.close(); writer.append(name); tmps.append(name)

    host = (urlparse(img_urls[0]).hostname or '').lower()
    workers = 2 if host.endswith(('mangadex.org', 'mangadex.network')) else 5
    page_bytes = [None] * len(img_urls)
    done_count = 0
    count_lock = threading.Lock()

    def fetch_one(idx, img_url):
        nonlocal done_count
        if stop_event.is_set():
            raise Cancelled()
        r = _get_with_retry(img_url, session, referer=url, tries=3, timeout=45)
        with count_lock:
            done_count += 1
            cur = done_count
        if progress:
            progress(cur, len(img_urls))
        return idx, r.content

    try:
        with ThreadPoolExecutor(max_workers=workers) as ex:
            futs = [ex.submit(fetch_one, i, u) for i, u in enumerate(img_urls)]
            for fut in as_completed(futs):
                idx, content = fut.result()
                page_bytes[idx] = content
        chunk_h = 0; page_i = 0
        for i, content in enumerate(page_bytes):
            if stop_event.is_set():
                raise Cancelled()
            img = Image.open(io.BytesIO(content))
            if img.mode != 'RGB': img = img.convert('RGB')
            if max_w and img.width > max_w:
                img = img.resize((max_w, max(1, round(img.height * max_w / img.width))), Image.LANCZOS)
            ih = img.height
            next_h = ih if not chunk else chunk_h + GAP + ih
            if chunk and next_h > MAX_H:
                flush(chunk, page_i); page_i += 1
                chunk = []; chunk_h = 0
            chunk.append((img, ih))
            chunk_h = ih if len(chunk) == 1 else chunk_h + GAP + ih
            page_bytes[i] = None
        if chunk:
            flush(chunk, page_i)
        writer.write(tmp); writer.close(); os.replace(tmp, out_path)
    except BaseException:
        try:
            if img is not None: img.close()
        except Exception: pass
        for im, _ in chunk:
            try: im.close()
            except Exception: pass
        try: writer.close()
        except Exception: pass
        for p in tmps + [tmp]:
            try: os.remove(p)
            except OSError: pass
        raise
    for p in tmps:
        try: os.remove(p)
        except OSError: pass
    return len(img_urls)

def merge_book(out_dir, chapters, title):
    writer = PdfWriter(); added=0
    for url in chapters:
        p = os.path.join(out_dir, f"{chapter_name(url)}.pdf")
        if os.path.exists(p) and os.path.getsize(p) > 0:
            writer.append(p); added += 1
    safe = re.sub(r'[^A-Za-z0-9._-]+', '-', title).strip('-') or 'book'
    book = os.path.join(out_dir, safe + '.pdf')
    tmp = book[:-4] + '.tmp.pdf'
    writer.write(tmp); writer.close(); os.replace(tmp, book)
    return added, book

def run_job(series_url, selected=None, page_from=None, page_to=None, quality='balanced', make_book=False, label=None):
    state.update({"running": True, "stopping": False, "stopped": False, "error": "", "done": 0, "total": 0,
                  "log": [], "title": "", "current": "", "page_done": 0, "page_total": 0, "failed": []})
    stop_event.clear()
    _last_job.clear()
    _last_job.update({"url": series_url, "page_from": page_from, "page_to": page_to,
                      "quality": quality, "make_book": make_book, "label": label})
    try:
        log_event('info', 'job start', url=series_url, quality=quality, make_book=make_book, page_from=page_from, page_to=page_to)
        with _mount_pool(requests.Session(), 10) as s:
            info = get_series_info(series_url, s)
            title = info['title']
            all_chapters = [c['url'] for c in info['chapters']]
            chapters = list(all_chapters)
            if selected:
                picked = set(selected)
                chapters = [u for u in chapters if u in picked]
            state["title"] = title
            state["total"] = len(chapters)
            if not chapters:
                raise RuntimeError('no chapters selected or found')
            series_dir = os.path.join(OUT, _safe_series_slug(title))
            os.makedirs(series_dir, exist_ok=True)
            save_series_meta(series_dir, title, info['cover'], s, series_url=series_url, total_chapters=len(all_chapters))
        log_event('info', 'chapters resolved', title=title, count=len(chapters))
        with _mount_pool(requests.Session(), 10) as s:
            for i, url in enumerate(chapters, 1):
                if stop_event.is_set():
                    raise Cancelled()
                name = chapter_name(url)
                out_path = os.path.join(series_dir, f"{name}.pdf")
                if os.path.exists(out_path) and os.path.getsize(out_path) > 0:
                    state["done"] = i
                    log(f'[{i}/{len(chapters)}] {name} - exists, skip')
                    continue
                state["current"] = name
                state["page_done"] = 0
                state["page_total"] = 0
                def progress(done, total):
                    state["page_done"] = done
                    state["page_total"] = total
                try:
                    n = download_pdf(url, out_path, s, page_from, page_to, quality, progress)
                    state["done"] = i
                    log(f'[{i}/{len(chapters)}] {name} - {n} images')
                except Cancelled:
                    raise
                except Exception as e:
                    state["done"] = i
                    state["failed"] = (state["failed"] + [{"url": url, "name": name, "error": str(e)}])[-200:]
                    log_event('error', 'chapter failed', chapter=name, url=url, error=str(e))
                state["current"] = ""
                time.sleep(0.15)
        if make_book and not stop_event.is_set():
            added, book = merge_book(series_dir, chapters, title)
            log_event('info', 'book merged', file=book, chapters=added)
        elif not make_book:
            log('Merged book PDF skipped (one PDF per chapter).')
        if state["failed"]:
            log(f'Finished with {len(state["failed"])} failed chapter(s). Use RETRY FAILED to try again.')
        log_event('info', 'job done', title=state.get('title',''), done=state.get('done',0), total=state.get('total',0))
    except Cancelled:
        state["stopped"] = True
        log_event('warning', 'job stopped by user', title=state.get('title',''), done=state.get('done',0), total=state.get('total',0))
    except Exception as e:
        state["error"] = str(e)
        log_event('error', 'job failed', error=str(e), title=state.get('title',''))
    finally:
        state["current"] = ""
        state["stopping"] = False
        with _queue_lock:
            if _job_queue and not stop_event.is_set():
                next_job = _job_queue.popleft()
                _sync_queue_state()
                threading.Thread(target=run_job, kwargs=next_job, daemon=True).start()
            else:
                state["running"] = False
                _sync_queue_state()

def list_pdfs():
    items = []
    if os.path.isdir(OUT):
        for root, _, files in os.walk(OUT):
            for fn in files:
                if fn.lower().endswith('.pdf'):
                    p = os.path.join(root, fn)
                    rel = os.path.relpath(p, OUT)
                    items.append({"name": rel, "size": os.path.getsize(p), "mtime": int(os.path.getmtime(p))})
    items.sort(key=lambda x: x["mtime"], reverse=True)
    return items

ROOT = os.path.dirname(os.path.abspath(__file__))

def static_file(name):
    path = os.path.join(ROOT, name)
    if not os.path.isfile(path):
        return None
    ctype = {'html':'text/html; charset=utf-8','css':'text/css; charset=utf-8','js':'application/javascript; charset=utf-8','json':'application/json; charset=utf-8','png':'image/png','svg':'image/svg+xml'}.get(name.rsplit('.',1)[-1], 'application/octet-stream')
    return open(path,'rb').read(), ctype

_SEARCH_CACHE = {}

def _proxy_cover_url(cover, ref):
    if not cover:
        return ''
    return f'/api/cover?url={quote(cover, safe="")}&ref={quote(ref, safe="")}'

def _search_mangadex(q):
    r = requests.get(
        'https://api.mangadex.org/manga',
        params={
            'title': q,
            'limit': 8,
            'availableTranslatedLanguage[]': 'en',
            'contentRating[]': ['safe', 'suggestive'],
            'includes[]': 'cover_art',
            'order[relevance]': 'desc',
        },
        headers={'User-Agent': 'Manga2PDF/1.0', 'Connection': 'close'},
        timeout=(4, 6),
    )
    r.raise_for_status()
    out = []
    for m in (r.json().get('data') or []):
        mid = m.get('id')
        at = m.get('attributes') or {}
        titles = at.get('title') or {}
        title = titles.get('en') or next(iter(titles.values()), '')
        if not mid or not title:
            continue
        fn = ''
        for rel in (m.get('relationships') or []):
            if rel.get('type') == 'cover_art':
                fn = (rel.get('attributes') or {}).get('fileName') or ''
                break
        lang = (at.get('originalLanguage') or '').lower()
        tag = {'ko': 'manhwa', 'zh': 'manhua', 'zh-hk': 'manhua', 'en': 'comic'}.get(lang, 'manga')
        fmt_names = {(t.get('attributes') or {}).get('name', {}).get('en', '').lower() for t in (at.get('tags') or [])}
        if 'oneshot' in fmt_names:
            tag = 'oneshot'
        elif '4-koma' in fmt_names:
            tag = '4-koma'
        elif 'full color' in fmt_names and tag == 'manga':
            tag = 'full-color'
        u = f'https://mangadex.org/title/{mid}'
        cov = _proxy_cover_url(f'https://uploads.mangadex.org/covers/{mid}/{fn}.256.jpg', u) if fn else ''
        desc = clean_synopsis((at.get('description') or {}).get('en') or '', 220)
        genres = [(t.get('attributes') or {}).get('name', {}).get('en') for t in (at.get('tags') or []) if (t.get('attributes') or {}).get('group') == 'genre']
        out.append({'url': u, 'title': title, 'cover': cov, 'source': 'MangaDex', 'tag': tag, 'desc': desc, 'genres': [g for g in genres if g][:3]})
    return out

def _search_mangapill(q):
    r = requests.get('https://mangapill.com/search', params={'q': q}, headers=HEADERS, timeout=(4, 6))
    r.raise_for_status()
    blocks = re.findall(r'<a[^>]+href="(/manga/\d+/([^"]+))"[^>]*>\s*<figure[^>]*>.*?<img[^>]+(?:data-src|src)="([^"]+)"[^>]*>.*?</figure>\s*</a>\s*<div[^>]*>.*?<div[^>]*font-black[^>]*>(.*?)</div>', r.text, re.I | re.S)
    out = []
    seen = set()
    for href, slug, cov, raw_t in blocks[:8]:
        u = 'https://mangapill.com' + href
        if u in seen:
            continue
        seen.add(u)
        title = unescape(re.sub(r'\s+', ' ', re.sub(r'<[^>]+>', ' ', raw_t))).strip()
        if not title:
            continue
        tag = 'full-color' if 'color' in (slug + ' ' + title).lower() else 'manga'
        out.append({'url': u, 'title': title, 'cover': _proxy_cover_url(cov.strip(), u), 'source': 'MangaPill', 'tag': tag, 'desc': f'{title} on MangaPill', 'genres': []})
    return out

def _search_weebcentral(q):
    r = requests.get(
        'https://weebcentral.com/search/data',
        params={'text': q, 'sort': 'Best Match', 'order': 'Descending', 'display_mode': 'Full Display'},
        headers={**HEADERS, 'HX-Request': 'true'},
        timeout=(4, 6),
    )
    r.raise_for_status()
    arts = re.findall(r'<article\b[^>]*>(.*?)</article>', r.text, re.I | re.S)
    out = []
    seen = set()
    for art in arts[:8]:
        hm = re.search(r'href="(https://weebcentral\.com/series/[A-Za-z0-9]+/[^"]+)"', art, re.I)
        if not hm:
            continue
        u = hm.group(1)
        if u in seen:
            continue
        seen.add(u)
        tm = re.search(r'<h2[^>]*>(.*?)</h2>', art, re.I | re.S) or re.search(r'data-tip="([^"]+)"', art, re.I)
        title = unescape(re.sub(r'\s+', ' ', re.sub(r'<[^>]+>', ' ', tm.group(1))).strip()) if tm else ''
        if not title:
            continue
        im = re.search(r'<img[^>]+src="([^"]+)"', art, re.I)
        cov = _proxy_cover_url(im.group(1).strip(), u) if im else ''
        t_low = art.lower()
        tag = 'manhwa' if '>manhwa<' in t_low else ('manhua' if '>manhua<' in t_low else ('comic' if '>comic<' in t_low or '>oel<' in t_low else 'manga'))
        out.append({'url': u, 'title': title, 'cover': cov, 'source': 'WeebCentral', 'tag': tag, 'desc': f'{title} on WeebCentral', 'genres': []})
    return out

def _search_mangaread(q):
    r = requests.get('https://www.mangaread.org/', params={'s': q, 'post_type': 'wp-manga'}, headers=HEADERS, timeout=(4, 6))
    r.raise_for_status()
    cards = re.findall(r'<div[^>]+class="[^"]*tab-thumb[^"]*"[^>]*>.*?<a[^>]+href="([^"]+)"[^>]*title="([^"]+)"[^>]*>.*?<img[^>]+(?:data-src|src)="([^"]+)"', r.text, re.I | re.S)
    out = []
    seen = set()
    for u, raw_t, cov in cards[:8]:
        if u in seen or '/manga/' not in u:
            continue
        seen.add(u)
        title = unescape(raw_t).strip()
        if not title:
            continue
        out.append({'url': u, 'title': title, 'cover': _proxy_cover_url(cov.strip(), u), 'source': 'MangaRead', 'tag': 'manhwa', 'desc': f'{title} on MangaRead', 'genres': []})
    return out

def _search_webtoons(q):
    r = requests.get('https://www.webtoons.com/en/search/originals', params={'keyword': q}, headers={**HEADERS, 'Referer': 'https://www.webtoons.com/'}, timeout=(4, 6))
    r.raise_for_status()
    cards = re.findall(r'<a[^>]+href="(https://www\.webtoons\.com/en/([^/]+)/[^"]+title_no=\d+[^"]*)"[^>]*class="[^"]*_card_item[^"]*"[^>]*>.*?<img[^>]+src="([^"]+)"[^>]*>.*?<strong[^>]+class="title"[^>]*>(.*?)</strong>', r.text, re.I | re.S)
    out = []
    seen = set()
    for u, cat, cov, raw_t in cards[:8]:
        clean_u = unescape(u).split('&amp;')[0]
        if clean_u in seen:
            continue
        seen.add(clean_u)
        title = unescape(re.sub(r'\s+', ' ', raw_t)).strip()
        if not title:
            continue
        tag = 'comic' if cat.lower() in ('super-hero', 'sf', 'horror', 'slice-of-life') and 'batman' in title.lower() or cat.lower() in ('super-hero', 'sf') else 'webtoon'
        out.append({'url': clean_u, 'title': title, 'cover': _proxy_cover_url(cov.strip(), 'https://www.webtoons.com/'), 'source': 'Webtoons', 'tag': tag, 'desc': f'{cat.replace("-", " ").title()} series on Webtoons', 'genres': []})
    return out

def live_search_catalog(query):
    q = re.sub(r'\s+', ' ', (query or '').strip())
    if len(q) < 2:
        return []
    key = q.lower()
    now = time.time()
    cached = _SEARCH_CACHE.get(key)
    if cached and now - cached[0] < 300:
        return cached[1]
    providers = [_search_mangapill, _search_weebcentral, _search_mangadex, _search_mangaread, _search_webtoons]
    results = []
    with ThreadPoolExecutor(max_workers=5) as pool:
        futs = [pool.submit(fn, q) for fn in providers]
        for fut in futs:
            try:
                results.extend(fut.result(timeout=7) or [])
            except Exception:
                pass
    # Deduplicate by URL and rank by title closeness
    qn = re.sub(r'[^a-z0-9]+', ' ', key).strip()
    seen_u = set()
    uniq = []
    for it in results:
        u = it.get('url')
        if not u or u in seen_u:
            continue
        seen_u.add(u)
        tn = re.sub(r'[^a-z0-9]+', ' ', it.get('title', '').lower()).strip()
        score = 3 if tn == qn else (2 if tn.startswith(qn) else (1 if qn in tn else 0))
        uniq.append((score, -len(tn), it))
    uniq.sort(key=lambda x: (-x[0], x[1]))
    final = [x[2] for x in uniq[:30]]
    if len(_SEARCH_CACHE) >= 40:
        oldest = min(_SEARCH_CACHE, key=lambda k: _SEARCH_CACHE[k][0])
        _SEARCH_CACHE.pop(oldest, None)
    _SEARCH_CACHE[key] = (now, final)
    return final

class Handler(BaseHTTPRequestHandler):
    def _send(self, code, body, ctype='application/json', cache='no-store'):
        b = body if isinstance(body, (bytes, bytearray)) else body.encode()
        self.send_response(code)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(b)))
        self.send_header('Cache-Control', cache)
        self.end_headers()
        self.wfile.write(b)

    def _body(self):
        n = int(self.headers.get('Content-Length', 0) or 0)
        try:
            return json.loads(self.rfile.read(n) or b'{}')
        except Exception:
            return {}

    def do_GET(self):
        p = urlparse(self.path)
        if p.path == '/':
            p = type('x', (), {'path':'/index.html'})()
        if p.path in ('/index.html','/style.css','/app.js','/catalog.json','/manifest.json','/demon-kitty-mascot.png'):
            f = static_file(p.path.lstrip('/'))
            if f:
                body, ctype = f
                cache = 'public, max-age=300' if p.path in ('/catalog.json','/demon-kitty-mascot.png') else 'no-store'
                return self._send(200, body, ctype, cache)
            return self._send(404, 'not found', 'text/plain')
        if p.path == '/api/backup':
            if os.path.isfile(BACKUP_FILE):
                try:
                    return self._send(200, open(BACKUP_FILE, 'rb').read(), 'application/json')
                except OSError:
                    pass
            return self._send(200, json.dumps({}))
        if p.path == '/opds':
            return self._send(200, _opds_root_xml(), 'application/atom+xml; charset=utf-8')
        if p.path.startswith('/opds/series/'):
            sk = unquote(p.path[len('/opds/series/'):]).strip('/')
            xml = _opds_series_xml(sk)
            if xml is None:
                return self._send(404, 'not found', 'text/plain')
            return self._send(200, xml, 'application/atom+xml; charset=utf-8')
        if p.path.startswith('/opds/file/'):
            rest = p.path[len('/opds/file/'):]
            parts = rest.split('/', 1)
            if len(parts) != 2:
                return self._send(404, 'not found', 'text/plain')
            series, chapter = unquote(parts[0]), unquote(parts[1])
            root = os.path.normpath(OUT) + os.sep
            full = os.path.normpath(os.path.join(OUT, series, chapter))
            if (os.path.basename(series) != series or os.path.basename(chapter) != chapter
                    or not chapter.lower().endswith(('.pdf', '.cbz'))
                    or not full.startswith(root) or not os.path.isfile(full)):
                return self._send(404, 'not found', 'text/plain')
            mime = 'application/vnd.comicbook+zip' if chapter.lower().endswith('.cbz') else 'application/pdf'
            return self._send(200, open(full, 'rb').read(), mime)
        if p.path == '/api/cbz_pages':
            qs = parse_qs(p.query)
            series = (qs.get('series') or [''])[0].strip()
            chapter = (qs.get('chapter') or [''])[0].strip()
            root = os.path.normpath(OUT) + os.sep
            full = os.path.normpath(os.path.join(OUT, series, chapter))
            if (not series or not chapter or os.path.basename(series) != series
                    or os.path.basename(chapter) != chapter or not chapter.lower().endswith('.cbz')
                    or not full.startswith(root) or not os.path.isfile(full)):
                return self._send(404, json.dumps({'error': 'not found'}))
            try:
                return self._send(200, json.dumps({'pages': _cbz_image_entries(full)}))
            except Exception as e:
                return self._send(500, json.dumps({'error': str(e)}))
        if p.path == '/api/cbz_page':
            qs = parse_qs(p.query)
            series = (qs.get('series') or [''])[0].strip()
            chapter = (qs.get('chapter') or [''])[0].strip()
            entry = (qs.get('entry') or [''])[0]
            root = os.path.normpath(OUT) + os.sep
            full = os.path.normpath(os.path.join(OUT, series, chapter))
            if (not series or not chapter or not entry or os.path.basename(series) != series
                    or os.path.basename(chapter) != chapter or not chapter.lower().endswith('.cbz')
                    or not full.startswith(root) or not os.path.isfile(full)):
                return self._send(404, 'not found', 'text/plain')
            try:
                with zipfile.ZipFile(full, 'r') as zf:
                    data = zf.read(entry)
                ctype = mimetypes.guess_type(entry)[0] or 'image/jpeg'
                return self._send(200, data, ctype, 'public, max-age=3600')
            except Exception:
                return self._send(404, 'not found', 'text/plain')
        if p.path == '/api/status':
            return self._send(200, json.dumps(state))
        if p.path == '/api/logs':
            try:
                n = int((parse_qs(p.query).get('n') or ['200'])[0])
            except Exception:
                n = 200
            n = max(1, min(n, 2000))
            lines = []
            if os.path.isfile(LOG_FILE):
                with open(LOG_FILE, 'r', encoding='utf-8', errors='ignore') as f:
                    lines = f.read().splitlines()[-n:]
            return self._send(200, json.dumps({'file': LOG_FILE, 'lines': lines}))
        if p.path == '/api/pdfs':
            return self._send(200, json.dumps(list_pdfs()))
        if p.path == '/api/library':
            return self._send(200, json.dumps(build_library()))
        if p.path == '/api/search':
            q = (parse_qs(p.query).get('q') or [''])[0]
            return self._send(200, json.dumps({'query': q, 'results': live_search_catalog(q)}))
        if p.path == '/api/page':
            qs = parse_qs(p.query)
            url = (qs.get('url') or [''])[0]
            ref = (qs.get('ref') or [''])[0]
            if not url.startswith(('http://', 'https://')):
                return self._send(400, 'invalid url', 'text/plain')
            try:
                host = (urlparse(url).hostname or '').lower()
                is_md = host.endswith(('mangadex.org', 'mangadex.network'))
                h = {'User-Agent': 'Manga2PDF/1.0'} if is_md else dict(HEADERS)
                if not is_md:
                    if host.endswith('pstatic.net'):
                        h['Referer'] = 'https://www.webtoons.com/'
                    elif ref.startswith(('http://', 'https://')):
                        h['Referer'] = ref
                r = requests.get(requote_uri(url), headers=h, timeout=30)
                r.raise_for_status()
                ctype = r.headers.get('Content-Type', 'image/jpeg').split(';')[0].strip().lower()
                if not ctype.startswith('image/') or len(r.content) > 25 * 1024 * 1024:
                    raise ValueError(f'not an image ({ctype or "unknown"})')
                return self._send(200, r.content, ctype, 'public, max-age=3600')
            except Exception as e:
                log_event('warning', 'page stream failed', url=url, error=str(e))
                return self._send(502, 'image failed', 'text/plain')
        if p.path == '/api/cover':
            qs = parse_qs(p.query)
            url = (qs.get('url') or [''])[0]
            ref = (qs.get('ref') or [''])[0]
            if not url.startswith(('http://', 'https://')):
                return self._send(400, 'invalid url', 'text/plain')
            cache_dir = os.path.join(OUT, 'cover_cache')
            key = hashlib.sha1(url.encode('utf-8')).hexdigest()
            try:
                os.makedirs(cache_dir, exist_ok=True)
                # try cache
                for ext in ('.jpg', '.png', '.webp', '.gif', '.img'):
                    cp = os.path.join(cache_dir, key + ext)
                    if os.path.isfile(cp) and os.path.getsize(cp) > 0:
                        ctype = mimetypes.guess_type(cp)[0] or 'image/jpeg'
                        return self._send(200, open(cp, 'rb').read(), ctype, 'public, max-age=86400')
                fail_path = os.path.join(cache_dir, key + '.fail')
                if os.path.isfile(fail_path) and time.time() - os.path.getmtime(fail_path) < 3600:
                    return self._send(404, 'not found', 'text/plain')
                is_md = urlparse(url).hostname in ('uploads.mangadex.org', 'mangadex.org')
                h = {'User-Agent': 'Manga2PDF/1.0'} if is_md else dict(HEADERS)
                if not is_md:
                    if (urlparse(url).hostname or '').endswith('pstatic.net'):
                        h['Referer'] = 'https://www.webtoons.com/'
                    elif ref.startswith(('http://', 'https://')):
                        h['Referer'] = ref
                r = requests.get(requote_uri(url), headers=h, timeout=20)
                r.raise_for_status()
                ctype = r.headers.get('Content-Type', 'image/jpeg').split(';')[0].strip().lower()
                if not ctype.startswith('image/') or len(r.content) > 15 * 1024 * 1024:
                    raise ValueError(f'not an image ({ctype or "unknown type"})')
                data, ext, out_type = r.content, '.jpg', 'image/jpeg'
                try:
                    im = Image.open(io.BytesIO(r.content))
                    if im.mode in ('RGBA', 'LA', 'P'):
                        im = im.convert('RGBA')
                        bg = Image.new('RGB', im.size, 'white')
                        bg.paste(im, mask=im.split()[-1])
                        im = bg
                    else:
                        im = im.convert('RGB')
                    if im.width > 500:
                        im = im.resize((500, max(1, round(im.height * 500 / im.width))), Image.LANCZOS)
                    bio = io.BytesIO()
                    im.save(bio, format='JPEG', quality=82, optimize=True)
                    data = bio.getvalue()
                except Exception:
                    ext = {'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif'}.get(ctype, '.jpg')
                    out_type = ctype
                try:
                    with open(os.path.join(cache_dir, key + ext), 'wb') as f: f.write(data)
                    if os.path.exists(fail_path): os.remove(fail_path)
                except Exception:
                    pass
                return self._send(200, data, out_type, 'public, max-age=86400')
            except Exception as e:
                log_event('warning', 'cover fetch failed', url=url, error=str(e))
                try:
                    with open(os.path.join(cache_dir, key + '.fail'), 'w') as f: f.write(str(e))
                except Exception:
                    pass
                return self._send(404, 'not found', 'text/plain')
        if p.path.startswith('/pdfs/'):
            rel = unquote(p.path[len('/pdfs/'):])
            # prevent traversal
            full = os.path.normpath(os.path.join(OUT, rel))
            if (not full.startswith(os.path.normpath(OUT) + os.sep) or not os.path.isfile(full)
                    or not full.lower().endswith('.pdf')):
                return self._send(404, 'not found', 'text/plain')
            data = open(full, 'rb').read()
            return self._send(200, data, 'application/pdf')
        if p.path.startswith('/files/'):
            rel = unquote(p.path[len('/files/'):])
            full = os.path.normpath(os.path.join(OUT, rel))
            ctype = mimetypes.guess_type(full)[0] or ''
            if (not full.startswith(os.path.normpath(OUT) + os.sep) or not os.path.isfile(full)
                    or not ctype.startswith('image/')):
                return self._send(404, 'not found', 'text/plain')
            return self._send(200, open(full, 'rb').read(), ctype)
        if p.path.startswith('/vendor/'):
            rel = unquote(p.path[len('/vendor/'):])
            root = os.path.normpath(os.path.join(ROOT, 'vendor'))
            full = os.path.normpath(os.path.join(root, rel))
            if not full.startswith(root + os.sep) or not os.path.isfile(full):
                return self._send(404, 'not found', 'text/plain')
            ctype = mimetypes.guess_type(full)[0] or 'application/octet-stream'
            return self._send(200, open(full, 'rb').read(), ctype)
        return self._send(404, 'not found', 'text/plain')

    def do_POST(self):
        p = urlparse(self.path)
        if p.path == '/api/preview':
            body = self._body()
            url = (body.get('url') or '').strip()
            if not url.startswith(('http://', 'https://')):
                return self._send(400, json.dumps({'error': 'invalid url'}))
            t0 = time.time()
            log_event('info', 'preview start', url=url)
            try:
                with requests.Session() as s:
                    info = get_series_info(url, s)
                log_event('info', 'preview ok', url=url, title=info.get('title',''), chapters=len(info.get('chapters') or []), ms=int((time.time()-t0)*1000))
                return self._send(200, json.dumps(info))
            except Exception as e:
                log_event('error', 'preview failed', url=url, error=str(e), ms=int((time.time()-t0)*1000))
                return self._send(502, json.dumps({'error': str(e)}))
        if p.path == '/api/chapter_images':
            body = self._body()
            url = (body.get('url') or '').strip()
            if not url.startswith(('http://', 'https://')):
                return self._send(400, json.dumps({'error': 'invalid url'}))
            try:
                with requests.Session() as s:
                    imgs = chapter_images(url, s)
                return self._send(200, json.dumps({'images': imgs}))
            except Exception as e:
                log_event('error', 'chapter_images failed', url=url, error=str(e))
                return self._send(502, json.dumps({'error': str(e)}))
        if p.path == '/api/start':
            body = self._body()
            url = (body.get('url') or '').strip()
            if not url.startswith(('http://', 'https://')):
                return self._send(400, json.dumps({'error':'invalid url'}))
            selected = body.get('chapters') if isinstance(body.get('chapters'), list) else None
            if selected is not None:
                selected = [u for u in selected if isinstance(u, str) and u.startswith(('http://', 'https://'))]
                if not selected:
                    return self._send(400, json.dumps({'error':'no chapters selected'}))
            def to_int(v):
                try:
                    n = int(v)
                    return n if n > 0 else None
                except (TypeError, ValueError):
                    return None
            page_from = to_int(body.get('page_from'))
            page_to = to_int(body.get('page_to'))
            if page_from and page_to and page_from > page_to:
                return self._send(400, json.dumps({'error':'page range is invalid'}))
            quality = body.get('quality') if body.get('quality') in QUALITY else 'balanced'
            make_book = bool(body.get('make_book'))
            label = (body.get('title') or '').strip()[:60] or None
            log_event('info', 'download requested', url=url, selected=len(selected) if selected else 'all', page_from=page_from, page_to=page_to, quality=quality, make_book=make_book)
            res = _enqueue_job({
                'series_url': url, 'selected': selected, 'page_from': page_from,
                'page_to': page_to, 'quality': quality, 'make_book': make_book, 'label': label
            })
            return self._send(200, json.dumps(res))
        if p.path == '/api/retry_failed':
            failed = [f.get('url') for f in (state.get('failed') or []) if f.get('url')]
            if not failed or not _last_job.get('url'):
                return self._send(200, json.dumps({'ok': False, 'error': 'no failed chapters'}))
            res = _enqueue_job({
                'series_url': _last_job['url'], 'selected': failed,
                'page_from': _last_job.get('page_from'), 'page_to': _last_job.get('page_to'),
                'quality': _last_job.get('quality') or 'balanced',
                'make_book': False, 'label': (_last_job.get('label') or 'Retry failed')
            })
            res['count'] = len(failed)
            return self._send(200, json.dumps(res))
        if p.path == '/api/queue/clear':
            with _queue_lock:
                _job_queue.clear()
                _sync_queue_state()
            return self._send(200, json.dumps({'ok': True}))
        if p.path == '/api/backup':
            body = self._body()
            if not isinstance(body, dict):
                return self._send(400, json.dumps({'error': 'invalid json'}))
            try:
                tmp = BACKUP_FILE + '.tmp'
                with open(tmp, 'w', encoding='utf-8') as f:
                    json.dump(body, f)
                os.replace(tmp, BACKUP_FILE)
                return self._send(200, json.dumps({'ok': True}))
            except OSError as e:
                return self._send(500, json.dumps({'error': str(e)}))
        if p.path == '/api/scan_library':
            try:
                res = scan_local_library()
                log_event('info', 'library scanned', organized=res['organized'], enriched=res['enriched'], skipped=res['skipped'])
                return self._send(200, json.dumps(res))
            except Exception as e:
                return self._send(500, json.dumps({'error': str(e)}))
        if p.path == '/api/import':
            qs = parse_qs(p.query)
            raw_name = (qs.get('filename') or [''])[0].strip()
            raw_series = (qs.get('series') or [''])[0].strip()
            if not raw_name:
                return self._send(400, json.dumps({'error': 'missing filename'}))
            base_name = os.path.basename(raw_name)
            ext = os.path.splitext(base_name)[1].lower()
            if ext not in ('.pdf', '.cbz'):
                return self._send(400, json.dumps({'error': 'only .cbz and .pdf files are supported'}))
            n = int(self.headers.get('Content-Length', 0) or 0)
            if n <= 0 or n > 250 * 1024 * 1024:
                return self._send(400, json.dumps({'error': 'file empty or exceeds 250 MB limit'}))
            series_title = raw_series or _derive_series_from_filename(base_name)
            slug = _safe_series_slug(series_title)
            sdir = os.path.join(OUT, slug)
            os.makedirs(sdir, exist_ok=True)
            safe_stem = re.sub(r'[^A-Za-z0-9._ \-]+', '', os.path.splitext(base_name)[0]).strip() or 'chapter'
            dest = os.path.join(sdir, safe_stem + ext)
            tmp = dest + '.tmp'
            remaining = n
            try:
                with open(tmp, 'wb') as out_f:
                    while remaining > 0:
                        chunk = self.rfile.read(min(65536, remaining))
                        if not chunk:
                            break
                        out_f.write(chunk)
                        remaining -= len(chunk)
                if ext == '.cbz' and not zipfile.is_zipfile(tmp):
                    os.remove(tmp)
                    return self._send(400, json.dumps({'error': 'invalid CBZ archive'}))
                os.replace(tmp, dest)
                cinfo = _parse_comic_info(dest) if ext == '.cbz' else {}
                cover_fn = _extract_cbz_cover(dest, sdir) if ext == '.cbz' else ''
                _update_series_meta(sdir, cinfo.get('series') or series_title, cover_fn, extra=cinfo)
                log_event('info', 'local file imported', series=slug, file=os.path.basename(dest), bytes=n, comicinfo=bool(cinfo))
                return self._send(200, json.dumps({'ok': True, 'series': slug, 'title': cinfo.get('series') or series_title, 'file': os.path.basename(dest), 'format': ext[1:], 'comicInfo': cinfo}))
            except Exception as e:
                try:
                    if os.path.exists(tmp): os.remove(tmp)
                except OSError:
                    pass
                return self._send(500, json.dumps({'error': str(e)}))
        if p.path == '/api/stop':
            if state["running"]:
                stop_event.set()
                state["stopping"] = True
                log_event('warning', 'stop requested')
                return self._send(200, json.dumps({'ok': True}))
            return self._send(200, json.dumps({'ok': False, 'error': 'not running'}))
        if p.path == '/api/delete':
            body = self._body()
            root = os.path.normpath(OUT) + os.sep

            def inside(rel):
                full = os.path.normpath(os.path.join(OUT, rel))
                return full if full.startswith(root) else None

            series = (body.get('series') or '').strip()
            chapter = (body.get('chapter') or '').strip()
            if series:
                if os.path.basename(series) != series or series in ('.', '..'):
                    return self._send(404, json.dumps({'error': 'not found'}))
                sdir = inside(series)
                if not sdir or not os.path.isdir(sdir):
                    return self._send(404, json.dumps({'error': 'not found'}))
                if chapter:
                    if os.path.basename(chapter) != chapter or not chapter.lower().endswith(('.pdf', '.cbz')):
                        return self._send(404, json.dumps({'error': 'not found'}))
                    full = inside(os.path.join(series, chapter))
                    if not full or not os.path.isfile(full):
                        return self._send(404, json.dumps({'error': 'not found'}))
                    try:
                        os.remove(full)
                        return self._send(200, json.dumps({'ok': True}))
                    except OSError as e:
                        return self._send(500, json.dumps({'error': str(e)}))
                for fn in os.listdir(sdir):
                    full = inside(os.path.join(series, fn))
                    if not full or not os.path.isfile(full):
                        continue
                    if fn.lower().endswith(('.pdf', '.cbz')) or fn.startswith('_cover') or fn == '_meta.json':
                        try:
                            os.remove(full)
                        except OSError:
                            pass
                try:
                    os.rmdir(sdir)
                except OSError:
                    pass
                return self._send(200, json.dumps({'ok': True}))
            rel = (body.get('name') or '').strip()
            full = inside(rel) if rel else None
            if not full or not full.lower().endswith(('.pdf', '.cbz')) or not os.path.isfile(full):
                return self._send(404, json.dumps({'error': 'not found'}))
            try:
                os.remove(full)
                return self._send(200, json.dumps({'ok': True}))
            except OSError as e:
                return self._send(500, json.dumps({'error': str(e)}))
        return self._send(404, 'not found', 'text/plain')

    def log_message(self, fmt, *args):
        pass # keep console clean

def _detect_lan_ip():
    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        sock.settimeout(1.0)
        sock.connect(('8.8.8.8', 80))
        ip = sock.getsockname()[0]
        sock.close()
        return ip
    except Exception:
        return '127.0.0.1'

if __name__ == '__main__':
    import sys
    os.makedirs(OUT, exist_ok=True)
    port = int(os.environ.get('PORT', '8787'))
    lan = ('--lan' in sys.argv) or (os.environ.get('MANGA_LAN') == '1')
    host = '0.0.0.0' if lan else '127.0.0.1'
    server = ThreadingHTTPServer((host, port), Handler)
    print(f'Manga downloader running at http://127.0.0.1:{port}', flush=True)
    if lan:
        ip = _detect_lan_ip()
        print(f'LAN mode active — open on phone/tablet: http://{ip}:{port}', flush=True)
        print(f'OPDS feed for Mihon/KOReader/Panels: http://{ip}:{port}/opds', flush=True)
    else:
        print(f'OPDS feed: http://127.0.0.1:{port}/opds', flush=True)
    print(f'PDFs/CBZs saved to: {OUT}', flush=True)
    server.serve_forever()
