const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {git}=require('../lib/workspaces.cjs'),source=require('../lib/codebase-git.cjs');
test('workspace Git never executes a hook from a worker-writable no-hooks directory',t=>{
 const base=path.resolve(__dirname,'../.work'),root=(fs.mkdirSync(base,{recursive:true}),fs.mkdtempSync(path.join(base,'git-safety-')));t.after(()=>require('./remove-git-fixture.cjs')(root));git(root,['init','-b','main']);fs.mkdirSync(path.join(root,'.no-hooks'));const hook=path.join(root,'.no-hooks/pre-commit');fs.writeFileSync(hook,'#!/bin/sh\necho unsafe > hook-ran\n');fs.chmodSync(hook,0o755);fs.writeFileSync(path.join(root,'code.txt'),'code');git(root,['add','.']);git(root,['commit','-m','test']);assert.equal(fs.existsSync(path.join(root,'hook-ran')),false);
 source.git(root,['config','filter.fixture.clean','echo unsafe']);assert.throws(()=>git(root,['add','.']),/Git-фильтры/);
});
