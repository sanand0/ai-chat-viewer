@echo off
rem Launched by the AIChatViewer scheduled task (deploy/plutonium.ps1). Logs to %LOCALAPPDATA%\ai-chat-viewer\serve.log
if not exist "%LOCALAPPDATA%\ai-chat-viewer" mkdir "%LOCALAPPDATA%\ai-chat-viewer"
"%USERPROFILE%\.local\bin\uv.exe" run --script "%~dp0..\acv.py" serve >> "%LOCALAPPDATA%\ai-chat-viewer\serve.log" 2>&1
