'use strict';
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const MB=2**20,checkout='files/work17-readonly-source/checkout';
function check(ok,msg){if(!ok)throw Error('WORK17_EVIDENCE: '+msg);}
function applies(recipe,source){
 const name=path.posix.normalize(recipe.source.replaceAll('\\','/')).replace(/\/+$/,'').toLowerCase();
 const actual=source&&fs.realpathSync.native(source).replaceAll('\\','/').toLowerCase().endsWith('/'+checkout);
 if(name!==checkout&&!actual)return false;
 check(recipe.source===checkout&&!recipe.local&&(!source||actual),'isolated checkout required');
 return true;
}
function budget(recipe){
 const w=recipe.workspaceMB??512,o=recipe.outputMB??200;
 check([w,o].every(Number.isSafeInteger)&&w>=0&&o>=16&&o<=512&&512+w+o+64<=1792,'stage budget');
 return (512+w+o)*MB;
}
const script="$ErrorActionPreference='Stop';$b=$env:PD_CHECK|ConvertFrom-Json;$v=Get-VHD -Path $b.file;$d=$v|Get-Disk;if(!$v.Attached -or $v.Path -ne $b.file -or $d.IsBoot -or $d.IsSystem -or $v.Size -ne 8GB -or $v.DiskIdentifier.ToString() -ne $b.disk){throw 'disk'};foreach($s in $b.stage,$b.evidence){$p=Get-Partition -DriveLetter $s.root[0];$vol=$p|Get-Volume;if($d.Number -ne $p.DiskNumber -or $p.Guid -ne $s.partition -or $p.Size -ne $s.size -or $vol.UniqueId -ne $s.volume -or $vol.FileSystem -ne 'NTFS' -or $vol.Size -gt $p.Size){throw 'partition'}};'bound'";
function attest(receipts){
 check(receipts?.root&&process.platform==='win32','host required');
 const f=path.join(receipts.root,'work17-volume.json');
 check(fs.existsSync(f),'hard stage quota unavailable before launch');
 const st=fs.lstatSync(f);
 check(st.isFile()&&st.size<=4096&&st.nlink===1&&fs.realpathSync.native(f)===f,'binding');
 const json=fs.readFileSync(f,'utf8'),b=JSON.parse(json);
 check(b.version===1&&b.cap===8192*MB&&b.stage.size===1792*MB&&b.evidence.size>=6272*MB&&b.evidence.size<=6400*MB&&b.stage.volume!==b.evidence.volume&&b.stage.root!==b.evidence.root,'geometry');
 check(/^[A-Z]:\\[^*?\[\]]+\.vhdx$/i.test(b.file)&&fs.realpathSync.native(b.file)===b.file,'file');
 for(const s of [b.stage,b.evidence])check(/^[A-Z]:\\$/.test(s.root)&&fs.realpathSync.native(s.root)===s.root,'drive');
 const result=cp.execFileSync(path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),['-NoProfile','-NonInteractive','-Command',script],{windowsHide:true,timeout:30000,encoding:'utf8',env:{...process.env,PD_CHECK:json}});
 check(result.trim()==='bound','host binding');
 return b;
}
function directory(dir){check(fs.lstatSync(dir).isDirectory()&&fs.realpathSync.native(dir)===dir,'unsafe directory');}
function slots(vault){
 if(!fs.existsSync(vault))return 0;
 directory(vault);
 const names=fs.readdirSync(vault);
 check(names.length<10,'job quota');
 for(let i=0;i<names.length;i++){
  const slot=path.join(vault,String(i));directory(slot);
  const end=path.join(slot,'end.json');
  check(fs.existsSync(end)&&fs.lstatSync(end).isFile()&&fs.statSync(end).size<4096&&JSON.parse(fs.readFileSync(end)).cleaned===true,'unresolved quarantine');
 }
 return names.length;
}
function requireStageQuota(receipts,recipe){
 check(applies(recipe),'source');
 const bytes=budget(recipe),b=attest(receipts);
 for(const [part,need] of [[b.stage,bytes],[b.evidence,1088*MB]]){
  const stat=fs.statfsSync(part.root);
  check(stat.bsize*stat.blocks<=part.size&&stat.bsize*stat.bavail>=need+64*MB,'volume budget');
 }
 const backing=fs.statfsSync(path.dirname(b.file));
 check(backing.bavail*backing.bsize>=b.cap+128*MB,'insufficient backing space');
 const stage=path.join(b.stage.root,'ProjectDeskBuilds'),vault=path.join(b.evidence.root,'work17-evidence');
 check(!fs.readdirSync(b.stage.root).some(n=>n.toLowerCase()==='projectdeskbuilds'),'existing quarantine or active writer');
 return {stage,vault,index:slots(vault),disk:b.disk,bytes};
}
function reserve(receipts,recipe,expected,id){
 const q=requireStageQuota(receipts,recipe);
 check(JSON.stringify(q)===JSON.stringify(expected),'admission changed');
 fs.mkdirSync(q.stage);
 fs.mkdirSync(q.vault,{recursive:true});directory(q.vault);
 const slot=path.join(q.vault,String(q.index));
 fs.mkdirSync(slot);
 fs.writeFileSync(path.join(slot,'start.json'),JSON.stringify({id,...q}),{flag:'wx'});
 return slot;
}
module.exports={applies,budget,requireStageQuota,reserve,slots};

// Owner-only read-only admission. No activation or execution of a recipe.
if(require.main===module){
 const [project,workspace,output]=process.argv.slice(2);
 check(project&&path.isAbsolute(project)&&fs.realpathSync.native(project)===project,'project root');
 const recipe={source:checkout,workspaceMB:Number(workspace),outputMB:Number(output)};
 const dir=path.join(project,checkout);
 directory(dir);
 const receipts={root:path.join(process.env.APPDATA,'project-desk','runner-receipts')};
 const runner=require('./runner-receipts.cjs');
 const rows=runner.manifest(dir);
 check(rows.length&&rows.some(r=>r.path==='package.json'),'checkout');
 const quota=requireStageQuota(receipts,recipe);
 console.log(JSON.stringify({kind:'quota-only',sourceHash:runner.hash(rows),files:rows.length,sourceBytes:rows.reduce((n,r)=>n+r.size,0),slot:quota.index,reservedBytes:quota.bytes,commandStarted:false}));
}
