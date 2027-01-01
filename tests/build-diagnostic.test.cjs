const test=require('node:test'),assert=require('node:assert/strict');
const {summary,forAgent}=require('../lib/build-diagnostic.cjs');
test('large Core error is bounded without treating text as an exit code or destroying history',()=>{
 const error='exec failed: sandbox error: sandbox denied exec error, exit code: 1, stdout: '+'long'.repeat(10000)+'\nℹ tests 554\nℹ fail 6\nError: spawnSync python EPERM\n';
 const j={id:'a',status:'failed',error};const result=forAgent(j);
 assert.equal(j.error,error);assert.equal(result.exitCode,undefined);assert.equal(result.errorTruncated,true);
 assert.match(result.error,/fail 6/);assert.match(result.error,/EPERM/);assert.ok(result.error.length<500);
 assert.equal(summary('short'),null);assert.equal(forAgent({...j,status:'completed'}).error,error);
});