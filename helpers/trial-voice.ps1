# VC-329: the offline voice of Windows reads sentences into sound files. It makes no sound and uses no network.
# Input: one line of JSON for each sentence, {"text": "...", "file": "..."} in UTF-8. Output: one line for each, "ok" or the error.
# THROWAWAY code.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$in = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), (New-Object System.Text.UTF8Encoding($false)))
Add-Type -AssemblyName System.Speech
$voice = New-Object System.Speech.Synthesis.SpeechSynthesizer
$format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(48000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
$taiwan = $voice.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.Name -eq 'zh-TW' } | Select-Object -First 1
while ($null -ne ($line = $in.ReadLine())) {
    try {
        if (-not $taiwan) { throw 'no zh-TW voice' }
        $one = $line | ConvertFrom-Json
        $voice.SelectVoice($taiwan.VoiceInfo.Name)
        $voice.SetOutputToWaveFile($one.file, $format)
        $voice.Speak($one.text)
        $voice.SetOutputToNull()
        [Console]::WriteLine('ok')
    } catch {
        [Console]::WriteLine("error $($_.Exception.Message)")
    }
}
$voice.Dispose()
