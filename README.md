<div align="center">

# MANGA2PDF

**A colorful comic-themed localhost web app to browse 1,500+ manga, manhwa, manhua, webtoon & comic titles, stream chapters live with animated page swipe, or download clean per-chapter PDFs.**

<img src="docs/badges/python.svg" alt="Python 3.9+" height="28"> <img src="docs/badges/catalog.svg" alt="Catalog 1,546 Titles" height="28"> <img src="docs/badges/platforms.svg" alt="Windows, Linux & Termux" height="28"> <img src="docs/badges/reader.svg" alt="Localhost 127.0.0.1:8787" height="28">

<br><br>

<img src="docs/screenshots/home.png" alt="MANGA2PDF Home Screen" width="880">

</div>

> **Responsible use:** This project is for personal/educational use only. Do not use it to infringe copyright, bypass paywalls, or redistribute downloaded content. Only download content you have the right to access, and follow the source website's terms and applicable laws.

---

## Preview

<table>
  <tr>
    <td width="50%" align="center">
      <b>Browse 1,546 Titles</b><br>
      <sub>Filter by Source, Type (Manga / Manhwa / Manhua / Webtoon / Comic), Genre, Sort &amp; A–Z</sub><br><br>
      <img src="docs/screenshots/browse.png" alt="Browse Catalog">
    </td>
    <td width="50%" align="center">
      <b>Series Preview &amp; Chapter Picker</b><br>
      <sub>Netflix-style poster hero, synopsis, Wishlist/Completed pills &amp; paged chapters</sub><br><br>
      <img src="docs/screenshots/preview.png" alt="Series Preview">
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <b>Library, Wishlist &amp; JSON Backup</b><br>
      <sub>Track Wishlist, Viewed, Half-Read &amp; Completed series + cross-device JSON export/import</sub><br><br>
      <img src="docs/screenshots/library.png" alt="Library Tab">
    </td>
    <td width="50%" align="center">
      <b>Offline Series &amp; Chapter Manager</b><br>
      <sub>Downloaded count out of total chapters, View Title shortcut &amp; per-chapter progress</sub><br><br>
      <img src="docs/screenshots/series-modal.png" alt="Downloaded Series Modal">
    </td>
  </tr>
</table>

---

## Features

### Discovery & Browsing
- **1,546 curated titles** across **12 Top Picks shelves** in [`catalog.json`](catalog.json), with instant live search on Home.
- **Browse Catalog tab**: Filter by **Manga / Manhwa / Manhua / Webtoon / Comic**, **Genre** pills, **Source**, **A–Z** letter bar, and sort by **Trending**, **Latest**, **A–Z**, or **Z–A**.
- **Paste any compatible URL** directly into **Mission Brief** to inspect chapters on demand.

### Stream Live or Download PDFs
- **📖 READ MANGA (Live Stream)**: Buffer and read chapter pages on the fly inside the vertical comic reader without saving PDFs to disk.
- **⬇ START DOWNLOAD**: Save one clean PDF per chapter (`Chapter-001.pdf`, `Chapter-002.pdf`, ...) with optional merged book PDF.
- **Smart Chapter Picker**: Select **All / None / Invert**, filter by text or ranges (`1-20`), paginate cleanly in sets of 50, choose page sub-ranges (`From`–`To`), and pick **Original**, **Balanced**, or **Compact** compression presets.
- **Resumable downloads & live controls**: Already-downloaded chapters are skipped automatically; watch real-time page progress, battle log, and cancel safely with **Stop**.

### Library, Wishlist & Portable Backup
- **★ Wishlist**: Tag any series with **`☆ WISHLIST`** in Series Preview and organize saved picks in a dedicated **Library → Wishlist** shelf.
- **Viewed, Half-Read & Completed**: Automatically logs opened titles, exact reading percentages, and marks series **`✓ COMPLETED`** when you finish the last chapter (or toggle **`✓ MARK COMPLETED`** manually).
- **📖 SWIPE / 📜 SCROLL Reader Modes**: Switch between vertical webtoon scrolling (`📜 SCROLL`) and an animated 3D-feel comic page-flip/swipe viewer (`📖 SWIPE`) with touch/mouse drag, edge tap zones, and arrow-key navigation — works for both live streams and offline PDFs.
- **Offline Reader**: Powered by bundled **PDF.js 3.11.174** (`vendor/pdfjs/`) with vertical scroll, lazy canvas rendering, zoom (`+`/`-`), chapter navigation (`[`/`]` or `←`/`→`), and `Esc` to close.
- **⬇ SAVE JSON / ⬆ LOAD JSON**: Export your **Wishlist**, **Viewed/Completed** list, and chapter progress into a portable `.json` file and merge it onto another device or browser.

---

## Quick Start

### Requirements
- **Python 3.9+**
- Packages listed in [`requirements.txt`](requirements.txt): `requests`, `Pillow`, `pypdf`

Install dependencies:

```bash
pip install -r requirements.txt
```

### Run Locally

**Linux / Termux:**
```bash
python3 manga_webapp.py
# or
./run_manga_webapp.sh
```

**Windows:**
Double-click `run_manga_webapp.bat`, or run:
```bat
python manga_webapp.py
```

Then open **`http://127.0.0.1:8787`** in your browser.

---

## How It Works

1. Pick any title from **Home** or **Browse**, or paste a series URL and click **Load Series**.
2. In **Series Preview**, read the synopsis, toggle **`☆ WISHLIST`** or **`✓ MARK COMPLETED`**, and pick chapters (`1-20`, All/None/Invert, Pick Shown).
3. Click **`📖 READ MANGA`** to stream chapters immediately, or **`⬇ START DOWNLOAD`** to build offline PDFs in `./manga_downloads/<series-name>/`.
4. Open the **Library** tab to manage your **Wishlist**, **Viewed / Half-Read / Completed**, and **Downloaded** series, or export/import a `.json` backup.
5. In the reader: `←` / `→` switches chapters, `+` / `-` zooms, and `Esc` exits.

Output structure (default):

```text
./manga_downloads/<series-name>/
├── _cover.jpg
├── _meta.json
├── Chapter-001.pdf
├── Chapter-002.pdf
└── ...
```

---

## Project Files

| File / Folder | Purpose |
|---|---|
| `manga_webapp.py` | Local HTTP server, scrapers, cover proxy, streaming & PDF builder API |
| `catalog.json` | Curated catalog (12 shelves, 1,546 unique series with genres & metadata) |
| `index.html` | App layout, Home / Browse / Library tabs, Series Preview & Reader modals |
| `style.css` | Comic-themed responsive desktop & mobile styles |
| `app.js` | Catalog search/filtering, chapter pagination, Library, Wishlist, JSON backup & Reader |
| `vendor/pdfjs/` | Bundled PDF.js 3.11.174 (`Apache-2.0`) for offline PDF rendering |
| `docs/screenshots/` | Showcase screenshots displayed in this README |
| `run_manga_webapp.sh` / `.bat` | Convenience launchers for Linux/Termux and Windows |

---

## Compatibility

The scraper detects site layouts automatically across MangaDex's public API and static HTML/JSON-embedded series pages, resolving cover art, descriptions, chapter lists, and page images.

### Tested compatible sources

| Source | Type | Example URL | Notes |
|---|---|---|---|
| **Webtoons** | Comic / Webtoon | `https://www.webtoons.com/` | Originals & Canvas episode API + `#_imageList` panels |
| **MangaPill** | Manga | `https://mangapill.com/` | Fast static chapter & CDN extraction |
| **MangaDex** | Manga / Manhwa / Manhua | `https://mangadex.org/` | Public API chapter & cover resolution |
| **Vortex Scans** | Manhwa | `https://vortexscans.org/` | Chapter discovery & PDF/streaming (`vortexcomics.org` mirror) |
| **Hive Toons** | Manhwa | `https://hivetoons.org/` | Also aliased at `hivetoon.com` / `void-scans.com` |
| **Demonic Scans** | Manhwa | `https://demonicscans.org/` | Direct chapter & image extraction |
| **MangaRead / Manhwaz** | Manhwa | `https://www.mangaread.org/` | Shared catalog layout (`manhwaz.com` mirror) |
| **ManhuaPlus** | Manhua | `https://manhuaplus.com/` | Long-running manhua chapters |
| **Toonily** | Manhwa | `https://toonily.com/` | Confirmed series discovery & PDF generation |
| **WeebCentral** | Manga / Manhwa | `https://weebcentral.com/` | Chapter list & image extraction |
| **Standalone Series Mirrors** | Manga / Manhwa | `readonepiece.com`, `ww7.readopm.com`, `berserk-manga.com`, `solo-leveling-manhwa.com`, `greatest-estate-developer.online` | Single-series static sites |

Other sites with standard `<a>` chapter links or embedded chapter slugs may also work; JavaScript/AJAX-only sites, login gates, paywalls, and anti-bot challenges are not supported.

---

## Notes & Limits

- One download job runs at a time (live streaming reads work independently).
- Existing chapter PDFs on disk are skipped during re-downloads; delete a chapter in Library to rebuild it with a different page range or compression preset.
- Wishlist, reading history, and per-chapter progress are stored in browser `localStorage` — use **`⬇ SAVE JSON`** regularly if you want a cross-device backup.
- After updating backend files (`manga_webapp.py`), restart the server and refresh the browser tab.

## Disclaimer

This repository does not host manga, manhwa, or manhua content — it only provides local tool source code and links discovered by users or public catalog metadata. Users are solely responsible for how they use it.

For recommendations or bug reports, please open an issue.
