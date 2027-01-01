const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),vm=require('vm');
const {dependency}=require('../lib/portfolio-summary.cjs');
const source=file=>fs.readFileSync(require.resolve('../ui/'+file+'.js'),'utf8');
test('technical dependencies stay distinct from operator approvals',()=>{
 const w={status:'active',title:'Work17',waitForReply:true,waitReason:'Ожидание ответа — Тест',remediationTaskId:'40196364-id'};
 for(const change of [{status:'paused'},{status:'done'},{waitForReply:false},{remediationTaskId:null}])assert.equal(dependency({works:[{...w,...change}]}),null);
 assert.equal(dependency({works:[{...w,waitReason:'а'.repeat(260)}]}).reason.length,240);
 const dep=dependency({works:[w,w]});assert.equal(dep.reason,'Тест');
 const next=vm.runInNewContext('('+source('runtime').split('\n').find(l=>l.trim().startsWith('function nextStep('))+')');
 const p={queue:{jobs:[],pipeline:{dependency:dep,decisions:[]}},workspaces:{goals:[]},runtime:{status:'idle'}};
 assert.match(next(p),/Техническое ожидание.*40196364.*Тест.*ещё 1/);
 p.queue.pipeline.suspended=true;assert.match(next(p),/паузе/);
 p.queue.pipeline.decisions.push({});assert.match(next(p),/решение/);
});
test('only standalone assistant browser completion is converted to an escaped status',()=>{
 const s=source('chat-markdown'),f=s.slice(s.indexOf('function chatMarkdownHTML'),s.indexOf(' const localLinks'));
 const format=vm.runInNewContext('('+f+'return null;})',{esc:v=>v.replaceAll('<','&lt;')});
 const tag='::browser-complete{title="<test>"}';
 assert.match(format(tag,'assistant'),/Браузер · &lt;test>/);
 assert.equal(format(tag,'user'),null);assert.equal(format(tag+' explanation','assistant'),null);assert.equal(format(tag),null);
});

test('unlinked waits and suspended queues never advertise a free project',()=>{
 const {waiting}=require('../lib/portfolio-summary.cjs');
 const work={title:'Local',status:'active',waitForReply:'Report'};
 const next=vm.runInNewContext('('+source('runtime').split('\n').find(l=>l.trim().startsWith('function nextStep('))+')');
 const p={queue:{jobs:[],pipeline:{waiting:waiting({works:[work]}),decisions:[]}},workspaces:{goals:[]},runtime:{status:'idle'}};
 assert.match(next(p),/Ожидание.*Local.*Report/);
 p.queue.jobs.push({status:'queued'});p.queue.pipeline.suspended=true;assert.match(next(p),/паузе/);
 assert.equal(waiting({works:[{...work,status:'done'}]}),null);
 assert.equal(waiting({works:[{status:'active',resultWaits:[{condition:'data'}]}]}).reason,'data');
});
