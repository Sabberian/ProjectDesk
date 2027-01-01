'use strict';
const fs=require('node:fs'),path=require('node:path');
const test=require('node:test'),assert=require('node:assert/strict');
const {Store,atomic}=require('../lib/store.cjs');
const {inspect}=require('../lib/successor.cjs');
function fixture(t){
 const dir=fs.mkdtempSync(path.resolve('.work/successor-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const store=new Store(dir);store.create('Replacement');
 const works=['a','b','c'].map((id,i)=>({id,status:i?'done':'paused',title:id}));
 const goals=works.map(({id})=>({workId:id,integratedCommit:id.repeat(40),status:'integrated',baseline:[]}));
 const plans=works.map(({id})=>({workId:id,criteria:'criteria '+id}));
 const runs=works.map(({id})=>({id,workId:id,baseline:id.repeat(64),verdict:id==='a'?'changes':'pass',status:'submitted',nativeManifest:'.reviews/source-manifests/'+id+'.json'}));
 const acceptances=runs.slice(1).map(r=>({workId:r.id,hash:r.baseline,reviewIds:[r.id]}));
 const row=name=>{const file='files/'+name;const result=store.writeArtifact(file,name);return {path:file,sha256:result.hash,size:name.length}};
 const x=row('x'),y=row('y'),old={...x,sha256:'0'.repeat(64)};
 const files=[[old],[x,{...y,sha256:old.sha256}],[y]];
 for(const [i,r] of runs.entries())atomic(store.resolve(r.nativeManifest),{baseline:r.baseline,files:files[i]});
 return {store,state:{acceptances,plans,runs},works,goals,source:works[0],targets:['b','c'],pending:()=>false,assertAccepted:id=>files[id==='b'?1:2]};
}
test('exact canonical replacement preserves stale findings and is static only',t=>{
 const c=fixture(t),before=JSON.stringify(c.state),r=inspect(c);
 assert.equal(JSON.stringify(c.state),before);assert.equal(r.runtimeAccepted,false);
 assert.deepEqual(r.files.map(x=>x.workId),['b','c']);
 assert.equal(inspect(c).token,r.token);
 assert.throws(()=>inspect({...c,pending:id=>id==='a'}),/назначения/);
 assert.throws(()=>inspect({...c,assertAccepted:()=>null}),/изменился/);
 assert.throws(()=>inspect({...c,assertAccepted:()=>[]}),/изменился/);
 c.state.runs[1].verdict='blocked';assert.throws(()=>inspect(c),/вердикты/);
 c.state.runs[1].verdict='pass';fs.writeFileSync(c.store.resolve('files/y'),'z');
 assert.throws(()=>inspect(c),/изменилось/);
});
test('refuse missing transfer or missing acceptance, never fall back to text',t=>{
 const c=fixture(t);c.goals[1].status='review';assert.throws(()=>inspect(c));
 c.goals[1].status='integrated';c.state.acceptances=[];assert.throws(()=>inspect(c));
});
