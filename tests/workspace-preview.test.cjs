'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Workspaces,git}=require('../lib/workspaces.cjs');
function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'desk-worktree-'));
 t.after(()=>require('./remove-git-fixture.cjs')(root));
 git(root,['init','-b','staging']);git(root,['commit','--allow-empty','-m','base']);
 git(root,['switch','-c','goal']);
 const ws=new Workspaces({});ws.goal=()=>({path:root,status:'review'});
 return {root,preview:()=>ws.diff(root,'work')};
}
test('workspace preview includes ordinary edits and binary names without a payload',t=>{
 const {root,preview}=fixture(t);
 fs.writeFileSync(path.join(root,'core.jar'),Buffer.concat([Buffer.alloc(8),require('crypto').randomBytes(65536)]));
 fs.writeFileSync(path.join(root,'note.txt'),'review this line');
 git(root,['add','.']);git(root,['commit','-m','mixed']);
 const d=preview();assert.match(d.text,/core\.jar/);assert.match(d.patch,/core\.jar/);
 assert.match(d.patch,/\+review this line/);assert.doesNotMatch(d.patch,/GIT binary patch|literal 65544/);
 assert.equal(d.truncated,false);assert.ok(d.patch.length<2048);
 assert.equal(git(root,['status','--porcelain']),'');
});
test('large text previews are marked, buffer exhaustion uses stats, other errors propagate',t=>{
 const {root,preview}=fixture(t);
 fs.writeFileSync(path.join(root,'note.txt'),'x'.repeat(110000));
 git(root,['add','.']);git(root,['commit','-m','large']);
 const d=preview();assert.ok(d.truncated);assert.ok(d.patch.length<=100000);
 const runner=require('../lib/codebase-git.cjs'),real=runner.git;let code='ENOBUFS';
 t.mock.method(runner,'git',(cwd,args,opts)=>{
  if(args.includes('diff')&&!args.includes('--stat'))throw Object.assign(Error('preview failed'),{code});
  return real(cwd,args,opts);
 });
 const small=preview();assert.ok(small.truncated);assert.match(small.patch,/note\.txt/);
 code='EACCES';assert.throws(preview,{code:'EACCES'});
});
