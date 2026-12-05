param([Parameter(Mandatory)][string]$SherpaDirectory)
$ErrorActionPreference = 'Stop'
# Run in an x64 Visual Studio developer shell using the sherpa-onnx 2.0.3 SDK.
$project = Split-Path $PSScriptRoot
$out = Join-Path $project 'assets/wake'
$scratch = New-Item -ItemType Directory -Force (Join-Path $project '.local/wake-build')
& cl.exe /nologo /O2 /GS- /Zl /LD "/I$SherpaDirectory/include" (Join-Path $project 'native/WakeNames.cpp') "/Fo$scratch/" /link /noentry /nodefaultlib "/LIBPATH:$SherpaDirectory/lib" sherpa-onnx-c-api.lib "/OUT:$out/WakeNames.dll" "/IMPLIB:$scratch/WakeNames.lib"
if ($LASTEXITCODE) { throw 'Could not build the wake name detector.' }
$csc = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
& $csc /nologo /optimize+ /platform:x64 "/out:$out/WakeMicrophone.exe" (Join-Path $project 'native/WakeMicrophone.cs')
if ($LASTEXITCODE) { throw 'Could not build the microphone helper.' }
