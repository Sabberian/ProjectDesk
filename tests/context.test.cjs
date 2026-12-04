const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Store,atomic}=require('../lib/store.cjs');
function fixture(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'desk-context-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const s=new Store(dir);s.create('Large');return s;}
test('shared repository AGENTS instructions join the mandatory reading gate and invalidate changed context',t=>{
 const s=fixture(t),before=s.instructionRequirements().stamp;s.writeArtifact('files/codebase/AGENTS.md','Framework rule '.repeat(2000));const required=s.instructionRequirements(),context=s.projectContext();assert.notEqual(required.stamp,before);assert.ok(required.files.some(f=>f.path==='files/codebase/AGENTS.md'));assert.ok(context.requiresReading.some(f=>f.path==='files/codebase/AGENTS.md'));assert.equal(context.instructionsReady,false);fs.writeFileSync(s.resolve('files/codebase/AGENTS.md'),'Revised framework rule');assert.notEqual(s.instructionRequirements().stamp,required.stamp);assert.ok(s.projectContext().instructions.some(f=>f.path==='files/codebase/AGENTS.md'));
});
test('default context stays compact with hundreds of large tasks',t=>{const s=fixture(t);for(let i=0;i<250;i++){const id='task-'+i;atomic(s.resolve(`tasks/${id}.json`),{id,title:'Task '+i,description:'x'.repeat(20000),type:'Task',status:i===0?'active':'planned',priority:'normal',revision:1,comments:[{text:'y'.repeat(20000)}]});}const c=s.projectContext();assert.equal(c.totalTasks,250);assert.equal(c.tasks.length,25);assert.equal(c.tasks[0].id,'task-0');assert.ok(JSON.stringify(c).length<30000);assert.equal(c.tasks[0].description,undefined);});
test('task comments and documents are paginated without losing the current revision',t=>{const s=fixture(t),task=s.saveTask({title:'Task'});task.comments=Array.from({length:80},(_,i)=>({text:'Comment '+i}));s.saveTask(task);const first=s.taskPage(task.id);assert.equal(first.comments.length,30);assert.equal(first.nextCommentsOffset,30);assert.equal(s.taskPage(task.id,60).comments.length,20);assert.equal(first.revision,2);});
test('assigned context keeps its task and dependencies without unrelated tasks or supervisor checkpoint',t=>{
 const s=fixture(t),dependency=s.saveTask({title:'Dependency'}),own=s.saveTask({title:'Assigned',dependsOn:[dependency.id]});
 s.saveTask({title:'Unrelated'});const c=s.projectContext({taskId:own.id});
 assert.deepEqual(new Set(c.tasks.map(x=>x.id)),new Set([own.id,dependency.id]));assert.equal(c.selectedTask.id,own.id);assert.equal(c.totalTasks,3);assert.equal(c.checkpoint,null);
});
test('MCP blocks writes until all long mandatory instructions have been read',async t=>{
  const s=fixture(t);s.writeDocument('instructions/long.md','Important instruction\n'.repeat(1000));const {Client}=require('@modelcontextprotocol/sdk/client/index.js'),{StdioClientTransport}=require('@modelcontextprotocol/sdk/client/stdio.js');const c=new Client({name:'test',version:'1'});await c.connect(new StdioClientTransport({command:process.execPath,args:[path.join(__dirname,'../mcp.cjs'),s.root]}));
  const call=(name,args={})=>c.callTool({name,arguments:args});try{
    assert.equal((await call('task_save',{title:'blocked'})).isError,true);const ctx=JSON.parse((await call('project_context')).content[0].text);assert.equal(ctx.instructionsReady,false);assert.equal((await call('task_save',{title:'still blocked'})).isError,true);
    let offset=0;while(offset!==null){const part=JSON.parse((await call('file_read',{path:'instructions/long.md',offset,maxChars:4000})).content[0].text);offset=part.nextOffset;}
    const created=await call('task_save',{title:'allowed'});assert.notEqual(created.isError,true);const task=JSON.parse(created.content[0].text);assert.equal((await call('task_save',{id:task.id,status:'done'})).isError,true);
    s.writeDocument('instructions/new.md','New requirement');assert.equal((await call('checkpoint_save',{summary:'stale',nextStep:'none'})).isError,true);
  }finally{await c.close();}
});
