param([Parameter(Mandatory=$true)][string]$Plan)
$ErrorActionPreference = 'Stop'
# The desktop application may inherit PowerShell 7 module directories.
# Use Windows PowerShell's own modules for a predictable helper session.
$env:PSModulePath = Join-Path $PSHOME 'Modules'
function FullPath([string]$Value) { return [IO.Path]::GetFullPath($Value).TrimEnd([IO.Path]::DirectorySeparatorChar) }
function Under([string]$Base,[string]$Value) { return (FullPath $Value).StartsWith((FullPath $Base) + [IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase) }
function SafePath([string]$Value) {
  $cursor = FullPath $Value
  while ($cursor) {
    if (Test-Path -LiteralPath $cursor) {
      $item = Get-Item -LiteralPath $cursor -Force
      if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'Reparse paths are not allowed' }
    }
    $parentPath = [IO.Path]::GetDirectoryName($cursor)
    if ($parentPath -eq $cursor) { break }
    $cursor = $parentPath
  }
}
$planPath = FullPath $Plan
SafePath $planPath
$job = Get-Content -LiteralPath $planPath -Encoding UTF8 -Raw | ConvertFrom-Json
$dataRoot = FullPath $job.dataHome
$jobRoot = FullPath (Join-Path $dataRoot 'updates/jobs')
if (!(Under $jobRoot $planPath) -or $job.format -ne 'project-desk-update-job' -or $job.state -ne 'installing') { throw 'Invalid update job' }
if ($job.launchNonce -notmatch '^[a-f0-9-]{36}$') { throw 'Missing launch authorization' }
Set-Location -LiteralPath ([IO.Path]::GetDirectoryName($PSCommandPath))
function SaveJob([string]$State,[string]$Message='') {
  $current = Get-Content -LiteralPath $planPath -Encoding UTF8 -Raw | ConvertFrom-Json
  if ($current.state -ne 'installing' -or $current.launchNonce -ne $job.launchNonce) { return }
  $job = $current
  $job.state = $State
  $job.updatedAt = [DateTime]::UtcNow.ToString('o')
  $job | Add-Member -NotePropertyName completedAt -NotePropertyValue ([DateTime]::UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'")) -Force
  $job.error = $Message
  $temporaryPath = $planPath + '.helper.tmp'
  [IO.File]::WriteAllText($temporaryPath,($job | ConvertTo-Json -Depth 40),(New-Object Text.UTF8Encoding($false)))
  Move-Item -LiteralPath $temporaryPath -Destination $planPath -Force
}
function RecordTime([string]$Name) {
  if ($Name -notin @('installerStartedAt','installerFinishedAt')) { throw 'Invalid measurement' }
  $current = Get-Content -LiteralPath $planPath -Encoding UTF8 -Raw | ConvertFrom-Json
  if ($current.state -ne 'installing' -or $current.launchNonce -ne $job.launchNonce) { throw 'Update ownership changed' }
  $attempts = @($current.applyAttempts)
  if (!$attempts.Count -or !$attempts[-1]) { return }
  try {
    $attempts[-1] | Add-Member -NotePropertyName $Name -NotePropertyValue ([DateTime]::UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'")) -Force
    $temporaryPath = $planPath + '.metrics.tmp'
    [IO.File]::WriteAllText($temporaryPath,($current | ConvertTo-Json -Depth 40),(New-Object Text.UTF8Encoding($false)))
    Move-Item -LiteralPath $temporaryPath -Destination $planPath -Force
  } catch { Write-Warning ('Timing could not be saved: ' + $_.Exception.Message) }
}
function ServiceVersion {
  $pipe = $null
  try {
    $secretPath = Join-Path $dataRoot 'service/secret'
    if (!(Test-Path -LiteralPath $secretPath)) { return $null }
    $secret = [IO.File]::ReadAllText($secretPath).Trim()
    $pipe = New-Object IO.Pipes.NamedPipeClientStream('.', [string]$job.pipeName, [IO.Pipes.PipeDirection]::InOut, [IO.Pipes.PipeOptions]::Asynchronous)
    $pipe.Connect(1000)
    $writer = New-Object IO.StreamWriter($pipe,(New-Object Text.UTF8Encoding($false)))
    $writer.AutoFlush = $true
    $reader = New-Object IO.StreamReader($pipe)
    $writer.WriteLine((@{id='update-health';method='bootstrap';args=@();token=$secret} | ConvertTo-Json -Compress))
    for ($lineNumber=0;$lineNumber -lt 30;$lineNumber++) {
      $readTask = $reader.ReadLineAsync()
      if (!$readTask.Wait(2500)) { return $null }
      if (!$readTask.Result) { return $null }
      $reply = $readTask.Result | ConvertFrom-Json
      if ($reply.id -eq 'update-health') { return $reply.value.appVersion }
    }
  } catch { return $null } finally { if ($pipe) { $pipe.Dispose() } }
  return $null
}
function ReplaceProfile {
  if (!$job.profileReplacement) { return }
  $replacementRoot = FullPath $job.profileReplacement.path
  $preserveRoot = FullPath $job.profileReplacement.preserve
  if (!(Under $jobRoot $replacementRoot) -or !(Under (Join-Path $dataRoot 'updates/preserved') $preserveRoot)) { throw 'Invalid profile replacement paths' }
  SafePath $replacementRoot
  SafePath $preserveRoot
  New-Item -ItemType Directory -Path $preserveRoot -Force | Out-Null
  $swaps = New-Object 'Collections.Generic.List[object]'
  try {
    foreach ($component in @('settings.json','settings.json.previous','global','coordinator','codex-archive','runner-receipts','diagnostics.json')) {
      $currentPath = FullPath (Join-Path $dataRoot $component)
      $nextPath = FullPath (Join-Path $replacementRoot $component)
      $oldPath = FullPath (Join-Path $preserveRoot $component)
      if (!(Under $dataRoot $currentPath) -or !(Under $replacementRoot $nextPath) -or !(Under $preserveRoot $oldPath)) { throw 'Profile path outside checkpoint' }
      SafePath $currentPath
      SafePath $nextPath
      $swap = @{current=$currentPath;next=$nextPath;old=$oldPath;hadOld=$false;installedNew=$false}
      $swaps.Add($swap)
      if (Test-Path -LiteralPath $currentPath) { Move-Item -LiteralPath $currentPath -Destination $oldPath; $swap.hadOld=$true }
      if (Test-Path -LiteralPath $nextPath) { Move-Item -LiteralPath $nextPath -Destination $currentPath; $swap.installedNew=$true }
    }
  } catch {
    for ($index=$swaps.Count-1;$index -ge 0;$index--) {
      $swap=$swaps[$index]
      if ($swap.installedNew -and (Test-Path -LiteralPath $swap.current)) { Move-Item -LiteralPath $swap.current -Destination $swap.next }
      if ($swap.hadOld -and (Test-Path -LiteralPath $swap.old)) { Move-Item -LiteralPath $swap.old -Destination $swap.current }
    }
    throw
  }
}
try {
  $installerPath = FullPath $job.installer.file
  if (!(Under (Join-Path $dataRoot 'updates/installers') $installerPath)) { throw 'Installer outside verified cache' }
  SafePath $installerPath
  $sha256 = [Security.Cryptography.SHA256]::Create()
  $stream = [IO.File]::OpenRead($installerPath)
  try { $installerDigest = [BitConverter]::ToString($sha256.ComputeHash($stream)).Replace('-','').ToLowerInvariant() }
  finally { $stream.Dispose(); $sha256.Dispose() }
  if ($installerDigest -ne $job.installer.sha256) { throw 'Installer checksum mismatch' }
  $readyPath = $planPath + '.ready'
  $readyTemp = $readyPath + '.' + $job.launchNonce
  $ready = @{pid=$PID;nonce=$job.launchNonce} | ConvertTo-Json -Compress
  [IO.File]::WriteAllText($readyTemp,$ready,(New-Object Text.UTF8Encoding($false)))
  Move-Item -LiteralPath $readyTemp -Destination $readyPath -Force

  # Startup confirmation and permission to install are separate. A parent
  # that fails to receive confirmation never has its installer run later.
  $deadline = [DateTime]::UtcNow.AddSeconds(30)
  do {
    if (Test-Path -LiteralPath ($planPath + '.go')) {
      $go = Get-Content -LiteralPath ($planPath + '.go') -Encoding UTF8 -Raw | ConvertFrom-Json
      if ($go.id -eq $job.id -and $go.pid -eq $PID -and $go.nonce -eq $job.launchNonce) { break }
    }
    if ([DateTime]::UtcNow -gt $deadline) { throw 'Project Desk did not authorize installation' }
    Start-Sleep -Milliseconds 100
  } while ($true)
  $job = Get-Content -LiteralPath $planPath -Encoding UTF8 -Raw | ConvertFrom-Json
  Write-Output 'Helper ready; waiting for Project Desk to exit'
  $deadline = [DateTime]::UtcNow.AddSeconds(60)
  do {
    $remaining = @($job.waitPids | ForEach-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue } | Where-Object { $_.Path -eq $job.appExe })
    if (!$remaining.Count) { break }
    if ([DateTime]::UtcNow -gt $deadline) { throw 'Close Project Desk before updating' }
    Start-Sleep -Milliseconds 300
  } while ($true)
  Write-Output 'Starting verified installer'
  RecordTime 'installerStartedAt'
  $installerProcess = Start-Process -FilePath $installerPath -ArgumentList '/S /currentuser' -WindowStyle Hidden -PassThru
  if (!$installerProcess.WaitForExit(300000)) { throw 'Installer is still running; inspect it before retrying' }
  $installerProcess.Refresh()
  RecordTime 'installerFinishedAt'
  if ($installerProcess.ExitCode -ne 0) { throw ('Installer exit: ' + $installerProcess.ExitCode) }
  ReplaceProfile
  $env:PROJECT_DESK_USER_DATA = $dataRoot
  Remove-Item Env:ELECTRON_RUN_AS_NODE,Env:NODE_OPTIONS,Env:PROJECT_DESK_TEST_IN_PROCESS,Env:PROJECT_DESK_TEST_MODE,Env:PROJECT_DESK_TEST_FIXTURE -ErrorAction SilentlyContinue
  Write-Output 'Installer finished; starting Project Desk'
  if ($job.resumeQueues) { $env:PROJECT_DESK_QUEUE_LAUNCH = $job.id + ':' + $job.launchNonce }
  if ($job.restartMode -eq 'service') {
    Start-Process -FilePath $job.appExe -ArgumentList '--service' -WorkingDirectory ([IO.Path]::GetDirectoryName($job.appExe)) -WindowStyle Hidden | Out-Null
  } else {
    Start-Process -FilePath $job.appExe -WorkingDirectory ([IO.Path]::GetDirectoryName($job.appExe)) -WindowStyle Normal | Out-Null
  }
  $deadline = [DateTime]::UtcNow.AddSeconds(120)
  do {
    if ((ServiceVersion) -eq $job.toVersion) { SaveJob 'installed'; exit 0 }
    if ([DateTime]::UtcNow -gt $deadline) { throw 'New service did not confirm its version; the checkpoint and previous installer are retained' }
    Start-Sleep -Milliseconds 500
  } while ($true)
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  SaveJob 'failed' $_.Exception.Message
  exit 1
}
