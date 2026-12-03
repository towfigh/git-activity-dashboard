@echo off
cd /d "%~dp0"
where node >nul 2>&1
if errorlevel 1 (
    echo Install Node.js 18 or later to run Git Activity.
    pause
    exit /b 1
)
where git >nul 2>&1
if errorlevel 1 (
    echo Install Git for Windows and make sure git is on PATH.
    pause
    exit /b 1
)
node "%~dp0server.mjs" --open --on-busy=ask
if errorlevel 1 pause
