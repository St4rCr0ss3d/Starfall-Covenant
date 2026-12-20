@echo off
title STARFALL COVENANT
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   Node.js is not installed. Get it from https://nodejs.org  ^(LTS^)
  echo   Then double-click this file again.
  echo.
  pause
  exit /b 1
)
start "" http://localhost:3000
node server\index.js
pause
