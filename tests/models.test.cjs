const {test}=require('node:test'),assert=require('node:assert/strict'),{selection}=require('../lib/models.cjs');
const models=[{model:'a',defaultReasoningEffort:'low',supportedReasoningEfforts:[{reasoningEffort:'low'},{reasoningEffort:'high'}],serviceTiers:[{id:'priority'}]},{model:'b',defaultReasoningEffort:'low',supportedReasoningEfforts:[{reasoningEffort:'low'}]}];
test('model selection validates model-specific effort and speed',()=>{assert.deepEqual(selection(models,{model:'a',effort:'high',serviceTier:'priority'}),{model:'a',effort:'high',serviceTier:'priority'});assert.deepEqual(selection(models,{model:'b'}),{model:'b',effort:'low',serviceTier:'default'});for(const v of [{model:'missing'},{model:'b',effort:'high'},{model:'b',serviceTier:'priority'},{model:'a',serviceTier:'invented'}])assert.throws(()=>selection(models,v));});

test('task and role overrides are independent from the supervisor and inherit in order',()=>{
 const {resolveModel}=require('../lib/models.cjs');
 const supervisor={model:'supervisor'},executor={model:'executor'},code={model:'review'},override={model:'task'};
 const roles={executor,code};
 assert.equal(resolveModel({supervisor,roles}),supervisor);
 assert.equal(resolveModel({supervisor,roles,job:{role:'code'},task:{agentModel:override}}),override);
 assert.equal(resolveModel({supervisor,roles,job:{role:'code'}}),code);
 assert.equal(resolveModel({supervisor,roles,job:{role:'ux'}}),executor);
 assert.equal(resolveModel({supervisor,job:{}}),supervisor);
 assert.equal(resolveModel({job:{}}),null);
});
