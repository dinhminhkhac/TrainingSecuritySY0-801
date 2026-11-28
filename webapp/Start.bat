@echo off
chcp 65001 >nul
title Security+ Study Hub
cd /d "%~dp0"
where python >nul 2>nul
if errorlevel 1 (
  echo [LOI] Khong tim thay Python. Hay cai Python 3 tu python.org roi thu lai.
  pause
  exit /b 1
)
python -I server.py
if errorlevel 1 pause
