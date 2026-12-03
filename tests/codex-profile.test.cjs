const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const profiles=require('../lib/codex-profile.cjs');
const {randomUUID}=require('node:crypto');

test('private history imports only the saved rollout and preserves newer private turns', t=>{
  const base=fs.mkdtempSync(path.join(__dirname,'../.work/profile-'));
  t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
  const home=path.join(base,'private'),personal=path.join(base,'personal');
  const folder=path.join('sessions','2026','12','03');
  fs.mkdirSync(path.join(personal,folder),{recursive:true});
  fs.writeFileSync(path.join(personal,'auth.json'),'fixture');
  fs.writeFileSync(path.join(personal,'config.toml'),'');
  const id=randomUUID(),file=path.join(folder,'rollout-'+id+'.jsonl');
  fs.writeFileSync(path.join(personal,file),'old');
  fs.writeFileSync(path.join(personal,folder,'rollout-'+randomUUID()+'.jsonl'),'unrelated');
  profiles.prepare(home,personal);
  assert.equal(fs.existsSync(path.join(home,'auth.json')),false);
  profiles.importSession(home,personal,id);
  fs.appendFileSync(path.join(home,file),' new');
  profiles.importSession(home,personal,id);
  assert.equal(fs.readFileSync(path.join(personal,file),'utf8'),'old');
  assert.equal(fs.readFileSync(path.join(home,file),'utf8'),'old new');
  assert.equal(fs.readdirSync(path.join(home,folder)).length,1);
});

test('desktop, updater and background service resolve the same default Codex profile', {skip: process.platform!=='win32'}, ()=>{
  const home=path.join(process.env.APPDATA,'project-desk');
  assert.equal(profiles.location(home),path.join(process.env.LOCALAPPDATA,'ProjectDesk','CodexProfile'));
  assert.notEqual(profiles.location(path.join(home,'fixture')),profiles.location(home));
});
