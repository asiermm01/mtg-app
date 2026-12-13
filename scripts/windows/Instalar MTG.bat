@echo off
rem Instala la app MTG en %USERPROFILE%\mtg-app (o la actualiza si ya existe), crea el acceso directo y la abre.
chcp 65001 >nul
setlocal
set "DEST=%USERPROFILE%\mtg-app"
set "REPO=https://github.com/asiermm01/mtg-app"

if exist "%DEST%\package.json" goto actualizar

where git >nul 2>nul
if errorlevel 1 goto zip
echo Descargando la app con git en %DEST% ...
git clone %REPO%.git "%DEST%"
if errorlevel 1 goto zip
goto actualizar

:zip
echo Descargando la app como ZIP en %DEST% ...
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='Stop'; $tmp=Join-Path $env:TEMP 'mtg-app.zip'; Invoke-WebRequest -Uri '%REPO%/archive/refs/heads/main.zip' -OutFile $tmp; $x=Join-Path $env:TEMP 'mtg-app-zip'; if (Test-Path $x) { Remove-Item $x -Recurse -Force }; Expand-Archive $tmp -DestinationPath $x; Move-Item (Join-Path $x 'mtg-app-main') '%DEST%'"
if errorlevel 1 goto fallo

:actualizar
call "%DEST%\Actualizar MTG.bat"
start "" wscript.exe "%DEST%\scripts\windows\MTG.vbs"
exit /b 0

:fallo
echo No se pudo descargar la app. Comprueba la conexion o descargala a mano desde %REPO%
pause
exit /b 1
