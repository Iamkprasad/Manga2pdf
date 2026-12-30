@echo off
setlocal
cd /d "%~dp0"
set PORT=8787
set EXTRA_ARGS=
if /i "%~1"=="--lan" set EXTRA_ARGS=--lan

where python >nul 2>nul
if errorlevel 1 (
  where py >nul 2>nul
  if errorlevel 1 (
    echo [ERROR] Python 3 is not installed. Please install Python 3.9+ from https://python.org
    pause
    exit /b 1
  )
  set PY=py -3
) else (
  set PY=python
)

if not exist ".venv\Scripts\python.exe" (
  echo [Manga2PDF] First run: setting up virtual environment...
  %PY% -m venv .venv
)
set VPY=.venv\Scripts\python.exe
if not exist "%VPY%" set VPY=%PY%

"%VPY%" -c "import requests, PIL, pypdf" >nul 2>nul
if errorlevel 1 (
  echo [Manga2PDF] Installing required packages...
  "%VPY%" -m pip install --disable-pip-version-check -r requirements.txt
)

echo [Manga2PDF] Starting server on http://127.0.0.1:%PORT% %EXTRA_ARGS%
start "" /b powershell -NoProfile -Command "for($i=0;$i -lt 30;$i++){try{$t=New-Object Net.Sockets.TcpClient('127.0.0.1',%PORT%);$t.Close();Start-Process 'http://127.0.0.1:%PORT%';break}catch{Start-Sleep -Milliseconds 300}}"
"%VPY%" manga_webapp.py %EXTRA_ARGS%
pause
