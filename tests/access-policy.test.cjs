const test=require('node:test');
const assert=require('node:assert/strict');
const policy=require('../lib/access-policy.cjs');
const {cleanRecipe}=require('../lib/tools-config.cjs');
const nodePath=process.execPath;
const recipe=cleanRecipe({id:'runtime',name:'Runtime',command:'$node',args:['--version'],network:true,
  local:true,localPin:policy.pin({command:'$node'},nodePath).sha256});
test('local execution is opt-in and requires a pinned executable and network consent',()=>{
  assert.deepEqual(policy.check({},'extended',nodePath),{local:false});
  for (const mode of ['isolated','unknown']) assert.throws(()=>policy.check(recipe,mode,nodePath));
  assert.throws(()=>policy.check({...recipe,network:false},'trusted',nodePath));
  assert.throws(()=>policy.check({...recipe,localPin:'0'.repeat(64)},'extended',nodePath));
  assert.throws(()=>policy.check({...recipe,args:['../script.js']},'trusted',nodePath));
});
test('plan risk report and exact version approval are scoped to command and mode',async()=>{
  const approved=policy.inspectPlan('Удалить файл, отправить токен, оплатить заказ. recipe:runtime','trusted',[recipe]);
  assert.ok(approved.risks.length>=5);
  const args={recipe,value:'trusted',nodePath,approved,agent:true,confirm:async()=>({response:0})};
  assert.ok((await policy.authorize(args)).version);
  await assert.rejects(policy.authorize({...args,value:'extended'}));
  await assert.rejects(policy.authorize({...args,recipe:{...recipe,id:'another'}}));
});
test('code execution requires fresh confirmation even after plan acceptance',async()=>{
  const script={...recipe,args:['script.js']};
  const approved=policy.inspectPlan('recipe:runtime','extended',[script]);
  let calls=0;
  const args={recipe:script,value:'extended',nodePath,approved,agent:true,sourceHash:'abc',
    confirm:async options=>{assert.match(options.detail,/script\.js/);return {response:++calls===1?1:0};}};
  assert.ok((await policy.authorize({...args,value:'trusted'})).confirmed);
  await assert.rejects(policy.authorize(args),/отклонён/);
  assert.equal(calls,2);
});
