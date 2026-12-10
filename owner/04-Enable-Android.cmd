@echo off
setlocal EnableExtensions DisableDelayedExpansion
chcp 65001 >nul
set "desk_java=java.exe"
for /d %%D in ("%ProgramFiles%\Eclipse Adoptium\jdk-21*") do if exist "%%~fD\bin\java.exe" set "desk_java=%%~fD\bin\java.exe"
pushd "%~dp0"
"%desk_java%" -Dfile.encoding=UTF-8 OwnerSignerSetup.java
set "desk_exit=%ERRORLEVEL%"
if "%desk_exit%"=="9009" echo Install Temurin JDK 21, then reopen this file.
popd
echo.
pause
exit /b %desk_exit%
