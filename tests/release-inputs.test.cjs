const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {checkInputs}=require('../scripts/release-inputs.cjs');
test('release preflight rejects changed bytes and never rewrites sources',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pd-release-inputs-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const file=path.join(dir,'engine.cjs');
 const git=(...args)=>require('node:child_process').execFileSync('git',args,{cwd:dir,windowsHide:true});
 git('init','-q');fs.writeFileSync(file,'line\n');
 git('-c','core.autocrlf=false','add','engine.cjs');
 git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-qm','fixture');
 const check=()=>checkInputs(dir,()=>false);
 assert.ok(check());
 fs.writeFileSync(file,'line\r\n');assert.throws(check,/engine.cjs.*CRLF/);
 assert.equal(fs.readFileSync(file,'utf8'),'line\r\n');
 fs.writeFileSync(file,'edit');assert.throws(check,/содержимое/);
 fs.writeFileSync(path.join(dir,'extra.js'),'extra');assert.throws(check,/extra.js/);
});
