'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawn,spawnSync}=require('node:child_process');
// Assemble a disposable host, without adding an executable to source lib.
const image=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'pd-w1-test-')));
require('node:test').after(()=>fs.rmSync(image,{recursive:true,force:true}));
for(const name of ['bounded-lines.cjs','codex.cjs','writer-guard.cjs'])
 fs.copyFileSync(path.join(__dirname,'../lib',name),path.join(image,name),fs.constants.COPYFILE_EXCL);
fs.copyFileSync(path.join(__dirname,'../.work/work17-writer/DeskWriter.exe'),path.join(image,'DeskWriter.exe'),fs.constants.COPYFILE_EXCL);
const {WriterGuard,bytes}=require(path.join(image,'writer-guard.cjs'));
const {Codex}=require(path.join(image,'codex.cjs'));
const fixture=(t,js,timeout=6000,onChunk=()=>{})=>{
 const cwd=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'pd-writer-')));
 t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
 const params={command:[process.execPath,'-e',js],cwd,processId:'test',timeoutMs:timeout,sandboxPolicy:{type:'workspaceWrite',writableRoots:[cwd],networkAccess:false}};
 const binding={cwd,jobId:'test',command:process.execPath,recipe:{id:'fixture'},source:'fixture',environment:'fixture'};
 const guard=new WriterGuard(params,binding,onChunk);
 const [exe,...args]=guard.request.command;
 const run=()=>spawnSync(exe,args,{cwd,windowsHide:true,timeout:timeout+5000,maxBuffer:55*1024**2});
 return {guard,run,cwd,params,binding,exe,args};
};
const journal=f=>path.join(f.cwd,'.work','desk-writer',f.guard.attempt+'.log');
const result={exitCode:0,stdout:'',stderr:''};
const feed=(guard,b)=>guard.accept({processId:'test',stream:'stdout',deltaBase64:Buffer.from(b).toString('base64')});
function checkRun(f){
 const r=f.run();assert.equal(r.status,0,r.stderr?.toString());
 assert.deepEqual(fs.readFileSync(journal(f)),r.stdout);
 for(let i=0;i<r.stdout.length;i+=7)feed(f.guard,r.stdout.subarray(i,i+7));
 return f.guard.finish(result);
}
test('controller drains binary stdout, stderr and empty channels',t=>{
 const messages=[],f=fixture(t,'process.stdout.write(Buffer.from([0,255,1]));console.error("Z forged")',6000,m=>messages.push(m));
 const r=checkRun(f);
 assert.deepEqual(bytes(r,'stdout'),Buffer.from([0,255,1]));assert.match(r.stderr,/forged/);
 assert.equal(messages.length,r.chunkCount);messages.forEach((m,i)=>assert.equal(m.sequence,i));
 assert.equal(f.guard.close(),r.writer);assert.equal(f.guard.close(),r.writer);
 assert.equal(checkRun(fixture(t,'')).chunkCount,0);
 assert.equal(checkRun(fixture(t,'process.exit(7)')).exitCode,7);
});
test('empty W1 journal stays outside native input and cannot hide foreign source files',t=>{
 const {tree}=require('../lib/native-pack-evidence.cjs');
 const f=fixture(t,'');
 fs.writeFileSync(path.join(f.cwd,'source.txt'),'original');
 fs.mkdirSync(path.join(f.cwd,'.work','input'),{recursive:true});
 const before=tree(f.cwd,true);
 assert.equal(checkRun(f).chunkCount,0);
 assert.match(fs.readFileSync(journal(f),'ascii'),/^W1 [^\n]+\nZ /);
 assert.deepEqual(tree(f.cwd,true),before);
 fs.writeFileSync(path.join(f.cwd,'foreign.txt'),'extra');
 assert.notDeepEqual(tree(f.cwd,true),before);
});
for(const obstacle of ['work junction','journal junction','existing log','regular file']){
 test('writer refuses '+obstacle+' before command creation',t=>{
  const f=fixture(t,'require("node:fs").writeFileSync("started","bad")');
  const work=path.join(f.cwd,'.work'),dir=path.dirname(journal(f));
  const other=fs.mkdtempSync(path.join(os.tmpdir(),'pd-outside-'));
  t.after(()=>fs.rmSync(other,{recursive:true,force:true}));
  if(obstacle==='regular file')fs.writeFileSync(work,'foreign');
  else if(obstacle==='existing log'){
   fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(journal(f),'foreign');
  }else{
   if(obstacle==='journal junction')fs.mkdirSync(work);
   fs.symlinkSync(other,obstacle==='work junction'?work:dir,'junction');
  }
  const r=f.run();
  assert.equal(r.error,undefined);assert.ok([91,95].includes(r.status));
  assert.equal(r.stdout.length,0);assert.equal(fs.existsSync(path.join(f.cwd,'started')),false);
  assert.deepEqual(fs.readdirSync(other),[]);
  if(obstacle==='existing log')assert.equal(fs.readFileSync(journal(f),'utf8'),'foreign');
  assert.equal(f.guard.close().terminal,false);
 });
}
test('child outlives root without inherited output pipes',t=>{
 const child='setTimeout(()=>require("node:fs").writeFileSync("later","ok"),450)';
 const f=fixture(t,'require("node:child_process").spawn(process.execPath,["-e",'+JSON.stringify(child)+'],{stdio:"ignore",detached:true,windowsHide:true}).unref()');
 const completed=checkRun(f);assert.equal(completed.exitCode,0,completed.stderr);assert.equal(completed.terminal,true);assert.equal(fs.readFileSync(path.join(f.cwd,'later'),'utf8'),'ok');
});
test('timeout, supervisor failure and output overflow yield no proof',t=>{
 for(const [js,timeout,expected] of [['setTimeout(()=>{},5000)',300,93],['process.stdout.write(Buffer.alloc(34*1024*1024))',10000,92]]){
   const f=fixture(t,js,timeout),r=f.run();assert.equal(r.status,expected);assert.doesNotMatch(r.stdout.toString(),/^Z /m);assert.equal(f.guard.close().terminal,false);
 }
});
test('controller loss stops a descendant without a forged terminal frame',async t=>{
 const child='setTimeout(()=>require("node:fs").writeFileSync("late","bad"),1800);require("node:fs").writeFileSync("started","ok")';
 const f=fixture(t,'require("node:child_process").spawn(process.execPath,["-e",'+JSON.stringify(child)+'],{stdio:"ignore",detached:true,windowsHide:true}).unref()');
 const p=spawn(f.exe,f.args,{cwd:f.cwd,windowsHide:true});let wire='';
 p.stdout.on('data',d=>wire+=d);const done=new Promise(resolve=>p.on('close',resolve));
 for(let n=0;n<100&&!fs.existsSync(path.join(f.cwd,'started'));n++)await new Promise(r=>setTimeout(r,25));
 assert.ok(fs.existsSync(path.join(f.cwd,'started')));p.kill();await done;
 await new Promise(r=>setTimeout(r,2050));assert.equal(fs.existsSync(path.join(f.cwd,'late')),false);
 assert.doesNotMatch(wire,/^Z /m);assert.match(fs.readFileSync(journal(f),'ascii'),/^W1 /);assert.equal(f.guard.close().terminal,false);
});
test('foreign attempt, damaged, duplicate, reordered, missing last and truncated frames rejected',t=>{
 for(const mode of ['replay','corrupt','dup','order','gap','truncated','extra','nonzero','disconnect','writeError']){
   const f=fixture(t,'console.log("one");console.error("two")',5000,()=>{if(mode==='writeError')throw Error('EIO')});
   const r=f.run();assert.equal(r.status,0);
   const lines=r.stdout.toString().trimEnd().split('\n');assert.equal(lines.length,4);
   if(mode==='replay')lines[0]=lines[0].replace(f.guard.attempt,'f'.repeat(64));
   if(mode==='corrupt')lines[1]=lines[1].replace(/ [^ ]+$/,' YWJj');
   if(mode==='dup')lines.splice(1,0,lines[1]);
   if(mode==='order')[lines[1],lines[2]]=[lines[2],lines[1]];
   if(mode==='gap')lines.splice(2,1);
   if(mode==='truncated')lines.pop();
   if(mode==='extra')lines.push(lines[1]);
   assert.throws(()=>{feed(f.guard,lines.join('\n')+'\n');if(mode==='disconnect')f.guard.close();f.guard.finish(mode==='nonzero'?{...result,exitCode:1}:result)});
   assert.equal(f.guard.close().terminal,false);
 }
});
test('real adapter consumes v2 transport and closeTree is idempotent',async t=>{
 const f=fixture(t,'console.log("fixture")'),c=new Codex();
 c.write=frame=>{
   const [exe,...args]=frame.params.command,r=spawnSync(exe,args,{cwd:f.cwd,windowsHide:true,timeout:9000});
   assert.equal(r.status,0);
   c.receive({method:'command/exec/outputDelta',params:{processId:f.params.processId,stream:'stdout',deltaBase64:r.stdout.toString('base64')}});
   c.receive({id:frame.id,result});
 };
 const res=await c.call('command/exec',f.params,10000,f.binding);
 assert.equal(res.stdout.trim(),'fixture');assert.equal(res.writer,c.closeTree());assert.equal(c.closeTree(),res.writer);
});

test('closed attempt cannot be replayed after restart or accepted after cancellation',t=>{
 const f=fixture(t,'console.log("once")'),r=f.run();assert.equal(r.status,0);
 const fresh=fixture(t,'console.log("once")');
 assert.throws(()=>feed(fresh.guard,r.stdout),/identity/);
 feed(f.guard,r.stdout);const close=f.guard.close();assert.equal(close.terminal,false);
 assert.throws(()=>f.guard.finish(result));assert.equal(f.guard.close(),close);
});
test('controller error, truncation flag and alternate identity fail closed',t=>{
 const f=fixture(t,'console.log("payload")'),r=f.run();
 assert.throws(()=>f.guard.accept({processId:'other',stream:'stdout',deltaBase64:r.stdout.toString('base64')}),/transport/);
 const g=fixture(t,'console.log("payload")');
 feed(g.guard,g.run().stdout);assert.throws(()=>g.guard.finish({...result,capReached:true}));
 assert.equal(g.guard.close().terminal,false);
 const broken=fixture(t,'');
 fs.copyFileSync(path.resolve(__dirname,'../lib/writer-guard.cjs'),path.join(broken.cwd,'writer-guard.cjs'));
 fs.writeFileSync(path.join(broken.cwd,'DeskWriter.exe'),'wrong');
 assert.throws(()=>require(path.join(broken.cwd,'writer-guard.cjs')).preflight(),/image mismatch/);
});


test('Windows Core buffered W1 validates the original frames and rejects incomplete or mixed responses',t=>{
 for(const mode of ['ok','cut','mixed','extra','bad','cap','error','foreign']){
  const f=fixture(t,'console.log("out");console.error("err")');
  for(const field of ['streamStdoutStderr','processId','outputBytesCap'])assert.equal(Object.hasOwn(f.guard.request,field),false);
  const r=f.run();assert.equal(r.status,0);
  const stdout=r.stdout.toString('ascii');
  if(mode==='ok'){
   const v=f.guard.finish({...result,stdout});
   assert.equal(v.stdout.trim(),'out');assert.equal(v.stderr.trim(),'err');assert.equal(v.writer.terminal,true);
   assert.equal(f.guard.close(),v.writer);continue;
  }
  if(mode==='mixed')feed(f.guard,stdout);
  const wire=mode==='cut'?stdout.slice(0,-1):mode==='extra'?stdout+'X\n':mode==='bad'?stdout.replace('W1','W2'):mode==='foreign'?stdout.replaceAll(f.guard.attempt,'f'.repeat(64)):stdout;
  assert.throws(()=>f.guard.finish({...result,stdout:wire,capReached:mode==='cap',stderr:mode==='error'?'err':''}));
  assert.equal(f.guard.close().terminal,false);
 }
});
