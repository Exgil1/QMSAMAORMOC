@echo off
REM QMS Application Launcher
REM This script runs the built QMS Application

cd /d "%~dp0"
if exist "dist\win-unpacked\QMS Application.exe" (
    echo Starting QMS Application...
    "dist\win-unpacked\QMS Application.exe"
) else (
    echo Error: Application executable not found!
    echo Please run: npm run build:win
    pause
)
