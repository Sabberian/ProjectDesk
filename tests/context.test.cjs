const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Store,atomic}=require('../lib/store.cjs');
function fixture(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'desk-context-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const s=new Store(dir);s.create('Large');return s;}
test('shared repository AGENTS instructions join the mandatory reading gate and invalidate changed context',t=>{
 const s=fixture(t),before=s.instructionRequirements().stamp;s.writeArtifact('files/codebase/AGENTS.md','Framework rule '.repeat(2000));const required=s.instructionRequirements(),context=s.projectContext();assert.notEqual(required.stamp,before);assert.ok(required.files.some(f=>f.path==='files/codebase/AGENTS.md'));assert.ok(context.requiresReading.some(f=>f.path==='files/codebase/AGENTS.md'));assert.equal(context.instructionsReady,false);fs.writeFileSync(s.resolve('files/codebase/AGENTS.md'),'Revised framework rule');assert.notEqual(s.instructionRequirements().stamp,required.stamp);assert.ok(s.projectContext().instructions.some(f=>f.path==='files/codebase/AGENTS.md'));
});
test('default context stays compact with hundreds of large tasks',t=>{const s=fixture(t);for(let i=0;i<250;i++){const id='task-'+i;atomic(s.resolve(`tasks/${id}.json`),{id,title:'Task '+i,description:'x'.repeat(20000),type:'Task',status:i===0?'active':'planned',priority:'normal',revision:1,comments:[{text:'y'.repeat(20000)}]});}const c=s.projectContext();assert.equal(c.totalTasks,250);assert.equal(c.tasks.length,25);assert.equal(c.tasks[0].id,'task-0');assert.ok(JSON.stringify(c).length<30000);assert.equal(c.tasks[0].description,undefined);});
test('task comments and documents are paginated without losing the current revision',t=>{const s=fixture(t),task=s.saveTask({title:'Task'});task.comments=Array.from({length:80},(_,i)=>({text:'Comment '+i}));s.saveTask(task);const first=s.taskPage(task.id);assert.equal(first.comments.length,30);assert.equal(first.nextCommentsOffset,30);assert.equal(s.taskPage(task.id,60).comments.length,20);assert.equal(first.revision,2);});
test('MCP marks long comments and returns the tail from the listed revision',async t=>{
  const s=fixture(t),task=s.saveTask({title:'Long review'});
  s.comment(task.id,'x'.repeat(12000));
  const body='a'.repeat(11999)+'\u{1F5DD}\uFE0F Final acceptance criterion';
  s.comment(task.id,body);
  const {Client}=require('@modelcontextprotocol/sdk/client/index.js');
  const {StdioClientTransport}=require('@modelcontextprotocol/sdk/client/stdio.js');
  const client=new Client({name:'test',version:'1'});
  await client.connect(new StdioClientTransport({command:process.execPath,...(process.versions.electron?{env:{ELECTRON_RUN_AS_NODE:'1'}}:{}),args:[path.join(__dirname,'../mcp.cjs'),s.root]}));
  const call=args=>client.callTool({name:'task_read',arguments:{taskId:task.id,...args}});
  try{
    const page=JSON.parse((await call({})).content[0].text);
    assert.equal(page.nextCommentsOffset,null);
    assert.equal(page.comments[0].textTruncated,false);
    const comment=page.comments[1];
    assert.equal(comment.textTruncated,true);
    assert.equal(comment.textNextOffset,11999);
    const args={commentIndex:comment.commentIndex,textOffset:comment.textNextOffset,revision:page.revision};
    const split=await call({...args,textOffset:12000});
    assert.equal(split.isError,true);
    assert.match(split.content[0].text,/Позиция внутри суррогатной пары UTF-16/);
    const tail=JSON.parse((await call(args)).content[0].text);
    assert.equal(comment.text+tail.text,body);
    assert.equal(tail.textNextOffset,null);
    s.comment(task.id,'Later reply');
    assert.equal((await call(args)).isError,true);
  }finally{await client.close();}
});
test('assigned context keeps its task and dependencies without unrelated tasks or supervisor checkpoint',t=>{
 const s=fixture(t),dependency=s.saveTask({title:'Dependency'}),own=s.saveTask({title:'Assigned',dependsOn:[dependency.id]});
 s.saveTask({title:'Unrelated'});const c=s.projectContext({taskId:own.id});
 assert.deepEqual(new Set(c.tasks.map(x=>x.id)),new Set([own.id,dependency.id]));assert.equal(c.selectedTask.id,own.id);assert.equal(c.totalTasks,3);assert.equal(c.checkpoint,null);
});
test('MCP blocks writes until all long mandatory instructions have been read',async t=>{
  const s=fixture(t);s.writeDocument('instructions/long.md','Important instruction\n'.repeat(1000));const {Client}=require('@modelcontextprotocol/sdk/client/index.js'),{StdioClientTransport}=require('@modelcontextprotocol/sdk/client/stdio.js');const c=new Client({name:'test',version:'1'});await c.connect(new StdioClientTransport({command:process.execPath,...(process.versions.electron?{env:{ELECTRON_RUN_AS_NODE:'1'}}:{}),args:[path.join(__dirname,'../mcp.cjs'),s.root]}));
  const call=(name,args={})=>c.callTool({name,arguments:args});try{
    assert.equal((await call('task_save',{title:'blocked'})).isError,true);const ctx=JSON.parse((await call('project_context')).content[0].text);assert.equal(ctx.instructionsReady,false);assert.equal((await call('task_save',{title:'still blocked'})).isError,true);
    let offset=0,version;while(offset!==null){const part=JSON.parse((await call('file_read',{path:'instructions/long.md',offset,version,maxChars:4000})).content[0].text);assert.match(part.version,/^[a-f0-9]{64}$/);version=part.version;offset=part.nextOffset;}
    assert.equal((await call('file_read',{path:'instructions/long.md',offset:1,version:'wrong'})).isError,true);
    const created=await call('task_save',{title:'allowed'});assert.notEqual(created.isError,true);const task=JSON.parse(created.content[0].text);assert.equal((await call('task_save',{id:task.id,status:'done'})).isError,true);
    s.writeDocument('instructions/new.md','New requirement');assert.equal((await call('checkpoint_save',{summary:'stale',nextStep:'none'})).isError,true);
  }finally{await c.close();}
});

test('file_read uses UTF-16 offsets and preserves UTF-8 across index boundaries',t=>{
  const s=fixture(t),file='files/ranges.log',p=s.resolve(file);
  fs.writeFileSync(p,'');
  assert.equal(s.readChunk(file).nextOffset,null);
  const input='\uFEFF'+'a'.repeat(65532)+'😀\r\nПривет世界😎';
  fs.writeFileSync(p,input);
  const first=s.readChunk(file,0,1);
  assert.equal(first.text,'\uFEFF');
  assert.equal(first.hash,require('node:crypto').createHash('sha256').update(input).digest('hex'));
  assert.equal(first.totalChars,input.length);
  for(const limit of [1,2,3,7,24000]){
    const cursor=s.readChunk(file,0,1);
    let offset=65532,result='';
    while(offset!==null){
      const page=s.readChunk(file,offset,limit,cursor.version);
      assert.ok(page.text.length>0);
      assert.doesNotMatch(page.text,/[\uD800-\uDBFF]$/);
      assert.equal(page.nextOffset,page.truncated?offset+page.text.length:null);
      result+=page.text;
      offset=page.nextOffset;
    }
    assert.equal(result,input.slice(65532));
  }
  assert.equal(s.readChunk(file,input.length).text,'');
  assert.throws(()=>s.readChunk(file,input.length+1),/offset/);
  assert.throws(()=>s.readChunk(file,65534),/offset/);
  assert.throws(()=>s.readChunk('../outside.log'),/вне проекта/);
  assert.throws(()=>s.readChunk(file,1,1,'bad'),/версия/);
  const active=s.readChunk(file,0,1);
  fs.renameSync(p,p+'.old');
  fs.writeFileSync(p,input.replace('a','b'));
  assert.throws(()=>s.readChunk(file,1,1,active.version),/изменился/);
  assert.equal(s.readChunk(file,1,1).text,'b');
});
test('file_read detects changes while reading and discards the incomplete index',t=>{
  const s=fixture(t),file='files/change.log',p=s.resolve(file);
  fs.writeFileSync(p,'initial');
  const read=fs.readSync;
  const spy=t.mock.method(fs,'readSync',function(...args){
    const count=read(...args);
    fs.appendFileSync(p,'!');
    return count;
  },{times:1});
  assert.throws(()=>s.readChunk(file),/изменился/);
  spy.mock.restore();
  assert.equal(s.readChunk(file).text,'initial!');
});
test('file_read measures cold and warm reads on synthetic logs',t=>{
  const s=fixture(t),file='files/long.log',p=s.resolve(file);
  let bytes=0,largest=0;
  const read=fs.readSync;
  t.mock.method(fs,'readSync',function(...args){
    const count=read(...args);
    bytes+=count;
    largest=Math.max(largest,count);
    return count;
  });
  for(const size of [65536,8*1024**2,17*1024**2]){
    fs.writeFileSync(p,Buffer.alloc(size,'2026-12-21 INFO event 12345678\r\n'));
    const measure=(label,fn)=>{
      bytes=largest=0;
      const start=performance.now(),value=fn(),ms=performance.now()-start;
      t.diagnostic(JSON.stringify({size,label,bytes,largest,ms}));
      return value;
    };
    if(size<=16*1024**2){
      for(const offset of [0,8])measure('legacy '+offset,()=>{
        const buf=fs.readFileSync(p);
        bytes=buf.length;
        return [buf.toString('utf8').slice(offset,offset+8),require('node:crypto').createHash('sha256').update(buf).digest('hex')];
      });
    }
    const first=measure('cold',()=>s.readChunk(file,0,8));
    assert.equal(first.totalChars,size);
    assert.ok(bytes===2*size&&largest<=65536);
    const second=measure('warm',()=>s.readChunk(file,first.nextOffset,8,first.version));
    assert.equal(second.hash,first.hash);
    assert.equal(first.text+second.text,'2026-12-21 INFO ');
    assert.ok(bytes===0);
    s.readChunk(file,size,1,first.version);
  }
});

test('file_read avoids source reads for repeated nonzero offsets',t=>{
  const s=fixture(t),file='files/repeat.log',p=s.resolve(file);
  fs.writeFileSync(p,'a'.repeat(65536));
  const read=fs.readSync;
  let bytes=0;
  t.mock.method(fs,'readSync',(...args)=>{
    const count=read(...args);
    bytes+=count;
    return count;
  });
  const first=s.readChunk(file,32768,8);
  bytes=0;
  assert.deepEqual(s.readChunk(file,32768,8,first.version),first);
  assert.ok(bytes===0);
  t.diagnostic(JSON.stringify({offset:32768,bytes}));
});

function freezeStats(t,writer){
  const fixed=fs.fstatSync(writer,{bigint:true});
  for(const name of ['statSync','fstatSync']){
    const original=fs[name];
    t.mock.method(fs,name,(target,options)=>{
      const value=original(target,options);
      return options?.bigint&&value.dev===fixed.dev&&value.ino===fixed.ino?fixed:value;
    });
  }
}
test('file_read rejects a mixed initial hash even when the requested block matches',t=>{
  const s=fixture(t),file='files/mixed.log',p=s.resolve(file);
  fs.writeFileSync(p,'a'.repeat(8192));
  const writer=fs.openSync(p,'r+');
  try{
    freezeStats(t,writer);
    const read=fs.readSync,block=Buffer.alloc(4096,98);
    const spy=t.mock.method(fs,'readSync',(...args)=>{
      const count=read(...args);
      assert.equal(count,4096);
      for(const pos of [0,4096])fs.writeSync(writer,block,0,4096,pos);
      return count;
    },{times:1});
    assert.throws(()=>s.readChunk(file,4096,8),{code:'ESTALE'});
    spy.mock.restore();
    const fresh=s.readChunk(file,4096,8);
    assert.equal(fresh.text,'bbbbbbbb');
    assert.equal(fresh.hash,require('node:crypto').createHash('sha256').update('b'.repeat(8192)).digest('hex'));
  }finally{fs.closeSync(writer);}
});
test('file_read pins verified bytes through hidden writes until restart or EOF',t=>{
  const s=fixture(t),file='files/pinned.log',p=s.resolve(file);
  const input='a'.repeat(12288);
  fs.writeFileSync(p,input);
  const writer=fs.openSync(p,'r+');
  try{
    freezeStats(t,writer);
    const first=s.readChunk(file,0,4096);
    fs.writeSync(writer,Buffer.from('b'),0,1,0);
    fs.writeSync(writer,Buffer.from('я'),0,2,4096);
    const middle=s.readChunk(file,4096,4096,first.version);
    assert.equal(middle.text,input.slice(4096,8192));
    assert.equal(middle.hash,first.hash);
    const last=s.readChunk(file,8192,4096,first.version);
    assert.equal(last.nextOffset,null);
    assert.equal(last.totalChars,input.length);
    assert.equal(last.hash,first.hash);
    assert.throws(()=>s.readChunk(file,12288,1,first.version),{code:'ESTALE'});
    const fresh=s.readChunk(file,0,1);
    assert.equal(fresh.text,'b');
    assert.equal(fresh.totalChars,input.length-1);
    const updated='b'+input.slice(1,4096)+'я'+input.slice(4098);
    assert.equal(fresh.hash,require('node:crypto').createHash('sha256').update(updated).digest('hex'));
    fs.writeSync(writer,Buffer.from('c'),0,1,0);
    const restarted=s.readChunk(file,0,1);
    assert.equal(restarted.text,'c');
    assert.throws(()=>s.readChunk(file,1,1,fresh.version),{code:'ESTALE'});
    assert.equal(s.readChunk(file,updated.length,1,restarted.version).text,'');
    assert.throws(()=>s.readChunk(file,0,1,restarted.version),{code:'ESTALE'});
  }finally{fs.closeSync(writer);}
});
test('file_read expires cursors, limits active snapshots and releases slots at EOF',t=>{
  const s=fixture(t),file='files/ttl.log',p=s.resolve(file);
  fs.writeFileSync(p,'abc');
  let now=Date.now()+600000;
  t.mock.method(Date,'now',()=>now);
  const first=s.readChunk(file,0,1);
  now+=300001;
  assert.throws(()=>s.readChunk(file,1,1,first.version),{code:'ESTALE'});
  const pages=[];
  for(let i=0;i<8;i++){
    const name=file+i;
    fs.writeFileSync(s.resolve(name),'abc');
    pages.push(s.readChunk(name,0,1));
  }
  assert.throws(()=>s.readChunk(file,0,1),/Начните чтение заново/);
  for(const page of pages)s.readChunk(page.path,3,1,page.version);
  const fresh=s.readChunk(file,0,1);
  assert.notEqual(fresh.version,first.version);
  s.readChunk(file,1,2,fresh.version);
});
test('file_read refuses an instruction preview with an obsolete required hash',t=>{
  const s=fixture(t),file='instructions/changed.md';
  fs.writeFileSync(s.resolve(file),'updated');
  const required={files:[{path:file,hash:'obsolete'}],stamp:'old'};
  assert.throws(()=>s.projectContext({},required),{code:'ESTALE'});
});
test('file_read isolates owners and rejects files above the capture budget before reading',t=>{
  const s=fixture(t),file='files/owner.log',p=s.resolve(file);
  fs.writeFileSync(p,'abcdef');
  const first=s.readChunk(file,0,1);
  const other=Object.create(s);
  assert.throws(()=>other.readChunk(file,1,1,first.version),{code:'ESTALE'});
  assert.equal(s.readChunk(file,1,8,first.version).text,'bcdef');
  const stat=fs.statSync;
  t.mock.method(fs,'statSync',(target,opts)=>{
    const value=stat(target,opts);
    if(target===p&&opts?.bigint)value.size=33554433n;
    return value;
  });
  assert.throws(()=>s.readChunk(file,0,1),/32 МиБ/);
});

test('map preview preserves a user cursor and consumes no slot, stale directory frees a slot',t=>{
 const s=fixture(t),map='knowledge/map.md';
 const now=Date.now()+1200000;t.mock.method(Date,'now',()=>now);
 fs.writeFileSync(s.resolve(map),'x'.repeat(6000));
 const page=s.readChunk(map,0,2);
 s.projectContext();
 assert.equal(s.readChunk(map,2,9000,page.version).text.length,5998);
 s.projectContext();
 const pages=[];
 for(let i=0;i<8;i++){
   const name='files/page'+i;fs.writeFileSync(s.resolve(name),'abc');
   pages.push(s.readChunk(name,0,1));
 }
 const first=pages.shift(),p=s.resolve(first.path);
 fs.unlinkSync(p);fs.mkdirSync(p);
 assert.throws(()=>s.readChunk(first.path,1,1,first.version),{code:'ESTALE'});
 pages.push(s.readChunk(map,0,1));
 for(const item of pages)s.readChunk(item.path,1,9000,item.version);
});

for(const mapped of [false,true])for(const alias of [true,false])test('denied path releases exactly the matching cursor without dereferencing, mapped='+mapped+' alias='+alias,t=>{
 const base=fixture(t),staging=path.join(base.root,'.history/workspaces/demo/s');
 if(mapped)fs.mkdirSync(path.join(staging,'files'),{recursive:true});
 const s=mapped?require('../lib/workspaces.cjs').mapStore(base,{path:staging,paths:['files']}):base,files=Array.from({length:9},(_,i)=>'files/blocked-'+i);
 for(const p of files)fs.writeFileSync(s.resolve(p),'abcdef');
 const active=files.slice(0,8).map(p=>s.readChunk(p,0,1));
 const resolve=s.resolve.bind(s);
 if(alias)files[0]='files/./blocked-0';
 s.resolve=p=>{if(p===files[0])throw Error('access denied');return resolve(p);};
 assert.throws(()=>s.readChunk(files[0],1,1,active[1].version),/denied/);
 assert.throws(()=>s.readChunk(files[8],0,1),{code:'ESTALE'});
 assert.throws(()=>s.readChunk(files[0],1,1,active[0].version),/denied/);
 const ninth=s.readChunk(files[8],0,1);assert.equal(ninth.text,'a');
 assert.equal(s.readChunk(files[8],1,8,ninth.version).text,'bcdef');
 for(let i=1;i<8;i++)assert.equal(s.readChunk(files[i],1,8,active[i].version).text,'bcdef');
});

for(const reverse of [true,false])test('mapped and history paths release one denied cursor, reverse='+reverse,t=>{
 const base=fixture(t),prefix='.history/workspaces/demo/s/',staging=path.resolve(base.root,prefix);
 fs.mkdirSync(path.join(staging,'files'),{recursive:true});
 const s=require('../lib/workspaces.cjs').mapStore(base,{path:staging,paths:['files']});
 const files=Array.from({length:9},(_,i)=>'files/blocked-'+i);
 for(const p of files)fs.writeFileSync(s.resolve(p),'abcdef');
 const active=files.slice(0,8).map((p,i)=>s.readChunk(reverse&&!i?prefix+p:p,0,1));
 const other=(reverse?'':prefix)+files[0];
 assert.equal(s.readChunk(other,1,1,active[0].version).text,'b');
 const resolve=s.resolve.bind(s);
 s.resolve=p=>{if(p===other||p==='./'+files[0])throw Error('access denied');return resolve(p);};
 assert.throws(()=>s.readChunk('./'+files[0],1,1,active[0].version),/denied/);
 assert.throws(()=>s.readChunk(files[8],0,1),{code:'ESTALE'});
 assert.throws(()=>s.readChunk(other,1,1,active[0].version),/denied/);
 const ninth=s.readChunk(files[8],0,1);
 assert.equal(s.readChunk(files[8],1,8,ninth.version).text,'bcdef');
 for(let i=1;i<8;i++)assert.equal(s.readChunk(files[i],1,8,active[i].version).text,'bcdef');
});
test('MCP first catalog precedes grant, cached names work in same session and revoke denies calls',async t=>{
 const base=path.resolve(__dirname,'../.work');fs.mkdirSync(base,{recursive:true});
 const dir=fs.mkdtempSync(path.join(base,'source-context-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const s=new Store(dir);s.create('Source context');
 const http=require('node:http'),{randomUUID}=require('node:crypto');
 const {EXACT_PATHS}=require('../lib/readonly-source-paths.cjs');
 const token='c'.repeat(64),sourceId=randomUUID();let enabled=false,calls=0;
 const source={sourceId,revision:1,paths:[...EXACT_PATHS],maxBytes:1048576,method:'source_read'};
 // This fake server tests only MCP presentation, not host auth or native safety.
 const server=http.createServer(async(req,res)=>{
  let raw='';for await(const chunk of req)raw+=chunk;
  const data=JSON.parse(raw);
  if(data.action==='sourceList'){
   calls++;assert.equal(req.headers['x-project-desk-source'],token);assert.deepEqual(data.args,{});
   assert.equal(data.root,s.root);
   if(data.catalog===true){res.end(JSON.stringify({ok:true,value:{methods:['source_list','source_read']}}));return;}
   res.end(JSON.stringify(enabled?{ok:true,value:{sources:[source]}}:{ok:false,error:'SOURCE_REVOKED'}));return;
  }
  res.end(JSON.stringify({ok:true,value:{}}));
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const {Client}=require('@modelcontextprotocol/sdk/client/index.js'),{StdioClientTransport}=require('@modelcontextprotocol/sdk/client/stdio.js');
 const client=new Client({name:'source-context',version:'1'});
 await client.connect(new StdioClientTransport({command:process.execPath,args:[path.join(__dirname,'../mcp.cjs'),s.root],
  env:{...process.env,PROJECT_DESK_WORKTREE:'',PROJECT_DESK_TASK_ID:'',PROJECT_DESK_GLOBAL_ROOT:'',PROJECT_DESK_ROLE:'worker',PROJECT_DESK_SOURCE_TOKEN:token,PROJECT_DESK_SOURCE_ADMIN_TOKEN:'',
   PROJECT_DESK_BRIDGE:'http://127.0.0.1:'+server.address().port+'/build',PROJECT_DESK_BRIDGE_TOKEN:'fixture',PROJECT_DESK_SESSION:s.root}}));
 try {
  const context=()=>client.callTool({name:'project_context',arguments:{}}).then(r=>JSON.parse(r.content[0].text));
  // This same SDK client intentionally retains its FIRST catalog.
  const firstTools=(await client.listTools()).tools;
  const cached=firstTools.map(t=>t.name);
  assert.ok(!JSON.stringify(firstTools).includes(sourceId));
  assert.ok(!JSON.stringify(firstTools).includes(EXACT_PATHS[0]));
  assert.ok(cached.includes('source_read'));assert.ok(cached.includes('source_list'));
  assert.ok(!cached.includes('source_configure'));assert.deepEqual((await context()).sources,[]);
  assert.equal((await client.callTool({name:'source_list',arguments:{}})).isError,true);
  enabled=true; // simulated admin configure; real host temporal test lives in bridge suite
  assert.deepEqual((await context()).sources,[source]);
  assert.notEqual((await client.callTool({name:'source_list',arguments:{}})).isError,true);
  enabled=false;assert.deepEqual((await context()).sources,[]);
  assert.equal((await client.callTool({name:'source_list',arguments:{}})).isError,true);
  const names=(await client.listTools()).tools.map(t=>t.name);
  assert.ok(names.includes('source_read'));assert.ok(names.includes('source_list'));
  assert.ok(calls>=7);
 }finally{await client.close();}
});

for(const [mode,title] of [
 ['SDK','Windows SDK first catalog, denied, configure, native read, revoke and denied in one session'],
 ['revoke','Windows SDK revoke interrupts a pending real helper read before delivery'],
 ['stop','Windows SDK stop interrupts a pending real helper read before delivery'],
])test(title,{
 skip:process.platform!=='win32'||process.env.PD_NATIVE_READER_TESTS!=='1',timeout:60000
},async t=>{
 const {randomUUID,createHash}=require('node:crypto'),{createRequire}=require('node:module');
 const {compileFunction}=require('node:vm');
 const {Client}=require('@modelcontextprotocol/sdk/client/index.js');
 const {StdioClientTransport}=require('@modelcontextprotocol/sdk/client/stdio.js');
 const H=require('../lib/readonly-source-host.cjs');
 const {EXACT_PATHS}=require('../lib/readonly-source-paths.cjs');
 const root=path.resolve(__dirname,'..'),parent=path.join(root,'.work/work17-readonly-source/runs');
 fs.mkdirSync(parent,{recursive:true});
 const dir=fs.realpathSync.native(fs.mkdtempSync(path.join(parent,'sdk-')));
 const worker=new Store(path.join(dir,'worker')),admin=new Store(path.join(dir,'admin'));
 worker.create('Fixture worker');admin.create('Fixture coordinator');
 fs.mkdirSync(path.join(dir,'profile'));
 const disk=H.createDiskStorage(path.join(dir,'profile'),()=>[worker.root,admin.root]);
 const sentinel=Buffer.from('\ufeffisolated SDK sentinel\r\n'),relative=EXACT_PATHS[0];
 const base=path.join(dir,'source'),file=path.join(base,relative);
 fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,sentinel);
 const sha=b=>createHash('sha256').update(b).digest('hex');
 const helper=path.join(root,'.work/work17-readonly-source/build/Release/readonly-source.exe');
 const digest=sha(fs.readFileSync(helper));
 // Standalone H only. Bind the production reader to the measured executable
 // in this isolated module, leaving the installed M0 gate untouched.
 const wrapper=path.join(root,'lib/readonly-source-reader.cjs');
 const source=fs.readFileSync(wrapper,'utf8')
  .replace(/^const HELPER = .*;$/m,'const HELPER = fixturePath;')
  .replace('      verifyInstallation(),','      verifyFixture(read,signal),');
 let hold=false,notify,child,readSignal,closed=false,atClose,killed=false,abortedAtKill=false;
 let bytes=0,abnormal=false,settled=false,acted=false;
 const ready=new Promise(resolve=>{notify=resolve;});
 function verifyFixture(read,signal){
  assert.equal(sha(fs.readFileSync(helper)),digest);
  if(read&&hold)readSignal=signal;
 }
 function launch(file,args,options){
  assert.equal(file,helper);
  const proc=require('node:child_process').spawn(file,args,options);
  if(!hold)return proc;
  child=proc;
  const kill=proc.kill.bind(proc);
  proc.kill=(...args)=>{
   abortedAtKill=acted&&readSignal.aborted&&!closed&&host.usage().reads===1;
   killed=kill(...args);return killed;
  };
  proc.stdout.on('data',chunk=>{bytes+=chunk.length;});
  proc.once('close',(code,signal)=>{
   closed=true;atClose=host.usage().reads;abnormal=!!signal||code!==0;
  });
  // PDR1 requires EOF after the six lines. Flush the complete READ to the
  // real pipe but withhold EOF so H cannot finish before revoke or stop.
  proc.stdin.end=data=>{
   proc.once('spawn',()=>proc.stdin.write(data,error=>notify({data,error})));
   return proc.stdin;
  };
  return proc;
 }
 const local=createRequire(wrapper),fixtureModule={exports:{}};
 compileFunction(source,['require','module','__dirname','fixturePath','verifyFixture'])(
  name=>name==='node:child_process'?{spawn:launch}:local(name),
  fixtureModule,path.dirname(wrapper),helper,verifyFixture);
 const current={open:true,connected:true,busy:true};
 const state={...current,agent:{},role:'worker',root:worker.root,authority:'implementation',
  projectId:H.APPROVED.recipientProjectId,workerId:randomUUID(),attemptId:randomUUID(),taskId:randomUUID(),
  assignmentStatus:'running',taskStatus:'active',workActive:true,planIdentity:'sdk-fixture'};
 const control={...current,agent:{},role:'coordinator',root:admin.root,projectId:randomUUID()};
 const session=worker.root+'::worker:'+state.workerId;
 const sessions=new Map([[session,state],[admin.root,control]]);
 const basePath=base.replaceAll('\\','/');
 const host=H.createHost({storage:disk.registry,auditStorage:disk.audit,inspectSession:key=>sessions.get(key),
  resolveAssignment:()=>state,approve:r=>(r.basePath||r.canonicalBase)===basePath,
  reader:fixtureModule.exports});
 const clients=[];
 let server;
 t.after(async()=>{
  for(const client of clients)await client.close();
  if(server)await new Promise(resolve=>server.close(resolve));
  host.invalidate(state.agent);host.invalidate(control.agent);disk.close();fs.rmSync(dir,{recursive:true,force:true});
 });
 // Load startBridge verbatim without Electron startup or access to a user's profile.
 const engine=path.join(root,'engine.cjs'),code=fs.readFileSync(engine,'utf8');
 const start=code.indexOf('async function startBridge(){'),end=code.indexOf('\n}',start);
 assert.ok(start>=0&&end>start);
 const bridgeToken=randomUUID();
 const deps={require:createRequire(engine),http:require('node:http'),bridgeToken,sourceAPI:H,sources:()=>host,
  agents:new Map([...sessions].map(([key,s])=>[key,s.agent])),
  store:key=>{if(key===worker.root)return worker;assert.equal(key,admin.root);return admin;},documentaryWorker:()=>false,
  sessionInfo:key=>sessions.get(key),pipelineAction:()=>({}),settings:{projects:[]},codebases:{context:()=>({})}};
 server=await compileFunction('let bridge,bridgePort;\n'+code.slice(start,end+2)+
  '\nreturn startBridge().then(()=>bridge);',Object.keys(deps))(...Object.values(deps));
 async function connect(key){
  const s=sessions.get(key),client=new Client({name:'fixture-'+s.role,version:'1'});
  clients.push(client);
  await client.connect(new StdioClientTransport({command:process.execPath,args:[path.join(root,'mcp.cjs'),s.root],
   env:{ELECTRON_RUN_AS_NODE:'1',PROJECT_DESK_ROLE:s.role,PROJECT_DESK_SESSION:key,...host.attach(key,s.agent),
    PROJECT_DESK_BRIDGE_TOKEN:bridgeToken,PROJECT_DESK_BRIDGE:'http://127.0.0.1:'+server.address().port+'/build'}}));
  return (name,args={})=>client.callTool({name,arguments:args});
 }
 async function ok(response){
  const r=await response;assert.notEqual(r.isError,true,r.content[0].text);return JSON.parse(r.content[0].text);
 }
 async function denied(response,code){
  const r=await response;assert.equal(r.isError,true);assert.equal(r.content[0].text,code);
 }
 const call=await connect(session),first=(await clients[0].listTools()).tools.map(x=>x.name);
 assert.ok(first.includes('source_list')&&first.includes('source_read')&&!first.includes('source_configure'));
 await denied(call('source_list'),'ACCESS_DENIED');
 await denied(call('source_read',{sourceId:randomUUID(),path:relative}),'ACCESS_DENIED');
 const configure=await connect(admin.root);
 await ok(configure('project_context'));
 const grant=await ok(configure('source_configure',{recipientProjectId:state.projectId,workerId:state.workerId,
  taskId:state.taskId,paths:[...EXACT_PATHS],basePath,expectedRevision:0,
  approval:{projectId:control.projectId,workId:randomUUID(),specHash:sha('spec'),planHash:sha('plan')}}));
 const {sourceId,revision}=grant;
 assert.equal((await ok(call('source_list'))).sources[0].sourceId,sourceId);
 const read=()=>call('source_read',{sourceId,path:relative});
 const result=await ok(read());
 assert.equal(result.workerId,state.workerId);assert.equal(result.sourceId,sourceId);
 assert.equal(result.content,sentinel.toString('base64'));assert.equal(result.sha256,sha(sentinel));
 if(mode==='SDK'){
  assert.equal((await ok(configure('source_revoke',{sourceId,expectedRevision:revision}))).enabled,false);
  await denied(read(),'SOURCE_REVOKED');await denied(call('source_list'),'SOURCE_REVOKED');
 }else{
  hold=true;
  const response=read().then(value=>{settled=true;return {value,afterClose:closed};});
  const sent=await Promise.race([ready,response.then(()=>{throw Error('READ settled before H was ready');})]);
  assert.ifError(sent.error);
  assert.deepEqual(sent.data.split('\n').slice(0,2),['PDR1','READ']);
  assert.ok(child.pid>0&&child.exitCode===null&&child.signalCode===null&&!child.stdin.writableEnded);
  assert.ok(!readSignal.aborted&&!settled&&!closed&&!child.killed);
  assert.equal(host.usage().reads,1);
  acted=true;
  if(mode==='stop')state.stopRequested=true;
  else assert.equal((await ok(configure('source_revoke',{sourceId,expectedRevision:revision}))).enabled,false);
  const {value,afterClose}=await response;
  assert.ok(afterClose&&abnormal&&abortedAtKill&&killed);
  assert.equal(atClose,1);assert.equal(host.usage().reads,0);
  assert.equal(bytes,0);
  assert.deepEqual(value,{isError:true,content:[{type:'text',text:'SOURCE_REVOKED'}]});
 }
 assert.equal(sha(fs.readFileSync(helper)),digest);
 t.diagnostic('W17 '+mode+' '+digest);
});
