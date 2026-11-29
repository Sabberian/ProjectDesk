const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const {Store}=require('../lib/store.cjs');const {Builds}=require('../lib/builds.cjs');
const root=path.resolve(__dirname,'../.work/build-probe-'+randomUUID().slice(0,8)),s=new Store(root);s.create('Build probe');s.writeArtifact('files/workspace/long.js',"require('fs').writeFileSync('pid.txt',String(process.pid));setInterval(()=>{},1000)");
const builds=new Builds({binary:()=>process.env.PROJECT_DESK_CODEX||'codex',nodePath:process.execPath});
(async()=>{try{
  const run=builds.start(s,{id:'cancel',name:'Cancel',command:'$node',args:['long.js'],source:'files/workspace',output:'dist',timeoutSec:20});
  const until=Date.now()+30000;let pid;while(Date.now()<until){const stage=builds.active.get(root)?.stage;if(stage&&fs.existsSync(path.join(stage,'pid.txt'))){pid=Number(fs.readFileSync(path.join(stage,'pid.txt'),'utf8'));break;}await new Promise(r=>setTimeout(r,100));}assert.ok(pid,'process did not start');
  await builds.stop(root);const result=await run.done;assert.equal(result.status,'cancelled');await new Promise(r=>setTimeout(r,300));let alive=true;try{process.kill(pid,0);}catch{alive=false;}assert.equal(alive,false,'cancelled process is still alive');
  const timeout=builds.start(s,{id:'timeout',name:'Timeout',command:'$node',args:['long.js'],source:'files/workspace',output:'dist',timeoutSec:1});assert.equal((await timeout.done).status,'failed');console.log('BUILD_CANCEL_AND_TIMEOUT_OK');
  s.writeArtifact('files/workspace/single.js',"require('fs').writeFileSync('result.txt','single file')");const single=builds.start(s,{id:'single',name:'Single',command:'$node',args:['single.js'],source:'files/workspace',output:'result.txt',timeoutSec:10});const resultSingle=await single.done;assert.equal(resultSingle.status,'completed',resultSingle.error);assert.equal(s.text(resultSingle.artifacts+'/result.txt'),'single file');console.log('SINGLE_FILE_ARTIFACT_OK');
}finally{builds.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
