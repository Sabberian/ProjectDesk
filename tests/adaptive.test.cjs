'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {route,policy,workflow}=require('../lib/adaptive.cjs');
const catalog=['gpt-6.2-sol','gpt-6.3-astra','gpt-6.10-astra','gpt-6-sol','hidden-test'].map(model=>({model,defaultReasoningEffort:'low',supportedReasoningEfforts:[{reasoningEffort:'low'}]}));
test('routing honors numeric versions, explicit choices, budget and missing families',()=>{
 const rule=policy(catalog,{enabled:true,threshold:20}),task={title:'Review'};
 const pick=(j,r)=>route(catalog,rule,j,task,r).selected.model;
 assert.equal(pick({},80),'gpt-6.2-sol');
 assert.equal(pick({complexity:'complex'},80),'gpt-6.10-astra');
 for(const q of [null,20,0])assert.equal(pick({role:'code'},q),'gpt-6.2-sol');
 rule.complex={model:'gpt-6.3-astra'};assert.equal(pick({role:'domain'},65),'gpt-6.3-astra');
 assert.throws(()=>policy(catalog,{enabled:true,threshold:101}));
 assert.throws(()=>route([],rule,{},task,50));
 assert.equal(route([catalog[0]],{threshold:0},{role:'code'},task,50).selected.model,catalog[0].model);
});
test('workflow picks the shortest eligible path, explicit policy wins',()=>{
 const small={kind:'general',title:'Map',goal:'Read',complexity:'simple',scopeSize:1,risk:'low'};
 const pick=change=>workflow('auto',{...small,...change}).workflowMode;
 assert.equal(pick({}),'light');assert.equal(pick({kind:'code'}),'standard');
 for(const change of [{risk:'high'},{scopeSize:8},{complexity:'complex'},{title:'Миграция'}])assert.equal(pick(change),'strict');
 assert.equal(workflow('strict',small).workflowMode,'strict');assert.throws(()=>pick({scopeSize:-1}));
 assert.equal(workflow('auto',{title:'Small',goal:'unknown'}).workflowMode,'standard');
});
