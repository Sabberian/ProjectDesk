const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {Store}=require('../lib/store.cjs'),shared=require('../lib/shared-context.cjs');
test('linked projects receive current bounded references; cycles and foreign roots fail',t=>{
 const base=path.resolve(__dirname,'../.work');fs.mkdirSync(base,{recursive:true});const root=fs.mkdtempSync(path.join(base,'shared-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const a=new Store(path.join(root,'framework')),b=new Store(path.join(root,'feature'));a.create('Framework');b.create('Feature');
 const projects=[a.project(),b.project()],stores=new Map([[a.root,a],[b.root,b]]);
 const links=shared.configure(b.root,a.root,{},projects);a.writeDocument('knowledge/framework.md','Framework contract '.repeat(400));
 const first=shared.read(b.root,links,projects,r=>stores.get(r));assert.equal(first.sources.length,1);assert.ok(first.sources[0].documents[0].truncated);assert.ok(first.sources[0].documents[0].text.length<=3000);
 a.writeDocument('knowledge/framework.md','Changed contract');const next=shared.read(b.root,links,projects,r=>stores.get(r));assert.notEqual(first.version,next.version);
 assert.throws(()=>shared.configure(a.root,b.root,links,projects),/Цикл/);assert.throws(()=>shared.configure(b.root,'foreign',links,projects),/недоступен/);
 assert.equal(shared.read(b.root,{},projects,r=>stores.get(r)).sources.length,0);
});
