'use strict';
const fs=require('node:fs'),path=require('node:path'),test=require('node:test'),assert=require('node:assert/strict');
const seed=require('../lib/gradle-seed.cjs');
test('separate Gradle home contains only pinned artifacts and never daemon or init files',t=>{
 const root=fs.mkdtempSync(path.resolve('.work/seed-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const home=path.join(root,'origin'),dest=path.join(root,'copy');
 for(const rel of ['modules-2/files-2.1','modules-2/metadata-2.107','neoformruntime/artifacts','neoformruntime/assets','neoformruntime/intermediate_results']){
  fs.mkdirSync(path.join(home,'caches',rel),{recursive:true});
 }
 function write(name,data='a'){fs.writeFileSync(path.join(home,name),data)}
 const jar='caches/modules-2/files-2.1/a.jar';
 write(jar);write('init.gradle');write('gradle.properties');write('caches/modules-2/files-2.1/private.lock');write('caches/modules-2/files-2.1/credentials.json');
 const versions={gradle:'9.2.1',neo:'21.1.268',inputs:'1'.repeat(64),jdk:'2'.repeat(64),distribution:'3'.repeat(64)};
 const snap=seed.index(home,versions);
 assert.equal(seed.assess(home,versions).state,"prepare-required");assert.deepEqual(snap.rows.map(r=>r.path),[jar]);
 assert.throws(()=>seed.stage(home,dest,{...versions,neo:'21.1.270'},snap.pin));assert.equal(fs.existsSync(dest),false);
 assert.throws(()=>seed.stage(home,dest,{...versions,inputs:'4'.repeat(64)},snap.pin));
 write(jar,'b');assert.throws(()=>seed.stage(home,dest,versions,snap.pin));
 write(jar);assert.equal(seed.stage(home,dest,versions,snap.pin).status,'offline-check-required');
 assert.throws(()=>seed.stage(home,dest,versions,snap.pin));write(jar,'b');
 assert.equal(fs.readFileSync(path.join(dest,jar),'utf8'),'a');
 assert.equal(fs.existsSync(path.join(dest,'init.gradle')),false);
});
