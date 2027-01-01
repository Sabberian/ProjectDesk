const test=require('node:test'),assert=require('node:assert/strict');
const {sources,retireText}=require('../lib/inbox-sources.cjs');
test('terminal jobs are skipped except for live sessions, waiting workers remain reachable',()=>{
 const jobs=['done','cancelled','done','waiting','paused','running','done','failed'].map((status,id)=>({id:String(id),status}));
 const result=sources('root',jobs,(_,id)=>id,new Map([['2',{question:{}}],['6',{consent:{}}]]));
 assert.deepEqual(result.keys,['root','2','3','4','5','6','7']);
 const q={id:'text-task-1',workerId:'0',taskId:'task',kind:'question',status:'open'};
 const keep=[{native:true},{answerDelivery:{status:'unknown'}},{workerId:'3'},{id:'explicit'},{kind:'permission'}].map(x=>({...q,...x}));
 assert.equal(retireText([q,...keep],result.finished),true);
 assert.equal(q.status,'expired');assert.ok(keep.every(x=>x.status==='open'));
 assert.equal(retireText([q],result.finished),false);
});

test('review relay failures survive reload without leaking connection details',t=>{
 const {Diagnostics}=require('../lib/diagnostics.cjs'),fs=require('fs'),path=require('path');
 const dir=fs.mkdtempSync(path.join(require('os').tmpdir(),'pd-relay-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const file=path.join(dir,'diag.json'),d=new Diagnostics(file);
 for(const event of ['review-relay','review-probe','review-tools'])assert.equal(d.record(event,{error:Error('timeout SECRET_VALUE')}),true);
 assert.equal(new Diagnostics(file).list().length,3);assert.ok(!fs.readFileSync(file,'utf8').includes('SECRET_VALUE'));
});
