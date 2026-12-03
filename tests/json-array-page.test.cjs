const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {page}=require('../lib/json-array-page.cjs');
function fixture(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'desk-array-page-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return path.join(root,'messages.json');}
test('archive pages preserve Unicode, nested content, escaped delimiters and long messages across chunks',t=>{
 const file=fixture(t),messages=Array.from({length:85},(_,i)=>({id:String(i),role:'assistant',text:i===39?'Юникод 😀 \\" [ {} ] '.repeat(5000):'message '+i,extra:{list:[1,{},']']}}));
 fs.writeFileSync(file,JSON.stringify(messages,null,2));const original=fs.readFileSync(file);
 assert.deepEqual(page(file),{messages:messages.slice(0,40),total:85,next:40});
 assert.deepEqual(page(file,40),{messages:messages.slice(40,80),total:85,next:80});assert.deepEqual(page(file,80),{messages:messages.slice(80),total:85,next:null});assert.deepEqual(fs.readFileSync(file),original);
 let readBytes=0;const read=fs.readSync;t.mock.method(fs,'readSync',(...args)=>{const count=read(...args);readBytes+=count;return count;});
 assert.deepEqual(page(file,80).messages,messages.slice(80));assert.ok(readBytes<10000,'warm page must not scan or parse the full archive');
});
test('archive index refreshes after source replacement and regenerates an invalid header',t=>{
 const file=fixture(t);fs.writeFileSync(file,'[{"text":"first"}]');assert.equal(page(file).messages[0].text,'first');
 const replacement=file+'.new';fs.writeFileSync(replacement,'[{"text":"second"},{"text":"third"}]');fs.renameSync(replacement,file);assert.equal(page(file).total,2);
 fs.writeFileSync(path.join(path.dirname(file),'.messages.json.page-index'),'bad index');assert.equal(page(file).messages[1].text,'third');
 fs.writeFileSync(file,'[]');assert.deepEqual(page(file),{messages:[],total:0,next:null});
});
test('malformed or unfinished archives fail without publishing a partial index',t=>{
 const file=fixture(t);for(const content of ['[{"text":"unfinished"}','[{},]','[{}{}]','[{}] garbage','[1]','[{"text":"bad\\q"}]']){fs.writeFileSync(file,content);assert.throws(()=>page(file));assert.equal(fs.existsSync(path.join(path.dirname(file),'.messages.json.page-index')),false);assert.deepEqual(fs.readdirSync(path.dirname(file)),['messages.json']);}
});
