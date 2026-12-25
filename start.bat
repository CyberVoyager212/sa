@echo off
cd /d "C:\Users\musta\Downloads\discord\hang"

echo ===================================================
echo    Discord Multi-Bot - Background Launcher
echo ===================================================
echo.

:: Install node_modules if missing
if not exist "node_modules" (
    echo [INFO] node_modules not found. Installing dependencies...
    npm install discord.js @discordjs/voice
    echo.
)

:: Launch node via VBScript so it runs completely invisible (no black window)
echo [INFO] Starting bot in background via hidden process...
wscript.exe "launch_hidden.vbs"

timeout /t 2 /nobreak >nul

:: Confirm the process started
tasklist /FI "IMAGENAME eq node.exe" 2>nul | find /I "node.exe" >nul
if %ERRORLEVEL% equ 0 (
    echo [SUCCESS] Bot is running in the background!
    echo [INFO] Close this window safely - bot will keep running.
) else (
    echo [ERROR] Bot failed to start. Make sure Node.js is installed.
    echo         Download: https://nodejs.org
)

echo.