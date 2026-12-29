@echo off
setlocal
title OpenCode setup - uninstall
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0uninstall.ps1" %*
set RESULT=%ERRORLEVEL%
set "SKIP_PAUSE="
if "%ZENITH_NON_INTERACTIVE%"=="1" set "SKIP_PAUSE=1"
if "%ZENITH_YES%"=="1" set "SKIP_PAUSE=1"
for %%A in (%*) do (
    if /i "%%~A"=="-y" set "SKIP_PAUSE=1"
    if /i "%%~A"=="/y" set "SKIP_PAUSE=1"
    if /i "%%~A"=="--yes" set "SKIP_PAUSE=1"
    if /i "%%~A"=="-yes" set "SKIP_PAUSE=1"
)
if not defined SKIP_PAUSE pause
exit /b %RESULT%
