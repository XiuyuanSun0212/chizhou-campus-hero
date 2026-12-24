@echo off
chcp 65001 >nul
title Chizhou Campus - local server (keep this window open)
cd /d "%~dp0"
set PORT=8765
echo Starting local server at http://127.0.0.1:%PORT%/
echo Keep this window open while touring. Close it to stop the server.
start "" "http://127.0.0.1:%PORT%/index.html"
where python >nul 2>nul
if %errorlevel%==0 (
  python -m http.server %PORT% --bind 127.0.0.1
) else if exist "E:\AI\ComfyUI\venv\Scripts\python.exe" (
  "E:\AI\ComfyUI\venv\Scripts\python.exe" -m http.server %PORT% --bind 127.0.0.1
) else (
  py -m http.server %PORT% --bind 127.0.0.1
)
pause
