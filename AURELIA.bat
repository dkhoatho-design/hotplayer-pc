@echo off
title AURELIA - Hi-Fi Music & Media Center
cd /d "%~dp0"

set "PY=%LOCALAPPDATA%\Python\bin\python.exe"
if not exist "%PY%" set "PY=python"

echo Starting AURELIA Hi-Fi Music & Media Center...
"%PY%" "%~dp0aurelia.py" %*
if errorlevel 1 (
    echo.
    echo Khong the khoi chay AURELIA. Hay kiem tra Python 3 da duoc cai dat.
    pause
)
