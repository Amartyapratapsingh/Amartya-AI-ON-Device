$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$root = Split-Path $PSScriptRoot
$dir = New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ('amartya-wake-' + [guid]::NewGuid()))
$voice = New-Object System.Speech.Synthesis.SpeechSynthesizer
$format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
$positives = @('Amarta', 'Amarta Amarta', 'Amartya', 'Hey Amarta', 'Hey Amartya', 'Amar', 'Hey Amar', 'Amarti', 'Hey Amartya open calculator')
$negatives = @('hey', 'hey Amanda', 'hey Mark', 'Marty', 'a market', 'ask Amar tomorrow', 'alerted', 'am I late', 'open the browser')
try {
    $total = 0
    foreach ($installed in $voice.GetInstalledVoices()) {
        if ($installed.VoiceInfo.Culture.TwoLetterISOLanguageName -ne 'en') { continue }
        $voice.SelectVoice($installed.VoiceInfo.Name)
        $files = foreach ($phrase in ($positives + $negatives)) {
            $file = Join-Path $dir.FullName ($phrase + '.wav')
            $voice.SetOutputToWaveFile($file, $format)
            $voice.Speak($phrase)
            $voice.SetOutputToNull()
            $file
        }
        $rows = & (Join-Path $root 'assets/wake/WakeMicrophone.exe') @files
        if ($LASTEXITCODE -or $rows.Count -ne $files.Count) { throw 'Detector did not evaluate every sample.' }
        foreach ($row in $rows) {
            $matched, $name = $row -split "`t"
            if (($matched -eq 'True') -ne ($positives -contains $name)) { throw "Unexpected detection for '$name' using $($installed.VoiceInfo.Name)." }
            $total++
        }
    }
    if ($total -eq 0) { throw 'No English test voice is installed.' }
    Write-Output "$total acoustic regression samples passed."
} finally {
    $voice.Dispose()
    foreach ($file in (Get-ChildItem -LiteralPath $dir.FullName -Filter '*.wav')) { Remove-Item -LiteralPath $file.FullName }
    Remove-Item -LiteralPath $dir.FullName
}
