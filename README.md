# Manga2PDF

A small local web app that downloads manga/manhwa chapters from a series URL and saves them as PDFs (one PDF per chapter + an optional merged book PDF).

> **Responsible use:** This project is for personal/educational use only. Do not use it to infringe copyright, bypass paywalls, or redistribute downloaded content. Only download content you have the right to access, and follow the source website's terms and applicable laws.

## Features

- Simple localhost web UI (HTML/CSS/JS)
- Paste a series URL and start download
- Live status, progress bar, and log
- Saves one PDF per chapter
- Creates a merged book PDF after download
- Lists downloaded PDFs in the UI
- Resumable: skips chapters already downloaded
- Linux/Termux launcher (`.sh`) and Windows launcher (`.bat`)

## Project files

- `manga_webapp.py` — local server + download/PDF API
- `index.html` — UI markup
- `style.css` — UI styles
- `app.js` — UI logic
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
2. Paste a manga series URL.
3. Click **Download**.
4. The app finds chapter links, downloads chapter images, and converts them into PDFs.
5. Downloaded files appear in the **Downloaded PDFs** list.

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

A merged book PDF is also created in the same folder.

## Compatibility

The scraper currently looks for chapter links containing `chapter-` (prefering `/comic/` or `/manga/` URLs) and extracts chapter images from `<img src="...">` tags.

### Tested compatible sites (chapter discovery + image extraction)

| Title | Type | URL | Status |
|---|---|---|---|
| The Greatest Estate Developer | Manhwa | https://greatest-estate-developer.online/ | Confirmed (full download tested) |
| Solo Leveling | Manhwa | https://solo-leveling-manhwa.com/ | Compatible (discovery/images tested) |
| Berserk | Manga | https://berserk-manga.com/ | Compatible (discovery/images tested) |
| Demon Slayer | Manga | https://demonslayermanga.com/ | Compatible (discovery/images tested) |
| One-Punch Man | Manga | https://ww7.readopm.com/ | Compatible (discovery/images tested) |
| One Piece | Manga | https://ww13.readonepiece.com/ | Compatible (image/PDF tested; homepage lists recent chapters) |

Other sites may work if they use a similar structure. If a site uses a different layout, JavaScript rendering, or anti-bot protection, the scraper selectors may need adjustment.

## Notes / limits

- One download job at a time
- No login/CAPTCHA/JavaScript-rendered site support
- Site HTML changes can break scraping
- Large series can take time and disk space

## Disclaimer

This repository does not host manga/manhwa content. It only provides source code. Users are responsible for how they use it.
