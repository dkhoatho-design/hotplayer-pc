@echo off
title AURELIA - Build 2 file EXE cung thu muc dist\
cd /d "%~dp0"

set "PY=%LOCALAPPDATA%\Python\bin\python.exe"
if not exist "%PY%" set "PY=python"
set "CSC=C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"

if not exist "dist" mkdir "dist"

echo ==================================================================
echo   AURELIA Dual-EXE Builder (xuat cung thu muc dist\)
echo ==================================================================
echo.

echo [1/4] Tao icon Hi-Fi (assets\aurelia.ico)...
"%PY%" launcher\make_icon.py
if errorlevel 1 exit /b 1

echo.
echo [2/4] Bien dich dist\AURELIA.exe (Native GUI Launcher + System Tray)...
taskkill /F /IM AURELIA.exe >nul 2>&1
"%CSC%" /nologo /target:winexe /optimize+ /win32icon:"assets\aurelia.ico" ^
    /r:System.Windows.Forms.dll /r:System.Drawing.dll ^
    /out:"dist\AURELIA.exe" "launcher\AureliaLauncher.cs"
if errorlevel 1 (
    echo Loi bien dich dist\AURELIA.exe!
    pause
    exit /b 1
)

echo.
echo [3/4] Kiem tra PyInstaller cho ban Standalone...
"%PY%" -m PyInstaller --version >nul 2>&1
if errorlevel 1 (
    echo Dang cai dat PyInstaller...
    "%PY%" -m pip install --upgrade pyinstaller
    if errorlevel 1 (
        echo Khong the cai PyInstaller. Hay kiem tra ket noi mang.
        pause
        exit /b 1
    )
)

echo.
echo [4/4] Dong goi dist\AURELIA-Standalone.exe (doc lap 1 file + System Tray)...
"%PY%" -m PyInstaller --noconfirm --onefile --windowed ^
    --name "AURELIA-Standalone" ^
    --icon "assets\aurelia.ico" ^
    --add-data "web;web" ^
    --add-data "backend;backend" ^
    --add-data "assets;assets" ^
    aurelia.py
if errorlevel 1 (
    echo Loi dong goi dist\AURELIA-Standalone.exe!
    pause
    exit /b 1
)

echo.
echo ==================================================================
echo   HOAN TAT! Ca 2 file EXE nam cung thu muc dist\:
echo   1. %~dp0dist\AURELIA.exe             (Ban gon nhe + System Tray)
echo   2. %~dp0dist\AURELIA-Standalone.exe  (Ban doc lap 1 file)
echo ==================================================================
pause
