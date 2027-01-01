'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const route=require('../lib/local-route.cjs');
const path=require('node:path'),fs=require('node:fs');
test('host inheritance checks both admin membership and elevation independently',()=>{
 for(const t of ['00','01','10','11']){
  const read=()=>t+':'+t;
  const r=route.inspect('a.exe',[],false,read);
  assert.equal(r.privileged,t!=='00');
  if(t==='00')assert.equal(route.inspect('a.exe',[],true,read).privileged,false);
  else assert.throws(()=>route.inspect('a.exe',[],true,read),/административный/);
 }
 for(const pair of ['00:11','11:00','','00:0'])assert.throws(()=>route.inspect('a.exe',[],false,()=>pair));
});
test('Restricted or unknown Windows PowerShell file policy stops before prompting',()=>{
 for(const cmd of ['powershell.exe','C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\PowerShell.EXE','pwsh.exe'])
  for(const args of [['-NoProfile','-File','demo'],['-f','example'],['script.ps1']])
   for(const policy of ['Restricted','unknown'])assert.throws(()=>route.inspect(cmd,args,false,()=> '00:00',()=>policy),/PowerShell/);
 assert.equal(route.inspect('node.exe',['file.ps1'],false,()=> '00:00').executionPolicy,null);
});
test('Windows token helper observes actual parent and child without changing UAC',{skip:process.platform!=='win32'},t=>{
 const dir=fs.mkdtempSync(path.resolve('.work/token-proof-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const exe=path.join(dir,'TokenProof.exe');require('../scripts/compile-snapshot.cjs').compile(exe,'token');
 assert.match(route.tokens(exe),/^([01]{2}):\1$/);
 fs.writeFileSync(exe+'.sha256','0'.repeat(64));assert.throws(()=>route.tokens(exe),/установку/);
});
