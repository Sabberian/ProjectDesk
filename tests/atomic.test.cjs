const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{atomic}=require('../lib/store.cjs');
test('Windows atomic replacement retries transient locks and keeps the old data on final failure',t=>{
  if(process.platform!=='win32'){t.skip();return;}const dir=fs.mkdtempSync(path.join(os.tmpdir(),'desk-atomic-')),target=path.join(dir,'record.json'),rename=fs.renameSync;t.after(()=>{fs.renameSync=rename;fs.rmSync(dir,{recursive:true,force:true});});atomic(target,{text:'original'});let attempts=0;
  fs.renameSync=(from,to)=>{if(to===target&&++attempts<3)throw Object.assign(Error('busy'),{code:'EPERM'});return rename(from,to);};atomic(target,{text:'updated'});assert.equal(attempts,3);assert.equal(JSON.parse(fs.readFileSync(target)).text,'updated');
  attempts=0;fs.renameSync=(from,to)=>{if(to===target){attempts++;throw Object.assign(Error('busy'),{code:'EBUSY'});}return rename(from,to);};assert.throws(()=>atomic(target,{text:'lost'}),/busy/);assert.equal(attempts,6);assert.equal(JSON.parse(fs.readFileSync(target)).text,'updated');assert.deepEqual(fs.readdirSync(dir),['record.json']);
});
