#!/usr/bin/env python3
import io, json, os, re, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse
import requests
from PIL import Image
from pypdf import PdfWriter
from requests.utils import requote_uri

OUT = os.environ.get('MANGA_OUT', os.path.join(os.path.dirname(__file__), 'manga_downloads'))
HEADERS = {"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36"}
state = {"running": False, "log": [], "done": 0, "total": 0, "title": "", "error": ""}

def log(msg):
    state["log"] = (state["log"] + [msg])[-200]
    print(msg, flush=True)

def get(url, session, referer=None):
    h = dict(HEADERS)
    if referer:
        h["Referer"] = referer
    r = session.get(requote_uri(url.split('#')[0]), headers=h, timeout=60)
    r.raise_for_status()
    return r

def chapter_key(url):
    m = re.search(r'chapter-([0-9]+(?:[.\-][0-9]+)?)', url, re.I)
    if not m: return (10**9,)
    parts = re.split(r'[.\-]', m.group(1))
    return tuple(int(p) for p in parts)

def chapter_name(url):
    m = re.search(r'chapter-([0-9]+(?:[.\-][0-9]+)?)', url, re.I)
    if not m: return 'chapter-unknown'
    parts = re.split(r'[.\-]', m.group(1))
    if len(parts) == 2:
        return f"Chapter-{int(parts[0]):03d}.{parts[1]}"
    return f"Chapter-{int(parts[0]):03d}"

def list_chapters(series_url, session):
    html = get(series_url, session).text
    base = re.match(r'https?://[^/]+', series_url).group(0)
    # prefer /comic/ or /manga/ chapter links
    pairs = re.findall(r'<a[^>]+href="((?:https?://[^"]+)?/(?:comic|manga)/[^"]*chapter[^"]*)"[^>]*>(.*?)</a>', html, re.I|re.S)
    if not pairs:
        # fallback: any link containing chapter
        pairs = re.findall(r'<a[^>]+href="((?:https?://[^"]+)?/[^"]*chapter[^"]*)"[^>]*>(.*?)</a>', html, re.I|re.S)
    norm=[]
    for href, text in pairs:
        l = href
        if l.startswith('/'): l = base + l
        l = l.split('#')[0]
        if not l.endswith('/'): l = l + '/'
        label = re.sub(r'<[^>]+>', ' ', text)
        label = re.sub(r'\s+', ' ', label).strip()
        # if URL has no chapter number, derive from anchor text
        if not re.search(r'chapter-([0-9]+(?:[.\-][0-9]+)?)', l, re.I):
            mnum = re.search(r'chapter\s*([0-9]+(?:[.\-][0-9]+)?)', label, re.I)
            if mnum:
                l = l + '#chapter-' + mnum.group(1).replace('.', '-')
        norm.append(l)
    # dedupe by URL path (collapses cross-subdomain duplicates), prefer same host
    by_path={}
    for l in norm:
        path = re.sub(r'^https?://[^/]+', '', l)
        if path not in by_path or (base in l and base not in by_path[path]):
            by_path[path] = l
    out = list(by_path.values())
    out.sort(key=chapter_key)
    m = re.search(r'<h1[^>]*>([^<]+)</h1>', html, re.I)
    title = re.sub(r'\s+', ' ', m.group(1)).strip() if m else urlparse(series_url).path.strip('/').split('/')[-1]
    return title, out

def chapter_images(url, session):
    html = get(url, session).text
    tags = re.findall(r'<img[^>]+>', html, re.I)
    imgs = []
    for tag in tags:
        # prefer lazy-load attributes when src is placeholder
        src = ''
        m = re.search(r"""\bsrc=['"]([^'"]+)['"]""", tag, re.I)
        if m: src = m.group(1).strip()
        for attr in ('data-src', 'data-lazy-src', 'data-original', 'data-url'):
            m2 = re.search(rf"""\b{attr}=['"]([^'"]+)['"]""", tag, re.I)
            if m2 and (not src or src.startswith('data:') or 'placeholder' in src.lower() or '1x1' in src.lower()):
                src = m2.group(1).strip()
                break
        if src: imgs.append(src)
    out = []
    for src in imgs:
        s = src.lower()
        if s.startswith('data:'):
            continue
        if any(x in s for x in ['ko-fi', 'logo', 'icon', 'avatar', 'gravatar', 'cup-border', 'favicon', 'spinner', 'loading']):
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

def download_pdf(url, out_path, session):
    img_urls = chapter_images(url, session)
    if not img_urls:
        raise RuntimeError('no images found')
    writer = PdfWriter(); tmps=[]
    for i, img_url in enumerate(img_urls):
        r = get(img_url, session, referer=url)
        img = Image.open(io.BytesIO(r.content))
        if img.mode != 'RGB': img = img.convert('RGB')
        tmp_page = out_path[:-4] + f'.{i}.tmp.pdf'
        img.save(tmp_page); img.close(); writer.append(tmp_page); tmps.append(tmp_page)
    tmp = out_path[:-4] + '.tmp.pdf'
    writer.write(tmp); writer.close(); os.replace(tmp, out_path)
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

def run_job(series_url):
    state.update({"running": True, "error": "", "done": 0, "total": 0, "log": [], "title": ""})
    try:
        with requests.Session() as s:
            title, chapters = list_chapters(series_url, s)
        state["title"] = title
        state["total"] = len(chapters)
        if not chapters:
            raise RuntimeError('no chapters found (site structure may differ)')
        series_dir = os.path.join(OUT, re.sub(r'[^A-Za-z0-9._-]+', '-', title).strip('-') or 'series')
        os.makedirs(series_dir, exist_ok=True)
        log(f'Found {len(chapters)} chapters: {title}')
        with requests.Session() as s:
            for i, url in enumerate(chapters, 1):
                name = chapter_name(url)
                out_path = os.path.join(series_dir, f"{name}.pdf")
                if os.path.exists(out_path) and os.path.getsize(out_path) > 0:
                    state["done"] = i
                    log(f'[{i}/{len(chapters)}] {name} - exists, skip')
                    continue
                try:
                    n = download_pdf(url, out_path, s)
                    state["done"] = i
                    log(f'[{i}/{len(chapters)}] {name} - {n} pages')
                except Exception as e:
                    state["done"] = i
                    log(f'[{i}/{len(chapters)}] {name} - ERROR: {e}')
                time.sleep(0.3)
        added, book = merge_book(series_dir, chapters, title)
        log(f'Book PDF: {book} ({added} chapters)')
    except Exception as e:
        state["error"] = str(e)
        log(f'ERROR: {e}')
    finally:
        state["running"] = False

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
    ctype = {'html':'text/html; charset=utf-8','css':'text/css; charset=utf-8','js':'application/javascript; charset=utf-8'}.get(name.rsplit('.',1)[-1], 'application/octet-stream')
    return open(path,'rb').read(), ctype

class Handler(BaseHTTPRequestHandler):
    def _send(self, code, body, ctype='application/json'):
        b = body if isinstance(body, (bytes, bytearray)) else body.encode()
        self.send_response(code)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def do_GET(self):
        p = urlparse(self.path)
        if p.path == '/':
            p = type('x', (), {'path':'/index.html'})()
        if p.path in ('/index.html','/style.css','/app.js'):
            f = static_file(p.path.lstrip('/'))
            if f:
                body, ctype = f
                return self._send(200, body, ctype)
            return self._send(404, 'not found', 'text/plain')
        if p.path == '/api/status':
            return self._send(200, json.dumps(state))
        if p.path == '/api/pdfs':
            return self._send(200, json.dumps(list_pdfs()))
        if p.path.startswith('/pdfs/'):
            rel = p.path[len('/pdfs/'):]
            # prevent traversal
            full = os.path.normpath(os.path.join(OUT, rel))
            if not full.startswith(os.path.normpath(OUT) + os.sep) or not os.path.isfile(full):
                return self._send(404, 'not found', 'text/plain')
            data = open(full, 'rb').read()
            return self._send(200, data, 'application/pdf')
        return self._send(404, 'not found', 'text/plain')

    def do_POST(self):
        p = urlparse(self.path)
        if p.path == '/api/start':
            n = int(self.headers.get('Content-Length', 0))
            body = json.loads(self.rfile.read(n) or b'{}')
            url = (body.get('url') or '').strip()
            if not url.startswith('http'):
                return self._send(400, json.dumps({'error':'invalid url'}))
            if state["running"]:
                return self._send(409, json.dumps({'error':'already running'}))
            t = threading.Thread(target=run_job, args=(url,), daemon=True)
            t.start()
            return self._send(200, json.dumps({'ok': True}))
        return self._send(404, 'not found', 'text/plain')

    def log_message(self, fmt, *args):
        pass # keep console clean

if __name__ == '__main__':
    os.makedirs(OUT, exist_ok=True)
    port = int(os.environ.get('PORT', '8787'))
    server = ThreadingHTTPServer(('127.0.0.1', port), Handler)
    print(f'Manga downloader running at http://127.0.0.1:{port}')
    print(f'PDFs saved to: {OUT}')
    server.serve_forever()
