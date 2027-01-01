const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto');
const authority=require('../lib/task-authority.cjs'),{Store}=require('../lib/store.cjs');
function fixture(t){const base=fs.mkdtempSync(path.resolve(__dirname,'../.work/authority-')),store=new Store(path.join(base,'project'));store.create('Authority');t.after(()=>fs.rmSync(base,{recursive:true,force:true}));return store;}
test('documentary authority is explicit and defaults to own notes, not a task type',t=>{
 const s=fixture(t),ordinary=s.saveTask({title:'Docs label',type:'documentary'});assert.equal(authority.documentary(ordinary),false);
 const task=s.saveTask({title:'Restricted',execution:{authority:'documentary'}});assert.deepEqual(task.execution.writePaths,['notes/tasks/'+task.id]);assert.equal(authority.documentary(task),true);
 for(const execution of [{writePaths:['.']},{writePaths:['files/app.js']},{writePaths:['notes/tasks/'+randomUUID()]},{exclusive:['asset-pipeline']},{gpuMemoryMB:128}])assert.throws(()=>s.saveTask({id:task.id,execution:{...task.execution,...execution}}),/Документальная/);
 assert.throws(()=>s.saveTask({id:task.id,execution:{...task.execution,authority:'arbitrary'}}),/полномочия/);
});
test('documentary bridge and mutation checks deny code, host and path aliases',t=>{
 const s=fixture(t),task=s.saveTask({title:'Docs',execution:{authority:'documentary'}}),prefix='notes/tasks/'+task.id;
 authority.assertMutation('document_write',{path:prefix+'/report.md'},task);
 for(const action of ['run','unityOpen','specWrite','teamDispatch','portfolio','workspace','reviews'])assert.throws(()=>authority.assertBridge(action),/полномочия/);
 for(const tool of ['artifact_write','memory_save','brief_save','file_delete_request'])assert.throws(()=>authority.assertMutation(tool,{},task),/Документальная/);
 for(const file of ['../other.md','x/../../outside.md','x./other.md','CON.md','report.js','report.txt:evil.md','x\\other.md'])assert.throws(()=>authority.assertMutation('document_write',{path:prefix+'/'+file},task),/Документ/);
});
test('native controls fail closed and external MCP catalogs are disabled',()=>{
 assert.throws(()=>authority.verifyConfig({}),/запуск запрещён/);const features=authority.features();authority.verifyConfig({features});assert.throws(()=>authority.verifyConfig({features:{...features,apps:true}}),/запуск запрещён/);
 const project={env:{}},config={mcp_servers:{project_desk:project,localSideEffect:{command:'external'}}};authority.constrain(config,{inherited:{command:'external'},project_desk:{command:'old'}});
 assert.deepEqual(Object.keys(config.mcp_servers).sort(),['inherited','project_desk']);assert.deepEqual(config.mcp_servers.inherited,{enabled:false});assert.equal(project.env.PROJECT_DESK_ROLE,'worker:documentary');assert.equal(config.web_search,'disabled');
 const tools=require('../lib/role-tools.cjs').allowed('worker:documentary');assert.ok(tools.has('document_write'));for(const name of ['build_run','unity_project_open','spec_write','artifact_write','team_dispatch'])assert.equal(tools.has(name),false);
});

test('documentary authority has no source bridge or catalog even with forged environment capabilities',()=>{
 const {sourceAllowed}=require('../lib/role-tools.cjs');
 for(const action of ['sourceList','sourceRead','sourceConfigure','sourceRevoke'])
  assert.throws(()=>authority.assertBridge(action),/полномочия/);
 for(const name of ['source_list','source_read','source_configure','source_revoke'])
  assert.equal(sourceAllowed('worker:documentary',name,{worker:true,admin:true}),false);
});
