param([Parameter(Mandatory=$true)][string]$LockPath, [switch]$Queue)
$ErrorActionPreference = 'Stop'
$until = [DateTime]::UtcNow.AddSeconds(50)
while ($true) {
  try {
    $stream = [IO.File]::Open($LockPath,[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
    break
  } catch [IO.IOException] {
    if (!$Queue -or [DateTime]::UtcNow -ge $until -or ($_.Exception.HResult -band 65535) -ne 32) { throw }
    Start-Sleep -Milliseconds 250
  }
}
try {
  [Console]::Out.WriteLine('LOCKED')
  [Console]::Out.Flush()
  [Console]::In.ReadLine() | Out-Null
} finally { $stream.Dispose() }
