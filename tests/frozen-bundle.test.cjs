'use strict';
const fs=require('node:fs'),path=require('node:path');
const assert=require('node:assert/strict'),test=require('node:test');
const {bundle}=require('../lib/frozen-bundle.cjs'),{hash}=require('../lib/runner-receipts.cjs');
const {compare}=require('../lib/reproduction.cjs');
test('reference package requires every local data file, kind, version and a fixed output',t=>{
 const root=fs.mkdtempSync(path.resolve('.work/frozen-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 fs.mkdirSync(path.join(root,'payload'));
 const file=path.join(root,'payload/r'),lock=path.join(root,'bundle-lock.json');
 fs.writeFileSync(file,'v1');
 const sha256=require('../lib/backups.cjs').digest(file);
 const row={path:'payload/r',kind:'snapshot',version:'1',sha256};
 const output=hash({version:1,files:[['payload/r','snapshot','1',sha256,Buffer.from('v1').toString('base64')]]});
 const save=(entry,expected=output)=>fs.writeFileSync(lock,JSON.stringify({version:1,files:[entry],output:expected}));
 save(row);assert.equal(bundle(root).output,output);
 for(const change of [{kind:'url'},{version:'2'},{path:'../r'},{sha256:'bad'}]){save({...row,...change});assert.throws(()=>bundle(root));}
 save(row,'a'.repeat(64));assert.throws(()=>bundle(root));
 save(row);fs.writeFileSync(path.join(root,'payload/unknown'),'extra');assert.throws(()=>bundle(root));
 assert.equal(compare(null,null,{command:'$node',network:true},{}).state,'unknown');
});