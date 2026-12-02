@echo off
setlocal EnableExtensions
rem IntPro standalone launcher for Windows. Plain batch: no PowerShell, no admin rights, no proxy settings.
rem Usage: start-intpro-windows.bat [chrome or edge]   (default: Chrome if installed, otherwise Edge)
rem Starts the installed browser with its own IntPro profile and a debugging port bound to 127.0.0.1 only.

set "WANT=%~1"
if "%WANT%"=="" set "WANT=auto"
set "EXE="
set "BNAME="
if /i not "%WANT%"=="edge" call :find chrome "%ProgramFiles%\Google\Chrome\Application\chrome.exe" "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe" "%LocalAppData%\Google\Chrome\Application\chrome.exe"
if not defined EXE if /i not "%WANT%"=="chrome" call :find edge "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe" "%LocalAppData%\Microsoft\Edge\Application\msedge.exe"
if not defined EXE goto nobrowser

set "PROFILE_DIR=%LocalAppData%\IntPro\%BNAME%-profile"
if not exist "%PROFILE_DIR%" mkdir "%PROFILE_DIR%"
set "PORTFILE=%PROFILE_DIR%\DevToolsActivePort"

rem Reuse an IntPro browser that is still running with its debugging port open (checks 127.0.0.1 only).
set "PORT="
set "WSPATH="
if exist "%PORTFILE%" for /f "usebackq delims=" %%L in ("%PORTFILE%") do call :readline "%%L"
if not defined WSPATH goto fresh
netstat -an -p tcp | findstr /c:"127.0.0.1:%PORT% " >nul
if errorlevel 1 goto fresh
echo IntPro browser is already running; opening the IntPro page in it.
goto ready

:fresh
if exist "%PORTFILE%" del /f /q "%PORTFILE%" 2>nul
if exist "%PORTFILE%" goto alreadyopen

rem Port 0 = the browser picks a free port, bound to 127.0.0.1 only. remote-allow-origins=null admits only
rem local file pages, which also need the secret per-launch browser id written to DevToolsActivePort.
start "" "%EXE%" --user-data-dir="%PROFILE_DIR%" --remote-debugging-port=0 --remote-allow-origins=null --no-first-run --no-default-browser-check about:blank

set /a TRIES=0
:wait
rem ping is used as a one-second sleep because it works everywhere, including without a console
ping -n 2 127.0.0.1 >nul
set /a TRIES+=1
set "PORT="
set "WSPATH="
if exist "%PORTFILE%" for /f "usebackq delims=" %%L in ("%PORTFILE%") do call :readline "%%L"
if defined WSPATH goto ready
if %TRIES% geq 20 goto noport
goto wait

:ready
set "PAGE=%~dp0IntPro.html"
set "PAGE=%PAGE:\=/%"
start "" "%EXE%" --user-data-dir="%PROFILE_DIR%" --new-window "file:///%PAGE%#ws=ws://127.0.0.1:%PORT%%WSPATH%"
echo IntPro started in %BNAME%. Browse in that window and use the IntPro tab to inspect traffic.
echo You can close this window.
ping -n 4 127.0.0.1 >nul
exit /b 0

:readline
if not defined PORT (set "PORT=%~1") else if not defined WSPATH set "WSPATH=%~1"
exit /b 0

:find
set "CAND_NAME=%~1"
:findnext
shift
if "%~1"=="" exit /b 0
if not exist "%~1" goto findnext
set "EXE=%~1"
set "BNAME=%CAND_NAME%"
exit /b 0

:nobrowser
echo Neither Google Chrome nor Microsoft Edge was found in the usual install folders.
pause
exit /b 1

:alreadyopen
echo An IntPro browser window seems to be open already. Close it and run this again.
pause
exit /b 1

:noport
echo The browser did not open its debugging port.
echo Close every IntPro browser window, or end it in Task Manager, and try again. If it still fails, your organisation
echo probably blocks remote debugging by policy, and standalone mode cannot work on this machine.
pause
exit /b 1
