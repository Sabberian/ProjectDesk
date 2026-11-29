const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Store}=require('../lib/store.cjs'),{SearchService}=require('../lib/search-service.cjs');
function fixture(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'desk-search-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:3,retryDelay:30}));const s=new Store(root);s.create('Search');return s;}
test('disk index survives worker restart, refreshes external edits and removes deleted files',async t=>{
  const s=fixture(t),service=new SearchService();t.after(()=>service.close());s.writeDocument('notes/one.md','uniquephrase');
  const cold=await service.run(s.root,'uniquephrase');assert.equal(cold.total,1);assert.ok(cold.index.read>0);assert.ok(fs.existsSync(s.resolve('.cache/search-v1.json')));
  const warm=await service.run(s.root,'uniquephrase');assert.equal(warm.index.read,0);assert.ok(warm.index.reused>0);
  fs.writeFileSync(s.resolve('notes/one.md'),'anotherphrase');const edited=await service.run(s.root,'uniquephrase');assert.equal(edited.total,0);assert.equal(edited.index.read,1);
  fs.unlinkSync(s.resolve('notes/one.md'));assert.equal((await service.run(s.root,'anotherphrase')).total,0);
});
test('corrupted or foreign disk index is rebuilt without losing project data',async t=>{
  const s=fixture(t),service=new SearchService();t.after(()=>service.close());s.writeDocument('notes/one.md','source-evidence');await service.run(s.root,'source-evidence');
  fs.writeFileSync(s.resolve('.cache/search-v1.json'),'invalid');let r=await service.run(s.root,'source-evidence');assert.equal(r.total,1);assert.equal(r.index.rebuilt,true);assert.ok(r.index.warning);
  const envelope=JSON.parse(fs.readFileSync(s.resolve('.cache/search-v1.json'),'utf8')),data=JSON.parse(envelope.payload);data.projectId='foreign';envelope.payload=JSON.stringify(data);envelope.checksum=require('node:crypto').createHash('sha256').update(envelope.payload).digest('hex');fs.writeFileSync(s.resolve('.cache/search-v1.json'),JSON.stringify(envelope));
  r=await service.run(s.root,'source-evidence');assert.equal(r.index.rebuilt,true);assert.equal(r.total,1);assert.equal(s.text('notes/one.md'),'source-evidence');
});
test('bad task records produce visible partial results instead of breaking the search',t=>{
  const s=fixture(t);s.writeDocument('notes/good.md','needle');fs.writeFileSync(s.resolve('tasks/broken.json'),'bad json');const r=s.search('needle');assert.equal(r.total,1);assert.equal(r.skipped,1);assert.equal(r.truncated,true);assert.equal(r.issues[0].path,'tasks/broken.json');
});
test('manual rebuild rereads files and cancelling a worker releases the service',async t=>{
  const s=fixture(t),service=new SearchService();t.after(()=>service.close());s.writeDocument('notes/test.md','needle');await service.run(s.root,'needle');const rebuilt=await service.run(s.root,'needle',true);assert.equal(rebuilt.index.rebuilt,true);assert.ok(rebuilt.index.read>0);
  const rejected=assert.rejects(service.run(s.root,'needle'),/отменён/);service.close();await rejected;assert.equal(service.jobs.size,0);assert.equal((await service.run(s.root,'needle')).total,1);
});
test('failed index persistence does not discard matching source text',t=>{
  const s=fixture(t);s.writeDocument('notes/test.md','needle');fs.writeFileSync(s.resolve('.cache'),'not a directory');const r=s.search('needle');assert.equal(r.total,1);assert.equal(r.index.persisted,false);assert.ok(r.index.warning);
});
