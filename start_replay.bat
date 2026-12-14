@echo off
REM Backrider: local bar-replay backtester at http://127.0.0.1:8090 (separate from the bot and its dashboard)
cd /d "%~dp0"
start "" http://127.0.0.1:8090
.venv\Scripts\python.exe run_replay.py
pause
