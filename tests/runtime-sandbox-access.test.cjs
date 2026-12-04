const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{spawnSync}=require('node:child_process');
test('installer preserves ACLs without a sandbox group or grants existing group read/execute idempotently',{skip:process.platform!=='win32'},()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'pd-runtime-acl-')),script=path.resolve(__dirname,'../assets/runtime-sandbox-access.ps1'),quote=s=>"'"+s.replaceAll("'","''")+"'";
 try{
  fs.writeFileSync(path.join(root,'ProjectDesk.exe'),'fixture');
  const command=`$ErrorActionPreference='Stop'; $env:PSModulePath=Join-Path $PSHOME 'Modules'; $p=${quote(root)}; try {
    $sid=(New-Object Security.Principal.NTAccount($env:COMPUTERNAME,'CodexSandboxUsers')).Translate([Security.Principal.SecurityIdentifier])
  } catch [Security.Principal.IdentityNotMappedException] {
    $before=(Get-Acl -LiteralPath $p).Sddl
    $message=& ${quote(script)} -InstallDirectory $p
    if ($message -notcontains 'Codex sandbox group absent; no runtime ACL change required') { throw 'Expected absent-group result' }
    if ((Get-Acl -LiteralPath $p).Sddl -ne $before) { throw 'ACL changed without a sandbox group' }
    Write-Output 'ACL_OK'
    exit 0
  }
  $acl=Get-Acl -LiteralPath $p; $acl.SetAccessRuleProtection($true,$true); Set-Acl -LiteralPath $p -AclObject $acl; $acl=Get-Acl -LiteralPath $p; foreach($r in @($acl.Access)){if($r.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value -eq $sid.Value){$acl.RemoveAccessRuleSpecific($r)}}; Set-Acl -LiteralPath $p -AclObject $acl; & ${quote(script)} -InstallDirectory $p | Out-Null; & ${quote(script)} -InstallDirectory $p | Out-Null; $rules=@((Get-Acl -LiteralPath $p).Access | Where-Object {$_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value -eq $sid.Value}); if($rules.Count -ne 1){throw 'Duplicate or missing rules'}; $r=$rules[0]; if(($r.FileSystemRights -band [Security.AccessControl.FileSystemRights]::Write) -ne 0){throw 'Unexpected write access'}; if(($r.FileSystemRights -band [Security.AccessControl.FileSystemRights]::ReadAndExecute) -ne [Security.AccessControl.FileSystemRights]::ReadAndExecute){throw 'Missing runtime access'}; if($r.InheritanceFlags -ne [Security.AccessControl.InheritanceFlags]'ContainerInherit,ObjectInherit'){throw 'Missing inheritance'}; Write-Output 'ACL_OK'`;
  const result=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand',Buffer.from(command,'utf16le').toString('base64')],{encoding:'utf8',windowsHide:true});assert.equal(result.status,0,result.stderr);assert.match(result.stdout,/ACL_OK/);
  fs.unlinkSync(path.join(root,'ProjectDesk.exe'));const missing=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',script,'-InstallDirectory',root],{encoding:'utf8',windowsHide:true});assert.notEqual(missing.status,0);
 }finally{assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep+'pd-runtime-acl-'));fs.rmSync(root,{recursive:true,force:true});}
});
