param([Parameter(Mandatory=$true)][string]$InstallDirectory)
$ErrorActionPreference = 'Stop'
$env:PSModulePath = Join-Path $PSHOME 'Modules'
$root = Get-Item -LiteralPath $InstallDirectory -Force
if (-not $root.PSIsContainer -or ($root.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Expected an ordinary application directory' }
if (-not (Test-Path -LiteralPath (Join-Path $root.FullName 'ProjectDesk.exe') -PathType Leaf)) { throw 'ProjectDesk runtime is missing' }
# The executor owns this existing local group. Never create an account or grant write access.
try {
  $account = New-Object Security.Principal.NTAccount($env:COMPUTERNAME, 'CodexSandboxUsers')
  $sid = $account.Translate([Security.Principal.SecurityIdentifier])
} catch [Security.Principal.IdentityNotMappedException] {
  Write-Output 'Codex sandbox group absent; no runtime ACL change required'
  exit 0
}
$acl = Get-Acl -LiteralPath $root.FullName
$rule = New-Object Security.AccessControl.FileSystemAccessRule($sid, [Security.AccessControl.FileSystemRights]::ReadAndExecute, [Security.AccessControl.InheritanceFlags]'ContainerInherit,ObjectInherit', [Security.AccessControl.PropagationFlags]::None, [Security.AccessControl.AccessControlType]::Allow)
$acl.AddAccessRule($rule)
Set-Acl -LiteralPath $root.FullName -AclObject $acl
Write-Output 'Codex sandbox runtime read/execute access configured'
