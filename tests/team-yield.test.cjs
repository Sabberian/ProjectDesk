'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {advise}=require('../lib/team-yield.cjs');
test('queued work below the floor advises release without dropping state or pausing',()=>{
 const s={enabled:true,jobs:[{status:'queued'}],resources:{freeMB:3796,floorMB:4096}};
 const {schedulerHint,...unchanged}=advise(s);
 assert.equal(schedulerHint.action,'end-turn');assert.deepEqual(s,unchanged);
 for(const change of [{enabled:false},{resources:null},{resources:{freeMB:4096,floorMB:4096}},{jobs:[]},...['running','starting','cancelling'].map(status=>({jobs:[...s.jobs,{status}]})),{jobs:[...s.jobs,{question:true}]},{jobs:[...s.jobs,{consent:true}]}]){
   const state={...s,...change};assert.equal(advise(state),state);
 }
});
