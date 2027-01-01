const test=require('node:test'),assert=require('node:assert/strict');
const {verifyEvents}=require('../lib/deskprobe/observe.cjs');
test('game observation binds scope, server interaction, timeout and persistence',()=>{
 const lines=['BEGIN local','WALK 1.5','AIM 4.5 64.5','CROUCH_USE BlockPos{x=-4, y=300, z=20}','INTERRUPTED clear=true','SAVED','REOPENED clear=true'];
 const log=lines.join('\n');
 assert.equal(verifyEvents('local',log).walk,1.5);
 assert.throws(()=>verifyEvents('other',log));
 for(const line of lines)assert.throws(()=>verifyEvents('local',log.replace(line,'')));
 for(const broken of ['STOP manual\n'+log,log.replace('1.5','0'),log.replace('true','false'),log.replace('64.5','NaN')])assert.throws(()=>verifyEvents('local',broken));
});