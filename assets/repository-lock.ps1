param([Parameter(Mandatory=$true)][string]$LockPath)
$ErrorActionPreference = 'Stop'
$stream = [IO.File]::Open($LockPath,[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
try {
  [Console]::Out.WriteLine('LOCKED')
  [Console]::Out.Flush()
  [Console]::In.ReadLine() | Out-Null
} finally { $stream.Dispose() }
