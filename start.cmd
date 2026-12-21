@echo off
chcp 65001 >nul
title Coplay OG
cd /d "%~dp0"
if not exist "local\state" mkdir "local\state"
echo Coplay OG is starting. Keep this window open while playing.
echo PC window: http://127.0.0.1:8768/
node local\app.mjs >> "local\state\app.log" 2>&1
