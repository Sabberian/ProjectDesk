const test=require('node:test'),assert=require('node:assert/strict');
const {checkSnapshot}=require('../lib/migration-check.cjs');
const before={strict:{xp:449,level:18},inventory:{0:{id:'sword',count:1,meta:{damage:15}}},research:Array.from({length:281},(_,i)=>'r'+i)};
const allow=[{id:'a:book',count:1},{id:'b:book',count:1}];
const after={...before,inventory:{...before.inventory,8:allow[1],11:allow[0]},research:[...before.research,'new']};
test('two explicitly allowed starter books in empty slots',()=>assert.equal(checkSnapshot({before,after,allow}).matches,true));
for(const [code,edit] of Object.entries({'lost-research':x=>x.research.shift(),'stack-changed':x=>x.inventory[0].meta.damage++,'invariant':x=>x.strict.xp--,'unexpected-stack':x=>x.inventory[12]=allow[1]}))
 test(code,()=>{const copy=structuredClone(after);edit(copy);assert.equal(checkSnapshot({before,after:copy,allow}).issues[0].code,code)});
test('bad input never passes',()=>assert.throws(()=>checkSnapshot({before,after:{...after,strict:{}},allow})));
