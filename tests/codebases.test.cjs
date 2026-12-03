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
