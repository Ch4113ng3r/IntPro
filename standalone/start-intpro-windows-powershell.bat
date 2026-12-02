@echo off
rem Alternative launcher that uses PowerShell instead of plain batch. Runs it for this run only.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-intpro-windows.ps1" %*
