@echo off
title Kit Minecraft AI - Update
cd /d "%~dp0"
node src\updater-cli.js apply
pause
