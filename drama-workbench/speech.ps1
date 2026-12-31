# The host sends one base64 JSON request over stdin. Only generated audio names enter the staging directory.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$engine = [Windows.Media.SpeechSynthesis.SpeechSynthesizer, Windows.Media.SpeechSynthesis, ContentType=WindowsRuntime]::new()
try {
    $voices = $engine.GetType()::AllVoices
    $request = ConvertFrom-Json ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd())))
    if ($request.list) {
        [Console]::Write((ConvertTo-Json -InputObject @($voices | ForEach-Object { $_.DisplayName }) -Compress))
        return
    }
    $target = $voices | Where-Object { $_.DisplayName -eq $request.voice } | Select-Object -First 1
    if (!$target) { throw 'voice unavailable' }
    $engine.Voice = $target
    $method = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
        $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Length -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
    } | Select-Object -First 1
    $task = $method.MakeGenericMethod([Windows.Media.SpeechSynthesis.SpeechSynthesisStream, Windows.Media.SpeechSynthesis, ContentType=WindowsRuntime]).Invoke($null,@($engine.SynthesizeTextToStreamAsync($request.text)))
    $stream = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($task.GetAwaiter().GetResult())
    try { $stream.CopyTo([Console]::OpenStandardOutput()) } finally { $stream.Dispose() }
} finally {
    $engine.Dispose()
}
