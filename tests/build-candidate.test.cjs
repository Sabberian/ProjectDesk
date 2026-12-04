const test=require('node:test'),assert=require('node:assert/strict'),{dependencyIdentity}=require('../scripts/build-candidate.cjs');
test('candidate recipe accepts bounded inline input without writing into a shared source mirror',()=>{
 const {readInput}=require('../scripts/build-candidate.cjs'),input={toolchainRoot:'fixture',lockSha256:'a'.repeat(64)};assert.deepEqual(readInput(['--config-json',JSON.stringify(input)]),input);assert.throws(()=>readInput(['--config-json',' '.repeat(65537)]),/limit/);assert.throws(()=>readInput(['--config-json']),/limit/);
});
test('candidate permits release-only version changes but refuses a mismatched runtime dependency lock',()=>{
 const old={name:'app',version:'1.0.0',lockfileVersion:3,packages:{'':{name:'app',version:'1.0.0',dependencies:{a:'1'}},'node_modules/a':{version:'1',integrity:'old'}}};
 const release=structuredClone(old);release.version='1.0.1';release.packages[''].version='1.0.1';assert.equal(dependencyIdentity(old),dependencyIdentity(release));
 for(const change of [x=>x.packages[''].dependencies.a='2',x=>x.packages['node_modules/a'].integrity='new',x=>x.packages['node_modules/b']={version:'1'},x=>delete x.packages['node_modules/a']]){const next=structuredClone(release);change(next);assert.notEqual(dependencyIdentity(old),dependencyIdentity(next));}
 assert.equal(old.version,'1.0.0');
});
