@echo off
setlocal
cd /d "%~dp0.."
set "CSC=%SystemRoot%\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if not exist "%CSC%" set "CSC=%SystemRoot%\Microsoft.NET\Framework\v4.0.30319\csc.exe"
if not exist "%CSC%" (
  echo csc.exe not found. .NET Framework 4.x is required to build AudioHost.
  exit /b 1
)
if not exist "bin" mkdir "bin"
"%CSC%" /nologo /optimize+ /target:exe /out:"bin\AudioHost.exe" "audio\AudioHost.cs"
if errorlevel 1 exit /b 1
"%CSC%" /nologo /optimize+ /target:exe /out:"bin\KeyHost.exe" "input\KeyHost.cs"
if errorlevel 1 exit /b 1
echo Built bin\AudioHost.exe and bin\KeyHost.exe
