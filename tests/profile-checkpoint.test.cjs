const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {snapshotProfile,verifyProfile,restoreProfile}=require('../lib/update-files.cjs');
function fixture(t){const base=fs.mkdtempSync(path.join(os.tmpdir(),'desk-profile-reuse-'));t.after(()=>fs.rmSync(base,{recursive:true,force:true,maxRetries:5,retryDelay:100}));const home=path.join(base,'home');fs.mkdirSync(path.join(home,'codex-archive'),{recursive:true});fs.writeFileSync(path.join(home,'settings.json'),JSON.stringify({projects:[]}));fs.writeFileSync(path.join(home,'codex-archive/history.json'),'immutable history');return {base,home};}
test('profile checkpoints reuse only immutable backup payloads and restore independent files',t=>{
 const {base,home}=fixture(t),a=snapshotProfile(home,path.join(base,'a'));fs.writeFileSync(path.join(home,'settings.json'),JSON.stringify({projects:[],theme:'dark'}));const b=snapshotProfile(home,path.join(base,'b'),{previous:a});assert.equal(b.reusedFiles,1);assert.equal(b.reusedBytes,17);verifyProfile(b);
 const live=path.join(home,'codex-archive/history.json'),old=path.join(a.path,'payload/codex-archive/history.json'),next=path.join(b.path,'payload/codex-archive/history.json');assert.equal(fs.statSync(live).nlink,1);assert.equal(fs.statSync(old).ino,fs.statSync(next).ino);
 const restored=path.join(base,'restored');restoreProfile(b,restored,[]);fs.writeFileSync(path.join(restored,'codex-archive/history.json'),'edited restored copy');assert.equal(fs.readFileSync(live,'utf8'),'immutable history');assert.equal(fs.readFileSync(next,'utf8'),'immutable history');
});
test('unsupported links and a corrupt earlier checkpoint fall back to verified independent profile copies',t=>{
 const {base,home}=fixture(t),a=snapshotProfile(home,path.join(base,'a'));t.mock.method(fs,'linkSync',()=>{throw Error('Cross-volume link');});const b=snapshotProfile(home,path.join(base,'b'),{previous:a});assert.equal(b.reusedFiles,0);verifyProfile(b);
 fs.writeFileSync(path.join(a.path,'payload/codex-archive/history.json'),'corrupt');const c=snapshotProfile(home,path.join(base,'c'),{previous:a});assert.equal(c.reusedFiles,0);assert.ok(c.reuseWarning);verifyProfile(c);assert.equal(fs.readFileSync(path.join(home,'codex-archive/history.json'),'utf8'),'immutable history');
});
