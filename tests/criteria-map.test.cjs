const test=require('node:test'),assert=require('node:assert/strict');
const {mapCriteria}=require('../lib/criteria-map.cjs');
test('unreported FR and negative tests appear before assignment, runtime only is explicit',()=>{
 const source=[{path:'plan.md',text:'FR-001\nFR2\nFR3\nNEG-3\nFR4'}],files=[{path:'files/a',sha256:'c'.repeat(64)}];
 const reports=[{path:'report.md',text:'FR1 files/a '+files[0].sha256+'\nFR2 runtime pending\nNEG3 files/absent\nFR4 files/a '+ 'd'.repeat(64)}];
 const check=()=>Object.fromEntries(mapCriteria(source,reports,files).criteria.map(r=>[r.key,r.status]));
 assert.deepEqual(check(),{FR1:'referenced',FR2:'runtime-pending',FR3:'missing',NEG3:'not-in-scope',FR4:'stale-hash'});
 reports[0].text+='\nFR3 static check files/a';assert.equal(check().FR3,'referenced');assert.equal(mapCriteria(source,reports,files).advisoryOnly,true);
});
