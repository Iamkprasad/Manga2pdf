# Manga2PDF

A small local web app that downloads manga/manhwa chapters from a series URL and saves them as PDFs (one PDF per chapter + an optional merged book PDF).

> **Responsible use:** This project is for personal/educational use only. Do not use it to infringe copyright, bypass paywalls, or redistribute downloaded content. Only download content you have the right to access, and follow the source website's terms and applicable laws.

## Features

- Colorful manga/comic-themed localhost web UI (HTML/CSS/JS)
- Paste a series URL, preview the cover and chapter list before downloading
- Pick chapters (all/none/invert, text filter, ranges like `1-20`, "pick shown")
- Per-chapter page range (From/To) and PDF size presets (Original, Balanced, Compact)
- One PDF per chapter by default; merged book PDF is opt-in
- Stop button, live status, progress bar, page progress, and log
- **Library** of downloaded series with numbered cards, covers, sizes, and read progress
- Click a series to see its downloaded chapters, then open one in the built-in **manga reader**
- Reader: vertical scroll, lazy page rendering, fit-width/zoom, page counter, progress bar, next/previous chapter, and keyboard shortcuts
- Per-chapter reading progress and read/unread badges stored in the browser (`localStorage`)
- Delete individual chapters or whole series from the library
- Resumable downloads: skips chapters already downloaded
- Linux/Termux launcher (`.sh`) and Windows launcher (`.bat`)

## Project files

- `manga_webapp.py` — local server + download/PDF API
- `index.html` — UI markup
- `style.css` — UI styles
- `app.js` — UI logic + library + manga reader
- `vendor/pdfjs/` — bundled PDF.js 3.11.174 (Apache-2.0) for offline reading
- `run_manga_webapp.sh` — Linux/Termux launcher
- `run_manga_webapp.bat` — Windows launcher
- `requirements.txt` — Python dependencies

## Requirements

- Python 3.9+
- Python packages: `requests`, `Pillow`, `pypdf`

Install dependencies:

```bash
pip install -r requirements.txt
```

## Run

### Linux / Termux

```bash
python3 manga_webapp.py
```

Or:

```bash
./run_manga_webapp.sh
```

### Windows

Double-click `run_manga_webapp.bat`, or run:

```bat
python manga_webapp.py
```

Then open:

```text
http://127.0.0.1:8787
```

## How it works

1. Open the web app in your browser.
2. Paste a series URL and click **Load Series** (or click a Quick Start card).
3. Preview the poster/title, pick chapters, optionally set a page range and PDF size. Leave "Also build merged book PDF" unchecked to keep disk usage low.
4. Click **Start Download**; use **Stop** to cancel after the current page.
5. Downloaded series appear in the **Library**. Click a series card to choose a chapter, or hit **Continue** to resume.
6. The reader scrolls continuously, saves your place per chapter, and marks a chapter read near the end. Use `←`/`→` for previous/next chapter, `+`/`-` to zoom, and `Esc` to exit.

Output folder (default):

```text
./manga_downloads/<series-name>/
```

Each chapter is saved as:

```text
Chapter-001.pdf
Chapter-002.pdf
...
```

A merged book PDF is only created if **Also build merged book PDF** is checked.

## Compatibility

The scraper looks for chapter links in `<a>` tags and in embedded page data (`slug:"chapter-..."`), prefers links under the series URL path when a page also lists other series, and extracts chapter images from reader-marked `<img>` tags (or lazy-load attributes when `src` is a placeholder).

### Tested compatible sites (chapter discovery + image extraction)

| Title | Type | URL | Status |
|---|---|---|---|
| The Greatest Estate Developer | Manhwa | https://greatest-estate-developer.online/ | Confirmed (full download tested) |
| Solo Leveling | Manhwa | https://solo-leveling-manhwa.com/ | Compatible (discovery/images tested) |
| Berserk | Manga | https://berserk-manga.com/ | Compatible (discovery/images tested) |
| Demon Slayer | Manga | https://demonslayermanga.com/ | Compatible (discovery/images tested) |
| One-Punch Man | Manga | https://ww7.readopm.com/ | Compatible (discovery/images tested) |
| One Piece | Manga | https://ww13.readonepiece.com/manga/one-piece/ | Compatible (series page tested; 1200+ chapters discovered, image/PDF tested) |
| Absolute Regression | Manhwa | https://vortexscans.org/series/absolute-regression | Confirmed (127 chapters discovered, PDF tested; mirror: `vortexcomics.org`; note: `vortexscan.org` is a parked domain) |
| Red Shirt | Manhwa | https://hivetoons.org/series/red-shirt | Compatible (78 chapters discovered, image list verified; image CDN was very slow during testing, full PDF timed out; mirrors: `hivetoon.com`, `void-scans.com`) |
| Arcane Sniper | Manhwa | https://toonily.com/serie/arcane-sniper-05eaf495/ | Confirmed (186 chapters discovered, PDF tested) |
| Absolute Regression | Manhwa | https://demonicscans.org/manga/Absolute-Regression | Confirmed (132+ chapters discovered, PDF tested) |
| Apotheosis | Manhua | https://manhuaplus.com/manga/apotheosis/ | Confirmed (chapter discovery + PDF tested; site lists chapters 500–1301) |
| The Senior Disciple | Manhwa | https://www.mangaread.org/manga/the-senior-disciple/ | Confirmed (49 chapters discovered, PDF tested) |
| The Senior Disciple | Manhwa | https://manhwaz.com/manga/the-senior-disciple/ | Compatible (same layout/catalog as `mangaread.org`; discovery/images tested) |
| MangaPill (various manga) | Manga | https://mangapill.com/ | Compatible (chapter links + CDN images in static HTML; tested with Berserk/OPM/Kagurabachi) |

Other sites may work if they use a similar structure. If a site uses a different layout, JavaScript rendering, or anti-bot protection, the scraper selectors may need adjustment. Some sites (e.g. manhwatop.com) load their chapter list via JavaScript/AJAX and are not supported by this static scraper.

### Mirrors / backup domains

Some of these sites rotate domains. Verified redirects / aliases:

- `vortexcomics.org` → `vortexscans.org`
- `hivetoon.com` and `void-scans.com` → `hivetoons.org`
- `manhwaz.com` mirrors the same catalog as `mangaread.org`

## Notes / limits

- One download job at a time
- No login/CAPTCHA/paywall/JavaScript-rendered site support
- Existing chapter PDFs are skipped, even if a different page range or size preset is chosen (delete the old PDF first to rebuild it)
- Site HTML changes can break scraping
- Large series can take time and disk space; Balanced/Compact presets reduce PDF size
- After updating the app code, **restart the server** (Ctrl+C, then run it again) and refresh the browser so new backend routes like `/api/library` load
- Reading progress is stored in the browser's `localStorage` (clearing browser data resets it)
- Merged book PDFs stay on disk but are hidden from the chapter list
- Covers are saved when a download starts; old downloads without a saved cover use generated initial posters

## Disclaimer

This repository does not host manga/manhwa content. It only provides source code. Users are responsible for how they use it.

Any recommendation and updation open a issue
