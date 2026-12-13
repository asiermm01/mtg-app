@echo off
rem Arranca la app MTG en este ordenador (Windows). Doble clic para abrirla; cierra esta ventana para pararla.
chcp 65001 >nul
setlocal
cd /d "%~dp0"
title MTG - Realidad y Ficcion

where node >nul 2>nul
if errorlevel 1 goto sinnode
for /f "tokens=1 delims=v." %%v in ('node -v') do set NODEMAJOR=%%v
if %NODEMAJOR% LSS 20 goto nodeviejo

where git >nul 2>nul
if errorlevel 1 goto instalar
if not exist ".git" goto instalar
echo Buscando la ultima version en GitHub...
git pull --ff-only
if errorlevel 1 echo Aviso: no se pudo actualizar. Sigo con la version que tienes.

:instalar
echo Instalando o revisando dependencias. La primera vez tarda unos minutos...
call npm install --no-fund --no-audit
if errorlevel 1 goto fallonpm

if exist ".env" goto arrancar
copy ".env.example" ".env" >nul
echo Creado el archivo .env con la configuracion por defecto.

:arrancar
echo.
echo La app se abre en el navegador: http://127.0.0.1:5173
echo Para pararla, cierra esta ventana.
echo.
call npm run dev
pause
exit /b 0

:sinnode
echo No encuentro Node.js. Instala la version LTS desde https://nodejs.org y vuelve a abrir este archivo.
start "" https://nodejs.org/es/download
pause
exit /b 1

:nodeviejo
echo Tu Node.js es la version %NODEMAJOR%. La app necesita la 20 o superior: instala la LTS desde https://nodejs.org
start "" https://nodejs.org/es/download
pause
exit /b 1

:fallonpm
echo.
echo La instalacion de dependencias ha fallado. Copia el texto de esta ventana y pasaselo a Claude.
pause
exit /b 1
