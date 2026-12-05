$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$text = [Console]::In.ReadToEnd()
if ($text.Length -gt 4000) { $text = $text.Substring(0, 4000) }
$speaker = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
    $male = [System.Speech.Synthesis.VoiceGender]::Male
    $voices = @($speaker.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Gender -eq $male } | ForEach-Object { $_.VoiceInfo })
    $preferred = $voices | Where-Object { $_.Name -eq 'Microsoft David Desktop' } | Select-Object -First 1
    if (!$preferred) { $preferred = $voices | Where-Object { $_.Culture.TwoLetterISOLanguageName -eq 'en' } | Select-Object -First 1 }
    if (!$preferred) { $preferred = $voices | Select-Object -First 1 }
    if (!$preferred) { exit 3 }
    $speaker.SelectVoice($preferred.Name)
    if ($speaker.Voice.Gender -ne $male) { exit 3 }
    $speaker.Speak($text)
} finally { $speaker.Dispose() }
