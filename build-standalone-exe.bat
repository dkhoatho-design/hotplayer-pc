@echo off
title AURELIA - Build Standalone Portable EXE (PyInstaller)
cd /d "%~dp0"

set "PY=%LOCALAPPDATA%\Python\bin\python.exe"
if not exist "%PY%" set "PY=python"

echo ============================================================
echo   AURELIA Standalone EXE Builder (chay khong can Python)
echo ============================================================
echo.
echo [1/2] Cai dat PyInstaller (neu chua co)...
"%PY%" -m pip install --upgrade pyinstaller
if errorlevel 1 (
    echo Khong the cai PyInstaller. Hay kiem tra ket noi mang.
    pause
    exit /b 1
)

echo.
echo [2/2] Dang dong goi dist\AURELIA-Portable.exe...
"%PY%" -m PyInstaller --noconfirm --onefile --windowed ^
    --name "AURELIA-Portable" ^
    --icon "assets\aurelia.ico" ^
    --add-data "web;web" ^
    --add-data "backend;backend" ^
    aurelia.py

echo.
if exist "dist\AURELIA-Portable.exe" (
    echo Hoan tat! File EXE doc lap nam tai: %~dp0dist\AURELIA-Portable.exe
) else (
    echo Dong goi khong thanh cong.
)
pause
