@echo off
setlocal
title Slopgap Visual Setup Wizard

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo ==============================================================
  echo   Node.js 18+ is required to open the Slopgap Setup Wizard.
  echo   Install it free from: https://nodejs.org
  echo   Then double-click SLOPGAP_WIN_SETUP.cmd again.
  echo ==============================================================
  echo.
  pause
  exit /b 1
)

echo.
echo Starting Slopgap Setup Wizard (local loopback only on 127.0.0.1)...
echo Keep this window open while using the wizard, or close it when done.
echo.
node "%~dp0slopgap\setup_wizard.mjs" %*
set "EXIT_CODE=%ERRORLEVEL%"
if not "%EXIT_CODE%"=="0" (
  echo.
  echo Wizard exited with error code %EXIT_CODE%.
  pause
)
exit /b %EXIT_CODE%
