const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {Store}=require('../lib/store.cjs'),{Codebases}=require('../lib/codebases.cjs'),git=require('../lib/codebase-git.cjs');
function fixture(t){const base=path.resolve(__dirname,'../.work');fs.mkdirSync(base,{recursive:true});const folder=fs.mkdtempSync(path.join(base,'codebases-'));t.after(()=>fs.rmSync(folder,{recursive:true,force:true}));const repo=path.join(folder,'repo');fs.mkdirSync(repo);git.git(repo,['init','-b','main']);fs.writeFileSync(path.join(repo,'main.txt'),'base\n');git.git(repo,['add','.']);git.git(repo,['commit','-m','baseline']);const a=new Store(path.join(folder,'a')),b=new Store(path.join(folder,'b'));a.create('A');b.create('B');const stores=new Map([[a.root,a],[b.root,b]]);return {folder,repo,a,b,manager:new Codebases({store:r=>stores.get(r)}),stores};}
const sha=bytes=>require('node:crypto').createHash('sha256').update(bytes).digest('hex');
test('shared repository preserves isolated edits, reviews and stale proposals',{skip:process.platform!=='win32'},async t=>{
 const {repo,a,b,manager}=fixture(t);await manager.attach(a.root,repo);await manager.attach(b.root,repo);assert.equal(manager.state(a.root).id,manager.state(b.root).id);
 const af=a.resolve('files/codebase/main.txt'),bf=b.resolve('files/codebase/main.txt');fs.writeFileSync(af,'A\n');assert.equal(fs.readFileSync(bf,'utf8'),'base\n');
 await assert.rejects(manager.propose(a.root,'workA',[{path:'main.txt',sha256:sha('wrong')}]),/изменён/);
 const p=await manager.propose(a.root,'workA',[{path:'main.txt',sha256:sha('A\n')}]);assert.equal(fs.readFileSync(path.join(repo,'main.txt'),'utf8'),'base\n');
 assert.equal((await manager.propose(a.root,'workA',[{path:'main.txt',sha256:sha('A\n')}])).id,p.id);
 await assert.rejects(manager.integrate(a.root,p.id,()=>{throw Error('review missing');}),/review missing/);
 await manager.integrate(a.root,p.id,id=>assert.equal(id,'workA'));assert.equal(fs.readFileSync(path.join(repo,'main.txt'),'utf8'),'A\n');assert.equal(manager.state(b.root,{inspect:true}).stale,true);
 fs.writeFileSync(bf,'B\n');await assert.rejects(manager.propose(b.root,'workB',[{path:'main.txt',sha256:sha('B\n')}]),/база изменилась/);await assert.rejects(manager.sync(b.root),/Конфликт/);assert.equal(fs.readFileSync(bf,'utf8'),'B\n');
 fs.writeFileSync(bf,'base\n');fs.writeFileSync(b.resolve('files/codebase/local.txt'),'local');await manager.sync(b.root);assert.equal(fs.readFileSync(bf,'utf8'),'A\n');assert.equal(fs.readFileSync(b.resolve('files/codebase/local.txt'),'utf8'),'local');assert.equal(manager.state(b.root,{inspect:true}).stale,false);
 await manager.sync(a.root);assert.equal(manager.state(a.root,{inspect:true}).stale,false);
 const record=manager.read(a.root);record.projectRoot='other';manager.save(a.root,record);assert.equal(manager.state(a.root).detached,true);await assert.rejects(manager.sync(a.root),/Восстановленная/);
});
test('a completed Git integration is reconciled after metadata persistence fails',{skip:process.platform!=='win32'},async t=>{
 const {repo,a,manager}=fixture(t);await manager.attach(a.root,repo);fs.writeFileSync(a.resolve('files/codebase/main.txt'),'result');const proposal=await manager.propose(a.root,'work',[{path:'main.txt',sha256:sha('result')}]);
 const save=manager.save.bind(manager);let fail=true;t.mock.method(manager,'save',(...args)=>{if(fail){fail=false;throw Error('disk metadata failure');}return save(...args);});
 await assert.rejects(manager.integrate(a.root,proposal.id,()=>{}),/metadata failure/);assert.equal(git.identify(repo).head,proposal.commit);
 const reconciled=await manager.integrate(a.root,proposal.id,()=>assert.fail('Must not execute an already integrated proposal again'));assert.equal(reconciled.status,'integrated');assert.equal(reconciled.reconciled,true);
});
test('dirty shared tree and replaced proposal branch block integration',{skip:process.platform!=='win32'},async t=>{
 const {repo,a,manager}=fixture(t);await manager.attach(a.root,repo);fs.writeFileSync(a.resolve('files/codebase/main.txt'),'new');const p=await manager.propose(a.root,'work',[{path:'main.txt',sha256:sha('new')}]);
 fs.writeFileSync(path.join(repo,'extra.txt'),'unsaved');await assert.rejects(manager.integrate(a.root,p.id,()=>{}),/незакоммиченные/);assert.equal(fs.readFileSync(path.join(repo,'extra.txt'),'utf8'),'unsaved');fs.unlinkSync(path.join(repo,'extra.txt'));
 git.git(repo,['update-ref',p.ref,p.base]);await assert.rejects(manager.integrate(a.root,p.id,()=>{}),/Ветка предложения/);assert.equal(fs.readFileSync(path.join(repo,'main.txt'),'utf8'),'base\n');
});
test('streamed import rejects filters and symlinks before publication',{skip:process.platform!=='win32'},async t=>{
 const {repo,a,manager}=fixture(t);fs.writeFileSync(path.join(repo,'.gitattributes'),'*.bin filter=lfs\n');git.git(repo,['add','.']);git.git(repo,['commit','-m','filter']);await assert.rejects(manager.attach(a.root,repo),/фильтры/);assert.equal(fs.existsSync(a.resolve('files/codebase')),false);
 git.git(repo,['config','filter.custom.clean','dangerous-command']);assert.throws(()=>git.identify(repo),/фильтрами/);
 assert.throws(()=>git.filePath('../escape'));assert.throws(()=>git.filePath('.git/config'));assert.throws(()=>git.filePath('aux.txt'));
});
test('repository lock excludes another owner and releases after errors',{skip:process.platform!=='win32'},async t=>{
 const {repo}=fixture(t),{withRepositoryLock}=require('../lib/repository-lock.cjs'),common=git.identify(repo).commonDir;
 await withRepositoryLock(common,async()=>{await assert.rejects(withRepositoryLock(common,()=>assert.fail('second owner')),/занята/);});
 await assert.rejects(withRepositoryLock(common,()=>{throw Error('operation failed');}),/operation failed/);await withRepositoryLock(common,check=>check());
});
test('framework references are bounded and identify changed source text',{skip:process.platform!=='win32'},async t=>{
 const {repo,a,manager}=fixture(t);fs.writeFileSync(path.join(repo,'AGENTS.md'),'Instruction '.repeat(1000));git.git(repo,['add','.']);git.git(repo,['commit','-m','instructions']);await manager.attach(a.root,repo);
 const first=manager.context(a.root);assert.equal(first.documents[0].truncated,true);assert.equal(first.documents[0].text.length,3000);fs.writeFileSync(a.resolve('files/codebase/AGENTS.md'),'new');assert.notEqual(manager.context(a.root).documents[0].sha256,first.documents[0].sha256);
});
test('interrupted mirror swaps restore the old files without losing the staged version',{skip:process.platform!=='win32'},async t=>{
 const {a,repo,manager}=fixture(t),{manifest,signature}=require('../lib/codebases.cjs'),{randomUUID}=require('node:crypto');await manager.attach(a.root,repo);const data=manager.read(a.root),folder=a.resolve('files/codebase'),id=randomUUID(),stageRelative='.history/codebases/'+id,previousRelative='.history/codebases/previous-'+id,stage=a.resolve(stageRelative),previous=a.resolve(previousRelative);fs.mkdirSync(stage,{recursive:true});fs.writeFileSync(path.join(stage,'main.txt'),'next');const before=signature(manifest(folder)),after=signature(manifest(stage));
 fs.writeFileSync(manager.journal(a.root),JSON.stringify({id,kind:'sync',stage:stageRelative,previous:previousRelative,before,after,next:{...data,transitionId:id}}));fs.renameSync(folder,previous);fs.renameSync(stage,folder);
 const restarted=new Codebases({store:()=>a});assert.equal(restarted.blocked(a.root),true);assert.equal(restarted.state(a.root).base,data.repo.head);assert.equal(fs.readFileSync(path.join(folder,'main.txt'),'utf8'),'base\n');assert.equal(fs.readFileSync(path.join(stage,'main.txt'),'utf8'),'next');assert.equal(fs.existsSync(restarted.journal(a.root)),false);assert.equal(restarted.blocked(a.root),false);
});
test('background repository operations keep service callbacks and acceptance in the owner thread',{skip:process.platform!=='win32'},async t=>{
 const {repo,a,stores}=fixture(t),{CodebaseService}=require('../lib/codebase-service.cjs');const service=new CodebaseService({store:root=>stores.get(root)});t.after(()=>service.close());const attaching=service.attach(a.root,repo);assert.equal(service.pending.has(a.root),true);await attaching;assert.equal(service.pending.size,0);
 fs.writeFileSync(a.resolve('files/codebase/main.txt'),'background result');const proposal=await service.propose(a.root,'background-work',[{path:'main.txt',sha256:sha('background result')}]);let checked=0;await service.integrate(a.root,proposal.id,workId=>{assert.equal(workId,'background-work');assert.equal(service.pending.has(a.root),true);checked++;});assert.equal(checked,1);assert.equal(fs.readFileSync(path.join(repo,'main.txt'),'utf8'),'background result');assert.equal((await service.state(a.root,{inspect:true})).stale,true);await service.sync(a.root);assert.equal((await service.context(a.root)).stale,false);
});

test('release metadata diagnoses the actual pinned base and catches damaged runtime inputs',t=>{
 const {folder,a}=fixture(t),base=require('../lib/release-base.cjs');
 const runtime=path.join(folder,'runtime'),pack={name:'project-desk',version:'3.0.60'};
 const revision='a'.repeat(40);
 fs.mkdirSync(runtime);fs.mkdirSync(a.resolve('files/codebase'),{recursive:true});
 for(const name of ['package.json','engine.cjs','mcp.cjs','desktop.cjs','lib/store.cjs','lib/orchestrator.cjs','lib/builds.cjs','ui/app.js']){
   fs.mkdirSync(path.dirname(path.join(runtime,name)),{recursive:true});
   fs.writeFileSync(path.join(runtime,name),JSON.stringify(pack));
 }
 fs.writeFileSync(a.resolve('files/codebase/package.json'),JSON.stringify(pack));
 const manifest=base.create(runtime,revision);
 fs.writeFileSync(path.join(runtime,'release-base.json'),JSON.stringify(manifest));
 const data={repo:{head:revision},files:manifest.files},view=()=>base.assess(a,data,()=>base.installed(runtime));
 assert.equal(view().status,'matched');
 data.repo.head='b'.repeat(40);assert.equal(view().status,'different');
 assert.throws(()=>base.check(a,data,['files/codebase/lib/a.cjs'],()=>base.installed(runtime)),/Выберите чистую копию/);
 base.check(a,data,['files/codebase-not-a-match']);
 fs.writeFileSync(path.join(runtime,'engine.cjs'),'changed');assert.equal(view().status,'unknown');
});
test('switch repositories only at the release commit, retaining previous mirror and task history', {skip:process.platform!=='win32'},async t=>{
 const {folder,a,repo,manager}=fixture(t),other=path.join(folder,'other');
 await manager.attach(a.root,repo);const prev=manager.state(a.root).base;
 const task=a.saveTask({title:'History',execution:{writePaths:['files/codebase/main.txt']}});fs.mkdirSync(other);git.git(other,['init','-b','main']);
 fs.writeFileSync(path.join(other,'main.txt'),'next\n');git.git(other,['add','.']);git.git(other,['commit','-m','next']);
 const revision=git.identify(other).head;
 await assert.rejects(manager.sync(a.root,other),/точным коммитом/);
 t.mock.method(require('../lib/release-base.cjs'),'assess',()=>({revision}));
 const file=a.resolve('files/codebase/main.txt'),old=fs.readFileSync(file);
 fs.writeFileSync(file,'edited');await assert.rejects(manager.sync(a.root,other),/изменена/);
 assert.equal(fs.readFileSync(file,'utf8'),'edited');fs.writeFileSync(file,old);
 await manager.sync(a.root,other);
 assert.equal(manager.state(a.root).base,revision);assert.equal(manager.read(a.root).previousBases[0].head,prev);
 assert.equal(a.task(task.id).title,'History');
 const data=manager.read(a.root),summary=manager.state(a.root,{inspect:true}).releasePlan;
 assert.equal(summary.affected,1);assert.equal(summary.steps[0].taskId,task.id);
 const scope=['files/codebase/main.txt'],goal={baseline:[{path:scope[0],hash:sha(old)}]};
 const {assertBaseline}=require('../lib/release-base.cjs');
 assert.throws(()=>assertBaseline(data,goal,scope),/прежней базе/);
 assertBaseline(data,goal,['files/codebase/other.txt']);
 goal.baseline[0].hash=data.files[0].sha256;assertBaseline(data,goal,scope);
 assert.ok(fs.readdirSync(a.resolve('.history/codebases')).some(x=>x.startsWith('previous-')));
});

test('two projects deliver disjoint proposals from one base through the repository queue',{skip:process.platform!=='win32'},async t=>{
 const {repo,a,b,manager}=fixture(t);
 await manager.attach(a.root,repo);await manager.attach(b.root,repo);
 const proposals=[];
 for(const [s,name] of [[a,'one.txt'],[b,'two.txt']]){
  fs.writeFileSync(s.resolve('files/codebase/'+name),name);
  proposals.push(await manager.propose(s.root,name,[{path:name,sha256:sha(name)}]));
 }
 assert.equal(proposals[0].base,proposals[1].base);
 const results=await Promise.all([a,b].map((s,i)=>manager.integrate(s.root,proposals[i].id,()=>{})));
 for(const name of ['one.txt','two.txt'])assert.equal(fs.readFileSync(path.join(repo,name),'utf8'),name);
 const transfers=results.filter(p=>p.transfer);
 assert.equal(transfers.length,1);assert.equal(transfers[0].transfer.requiresCombinedTest,true);
 assert.equal(git.identify(repo).head,transfers[0].transfer.commit);
 assert.equal(git.git(repo,['status','--porcelain']),'');
});
test('recheck rejects changed file and preserves dirty checkout',{skip:process.platform!=='win32'},async t=>{
 const {repo,a,manager}=fixture(t);await manager.attach(a.root,repo);
 fs.writeFileSync(a.resolve('files/codebase/main.txt'),'mine');
 const p=await manager.propose(a.root,'work',[{path:'main.txt',sha256:sha('mine')}]);
 fs.writeFileSync(path.join(repo,'main.txt'),'theirs');
 git.git(repo,['commit','-am','other']);
 await assert.rejects(manager.integrate(a.root,p.id,()=>{}),/Конфликт: main.txt/);
 assert.equal(fs.readFileSync(path.join(repo,'main.txt'),'utf8'),'theirs');
});
