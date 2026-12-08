@echo off
cd /d "%~dp0"
set PORT=8787
start "" http://127.0.0.1:%PORT%
python manga_webapp.py
if errorlevel 1 py manga_webapp.py
pause
