@echo off
setlocal
chcp 65001 >nul
title TETRIS

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo Node.js 18+ is required to run this game.
  echo Install it from https://nodejs.org/ and run Tetris.bat again.
  echo.
  pause
  exit /b 1
)

node -e "process.exit(parseInt(process.versions.node, 10) < 18 ? 1 : 0)" >nul 2>nul
if errorlevel 1 (
  echo.
  echo Node.js 18+ is required. Installed version is too old.
  echo Download a fresh version from https://nodejs.org/
  echo.
  pause
  exit /b 1
)

rem Work from the folder that contains this launcher.
cd /d "%~dp0"

rem Build the small helpers (audio mixer + arrow key release tracker) if they are missing.
if not exist "bin\AudioHost.exe" call "scripts\build-audio.cmd" >nul 2>nul
if not exist "bin\KeyHost.exe" call "scripts\build-audio.cmd" >nul 2>nul
if not exist "bin\AudioHost.exe" (
  echo [!] AudioHost.exe was not built. The game will start without sound.
)
if not exist "bin\KeyHost.exe" (
  echo [!] KeyHost.exe was not built. Arrow auto-repeat delay settings will use system key repeat.
)

rem Regenerate sound assets if they are missing.
if not exist "assets\audio\music_game.wav" node "tools\generate-audio.js" >nul 2>nul

node "src\main.js"
set "EXITCODE=%ERRORLEVEL%"

if not "%EXITCODE%"=="0" (
  echo.
  echo The game exited with code %EXITCODE%.
  pause
)

endlocal & exit /b %EXITCODE%
