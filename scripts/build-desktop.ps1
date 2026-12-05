$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
Add-Type -AssemblyName System.Drawing
$root = Split-Path $PSScriptRoot
$version = (Get-Content (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).version
$release = Join-Path $root "dist/v$version/Amartya AI-win32-x64"
$output = Join-Path $root "dist/desktop/v$version"
$temp = (New-Item -ItemType Directory -Path (Join-Path $root ('.local/desktop-' + [guid]::NewGuid().ToString('N')))).FullName
try {
    New-Item -Force -ItemType Directory -Path $output | Out-Null
    $zip = Join-Path $temp 'application.zip'
    [IO.Compression.ZipFile]::CreateFromDirectory($release, $zip, [IO.Compression.CompressionLevel]::Fastest, $false)
    $metadata = Join-Path $temp 'Version.cs'
    "[assembly:System.Reflection.AssemblyVersion(`"$version.0`")]" | Set-Content -LiteralPath $metadata
    $iconPath = Join-Path $temp 'app.ico'
    $icon = [Drawing.Icon]::ExtractAssociatedIcon((Join-Path $release 'Amartya AI.exe'))
    $file = [IO.File]::Create($iconPath)
    try { $icon.Save($file) } finally { $file.Dispose(); $icon.Dispose() }
    $csc = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
    $exe = Join-Path $output 'Amartya AI.exe'
    & $csc /nologo /optimize+ /target:winexe /platform:x64 "/win32icon:$iconPath" "/out:$exe" "/resource:$zip,application.zip" /reference:System.IO.Compression.dll /reference:System.IO.Compression.FileSystem.dll /reference:System.Windows.Forms.dll $metadata (Join-Path $PSScriptRoot 'DesktopApp.cs')
    if ($LASTEXITCODE) { throw "Desktop build failed ($LASTEXITCODE)." }
    Get-Item -LiteralPath $exe | Select-Object FullName,Length
} finally {
    if ((Split-Path $temp) -eq (Join-Path $root '.local')) { Remove-Item -LiteralPath $temp -Recurse -Force }
}
