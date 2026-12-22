@echo off
title AURELIA - Cai dat FFmpeg & mpv (DSD / MKV / WASAPI Exclusive)
echo ============================================================
echo   AURELIA Hi-Fi Engine Installer (FFmpeg + mpv)
echo ============================================================
echo.
echo [1/2] Dang cai dat FFmpeg (giai ma DSD DSF/DFF, APE, WMA, MKV, AVI)...
winget install --id Gyan.FFmpeg -e --source winget --accept-source-agreements --accept-package-agreements
echo.
echo [2/2] Dang cai dat MPV chinh chu GitHub (WASAPI Exclusive / Bit-Perfect DAC)...
winget install --id mpv-player.mpv-CI.MSVC -e --source winget --accept-source-agreements --accept-package-agreements
if errorlevel 1 (
    echo Thu cai ban du phong shinchiro.mpv...
    winget install --id shinchiro.mpv -e --source winget --accept-source-agreements --accept-package-agreements
)
echo.
echo Hoan tat! Hay khoi dong lai AURELIA de kich hoat bo giai ma Hi-Fi.
pause
