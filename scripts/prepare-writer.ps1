$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot
$vswhere=Join-Path ([Environment]::GetFolderPath('ProgramFilesX86')) 'Microsoft Visual Studio\Installer\vswhere.exe'
$csc=& $vswhere -latest -products '*' -requires Microsoft.Component.MSBuild -find 'MSBuild\Current\Bin\Roslyn\csc.exe' | Select-Object -First 1
if(!$csc){throw 'Roslyn required'}
$work=Join-Path $root '.work'
if(!(Test-Path -LiteralPath $work)){New-Item $work -ItemType Directory|Out-Null}
if((Get-Item -LiteralPath $work).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Unexpected link'}
$target=Join-Path $work 'work17-writer'
New-Item $target -ItemType Directory|Out-Null
$out=Join-Path $target 'DeskWriter.exe'
& $csc /nologo /target:exe /platform:x64 /optimize+ /deterministic "/out:$out" "$PSScriptRoot\DeskWriter.cs"
if($LASTEXITCODE){throw 'Writer compilation failed'}
$pin=& node -p "require(process.argv[1]).pin" "$root\lib\writer-guard.cjs"
if($LASTEXITCODE -or (Get-FileHash -LiteralPath $out -Algorithm SHA256).Hash -ne $pin){throw 'Writer pin mismatch. Verify compiler and source before release.'}
Write-Output "Verified DeskWriter $pin"

foreach($name in 'SnapshotProof','ArchiveProof','TokenProof'){
 $file=Join-Path $target "$name.exe"
 & $csc /nologo /target:exe /optimize+ /deterministic /r:System.IO.Compression.dll "/out:$file" "$root\lib\$name.cs"
 if($LASTEXITCODE){throw 'Runtime helper compilation failed'}
 $hash=(Get-FileHash -LiteralPath $file).Hash.ToLowerInvariant()
 $expected=& node -p "require(process.argv[1]).pins[process.argv[2]]" "$root\lib\host-image-inputs.cjs" "$name.exe"
 if($LASTEXITCODE -or $hash -ne $expected){throw "Runtime helper pin mismatch $name"}
 [IO.File]::WriteAllText("$file.sha256",$hash)
}
