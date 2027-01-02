const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm');
const source=require('fs').readFileSync(require.resolve('../ui/outbox.js'),'utf8');
function fixture(results,initial=[]){
 let data=JSON.stringify(initial),rows=[];
 const calls=[],timers=[];
 const ctx={state:{project:{root:'p'}},render(){},crypto:require('crypto'),error:e=>{throw e},
  localStorage:{getItem:()=>data,setItem:(_,s)=>{data=s;}},
  setTimeout:(fn,delay)=>timers.push({fn,delay}),
  document:{querySelectorAll:()=>rows,createElement:()=>({setAttribute(){},append(...parts){this.parts=parts;},remove(){rows=rows.filter(r=>r!==this);}})},
  $:()=>({before:row=>rows.push(row)}),
  async api(...args){calls.push(args);const result=results.shift();if(result==='offline')throw Error('offline');return result;}
 };
 vm.runInNewContext(source+';this.send=queueChat;',ctx);
 return {ctx,calls,timers,rows:()=>rows,entries:()=>JSON.parse(data),async tick(){timers.shift().fn();await settle();}};
}
const settle=()=>new Promise(resolve=>setImmediate(resolve));
test('queue is silent and checks through disconnection without sending twice',async()=>{
 const f=fixture(['queued','offline','queued','received']);
 f.ctx.send('p',null,'text');await settle();
 for(let i=0;i<3;i++){
  f.ctx.render();f.ctx.render();assert.equal(f.rows().length,0);assert.equal(f.timers.length,1);await f.tick();
 }
 assert.deepEqual(f.calls.map(x=>x.at(-1)),[false,true,true,true]);
 assert.equal(new Set(f.calls.map(x=>x[3])).size,1);assert.deepEqual(f.entries(),[]);assert.equal(f.timers.length,0);
});
test('restored queue checks first, shows retry only for missing and rechecks before retry',async()=>{
 const f=fixture(['missing','received'],[{root:'p',text:'hello',id:'out-one',status:'queued'}]);
 f.ctx.render();assert.equal(f.rows().length,0);await f.tick();
 const button=f.rows()[0].parts[1];assert.equal(button.textContent,'Повторить');
 await button.onclick();assert.deepEqual(f.calls.map(x=>x.at(-1)),[true,true]);assert.equal(f.rows().length,0);
});
