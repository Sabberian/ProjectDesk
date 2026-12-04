const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {hash}=require('../lib/runner-receipts.cjs');
function harness(){const source=fs.readFileSync(path.join(__dirname,'../engine.cjs'),'utf8'),start=source.indexOf('function reviewRelayIdentity('),end=source.indexOf('async function ensureAgent(',start);let schema='first',ready=true,captured;
 const context=vm.createContext({__dirname:'fixture',path,AbortSignal,bridgePort:1,bridgeToken:'fixture-token',binary:()=> 'fixture-codex',toolsSignature:()=> 'fixture-tools',sessionInfo:()=>({root:'fixture',workerId:'worker'}),record:()=>{},fetch:async()=>({ok:true,json:async()=>({ok:true,value:{ready:true,session:'fixture'}})}),require:name=>name.endsWith('runner-receipts.cjs')?{hash,executable:file=>({file,sha256:'a'.repeat(64)})}:name.endsWith('backups.cjs')?{digest:()=> 'b'.repeat(64)}:name.endsWith('connection-health.cjs')?{probe:async()=>({status:ready?'server_ready':'failed',tools:[{name:'review_submit'},{name:'project_context'}],toolSchemaHash:schema})}:require(name),reviews:{admit:(_root,_job,relay)=>{captured=relay;if(!relay.ready)throw Error('Relay unavailable');return {record:{relay:{}},collector:{save:()=>{}}};}}});
 vm.runInContext(source.slice(start,end),context);const agent={root:'fixture',reviewRelayConfig:{command:'fixture-node'}};agent.reviewRelayExpected=context.reviewRelayIdentity(agent);
 return {context,agent,setSchema:value=>schema=value,setReady:value=>ready=value,captured:()=>captured};
}
test('real bridge response envelope and tool schema both participate in reviewer admission',async()=>{
 const h=harness();await h.context.admitReview('fixture',h.agent,{id:'worker'});const first=h.captured();assert.equal(first.ready,true);assert.equal(first.identity,first.expectedIdentity);
 h.setSchema('changed');await h.context.admitReview('fixture',h.agent,{id:'worker'});assert.notEqual(h.captured().identity,first.identity);
 h.setReady(false);await assert.rejects(h.context.admitReview('fixture',h.agent,{id:'worker'}),/unavailable/);assert.equal(h.captured().ready,false);
});
