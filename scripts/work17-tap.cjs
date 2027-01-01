'use strict';
// Exact Node TAP 13 profile used by the Windows Work17 suite.
const assert=require('node:assert/strict');
function completeTap(bytes){
 const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes).replaceAll('\r\n','\n');
 const lines=text.split('\n');
 assert.equal(lines.shift(),'TAP version 13','TAP header');
 if(lines.at(-1)==='')lines.pop();
 const tail=lines.splice(-9);
 assert.equal(tail.length,9,'missing final TAP summary');
 let root=0,child=0,nested=0,plans=0;
 for(const line of lines){
  if(/^\s*(?:not ok\b|Bail out!|TAP version|# (?:tests|suites|pass|fail|cancelled|skipped|todo|duration_ms)\b)/i.test(line))
   throw Error('failed or duplicate TAP report');
  const event=/^( *)(?:ok) ([1-9]\d*) - (.+)$/.exec(line);
  if(event){
   assert(!/\s#\s*(?:SKIP|TODO)\b/i.test(line),'skipped test');
   if(event[1]==='    ')assert.equal(+event[2],++child,'child sequence');
   else{
    assert.equal(event[1],'','unexpected TAP depth');
    assert.equal(child,0,'missing subplan');
    assert.equal(+event[2],++root,'root sequence');
   }
  }else if(/^    1\.\.[1-9]\d*$/.test(line)){
   assert.equal(line,'    1..'+child,'child plan');
   nested+=child;child=0;plans++;
  }else assert(!/^\s*(?:ok\b|\d+\.\.)/i.test(line),'malformed test or extra plan');
 }
 assert(root>0&&nested>0&&plans===1&&child===0,'missing test or subplan');
 const total=root+nested;
 assert.deepEqual(tail.slice(0,8),['1..'+root,'# tests '+total,'# suites 0','# pass '+total,
  '# fail 0','# cancelled 0','# skipped 0','# todo 0'],'incomplete or inconsistent TAP footer');
 assert(/^# duration_ms \d+(?:\.\d+)?$/.test(tail[8]),'incomplete TAP duration');
 return {root,nested,total};
}
module.exports={completeTap};
