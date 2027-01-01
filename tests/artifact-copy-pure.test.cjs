'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const P=require('../lib/artifact-copy-paths.cjs');
const {validate}=require('../lib/artifact-copy.cjs');
const H='a'.repeat(64),args=()=>({sourcePath:'files/in/a',path:'files/out/a',expectedSourceHash:H,expectedSize:0,expectedHash:null});
test('canonical paths reject traversal, aliases and protected namespaces',()=>{
  const bad=['../a','/files/a','C:/a','files//a','files/a/..','files/a/./b','files/a\\b',
    'files/a:b','files/a.','files/a ','files/CON','files/con.txt','files/lpt1.a','files/COM¹',
    'files/.git/a','files/node_modules/a','files/dist/a','files/imported-chat/a','files/.reviews/a',
    'files/.artifact-copy-x.tmp','files/%2e%2e/a','files/a\0b','files/a?b','files/'+ 'a'.repeat(1020),
    'files/'+Array(42).fill('a').join('/')];
  for(const p of bad)assert.throws(()=>P.relative(p),undefined,p);
  assert.equal(P.relative('files/Some Folder/file.bin'),'files/Some Folder/file.bin');
});
test('scope uses component boundaries and Windows case comparison',()=>{
  assert(P.covered('files/A/a',['files/a']));assert(!P.covered('files/abc/a',['files/a']));
  assert(!P.covered('files/a',[]));assert(!P.covered('files/a',null));
});
test('request limits and mandatory source identity',()=>{
  const a=args();assert.doesNotThrow(()=>validate(a,a));
  for(const patch of [{expectedSize:-1},{expectedSize:134217729},{expectedSize:0.5},
    {expectedSourceHash:'A'.repeat(64)},{expectedHash:undefined},{path:'FILES/in/a'},
    {path:'files/IN/A'},{workId:'forged'},{expectedSize:'0'}]){
    const b={...a,...patch};assert.throws(()=>validate(b,b));
  }
  for(const k of Object.keys(a)){const b={...a};delete b[k];assert.throws(()=>validate(b,b));}
  assert.throws(()=>validate(a,{...a,padding:'x'.repeat(8192)}));
  for(const expectedSize of [26214400,26214401,34016795,134217728])
    assert.doesNotThrow(()=>validate({...a,expectedSize},a));
  assert.doesNotThrow(()=>validate({...a,expectedHash:H},a));
});
