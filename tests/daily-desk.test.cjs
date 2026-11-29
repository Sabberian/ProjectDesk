const test=require('node:test');
const assert=require('node:assert/strict');
const {DailyDesk,suggestions}=require('../lib/daily-desk.cjs');
function task(id,attrs={}){return {id,title:id,status:'planned',revision:1,priority:'normal',...attrs};}
function project(id,attrs={}){return {id,name:id,priority:2,tasks:[],jobs:[],results:[],unapproved:new Set(),...attrs};}
test('the plan ranks ready work and leaves paused, unapproved, queued and dependent tasks alone',()=>{
 const a=project('a',{priority:4,tasks:[task('normal'),task('dependency',{status:'active'}),task('later',{dependsOn:['dependency']}),task('needs-plan',{workId:'approval'}),task('queued')]});
 a.unapproved.add('approval');a.jobs.push({status:'queued',taskId:'queued'});
 const b=project('b',{priority:1,tasks:[task('urgent',{priority:'urgent'})]});
 const c=project('c',{paused:true,tasks:[task('pause')]});
 const plan=suggestions([a,b,c]);
 assert.deepEqual(plan.ready.map(t=>t.taskId),['urgent','normal']);
 assert.deepEqual(plan.blocked.map(t=>t.taskId),['later','needs-plan','pause']);
});
test('selection is rejected for stale revisions and quota, then persisted and delivered once',async()=>{
 const a=project('a',{tasks:[task('one'),task('two')]});
 let state={days:{},options:{}},quota={enabled:true,available:true,low:true},now=new Date(2026,10,30,10),calls=[];
 const d=new DailyDesk({read:()=>structuredClone(state),write:value=>{state=structuredClone(value);},
  projects:()=>[a],decisions:()=>[],quota:()=>quota,clock:()=>now,
  deliver:async item=>calls.push(item)});
 const select={date:'2026-11-30',items:[{projectId:'a',taskId:'two',revision:1}]};
 await assert.rejects(d.approve(select),/лимиту/);
 quota.low=false;
 await assert.rejects(d.approve({...select,items:[{...select.items[0],revision:2}]}),/изменилась/);
 const after=await d.approve(select);await d.approve(select);
 assert.deepEqual(calls.map(t=>t.taskId),['two']);assert.equal(after.applied[0].status,'sent');
 assert.deepEqual(after.suggestions.map(t=>t.taskId),['one']);
 now=new Date(2026,11,1,10);await assert.rejects(d.approve(select),/Обновите план/);
});
