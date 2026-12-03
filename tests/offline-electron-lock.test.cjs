const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {withArchiveLock}=require('../scripts/offline-electron-lock.cjs');
test('Windows offline archive stays readable but cannot be changed or replaced while packaging',async t=>{
 if(process.platform!=='win32'){t.skip();return;}
 const base=path.resolve(__dirname,'../.work');fs.mkdirSync(base,{recursive:true});const root=fs.mkdtempSync(path.join(base,'archive-lock-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const file=path.join(root,'archive.zip');fs.writeFileSync(file,'fixture');
 await withArchiveLock(file,async()=>{assert.equal(fs.readFileSync(file,'utf8'),'fixture');assert.throws(()=>fs.writeFileSync(file,'modified'));assert.throws(()=>fs.renameSync(file,path.join(root,'renamed.zip')));});
 fs.writeFileSync(file,'released');assert.equal(fs.readFileSync(file,'utf8'),'released');
});
