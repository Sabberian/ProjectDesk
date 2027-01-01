const test=require('node:test'),assert=require('node:assert/strict');
const {instructions}=require('../lib/network-route.cjs');
test('host preference never changes selected access or permits an offline request',()=>{
 for(const mode of ['local','auto','protected','full']){
  const text=instructions(mode,false);
  assert.match(text,/Offline/);assert.match(text,/подтверждённом URL/);
  assert.equal(text.includes('VPN'),['local','full'].includes(mode));
  assert.doesNotMatch(instructions(mode,true),/Chrome|VPN/);
 }
});