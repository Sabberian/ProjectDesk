const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
function actual(file,start,end){const source=fs.readFileSync(path.join(__dirname,'../ui',file),'utf8'),from=source.indexOf(start),to=source.indexOf(end,from);assert.ok(from>=0&&to>from);return source.slice(from,to).trim();}
const view={token:'current',server:'node_repl',mode:'form',message:'Test app',fields:[],sessionAllowed:true};
test('project consent shows stale error inside modal and prevents duplicate pending responses',async()=>{
 let html='',reject,calls=0,closed=false,focused=false;
 const nodes={'#consent-error':{hidden:true,textContent:'',focus:()=>{focused=true}},'#consent-session':{checked:true},'#close-consent':{},'#consent-decline':{},'#consent-accept':{},form:{reportValidity:()=>true}};
 const pending=new Promise((_resolve,no)=>{reject=no});
 const context={esc:s=>s,modal:(s,cb)=>{html=s;cb({querySelector:k=>nodes[k]||null})},closeModal:()=>{closed=true},api:()=>{calls++;return pending},refresh:async()=>{},render:()=>{},error:()=>{throw Error('Must not hide error in outside toast')}};
 const show=vm.runInNewContext('('+actual('agent-consent.js','function show(c,root)','\n})();')+')',context);show(view,'project');
 assert.match(html,/id="consent-error" role="alert" tabindex="-1" hidden/);
 const first=nodes['#consent-accept'].onclick();assert.equal(nodes['#consent-accept'].disabled,true);assert.equal(nodes['#consent-decline'].disabled,true);
 await nodes['#consent-accept'].onclick();assert.equal(calls,1);
 reject(Error('Запрос разрешения уже неактуален'));await first;
 assert.equal(closed,false);assert.equal(nodes['#consent-error'].hidden,false);assert.equal(nodes['#consent-error'].textContent,'Запрос разрешения уже неактуален');assert.equal(focused,true);
 assert.equal(nodes['#consent-accept'].disabled,false);assert.equal(nodes['#consent-decline'].disabled,false);
});
test('actual project dialog starts unchecked and sends scope only on explicit selection',async()=>{
 for(const selected of [false,true]){
  let html='',closed=false;const calls=[],nodes={'#consent-error':{hidden:true,textContent:'',focus:()=>{}},'#consent-session':{checked:selected},'#close-consent':{},'#consent-decline':{},'#consent-accept':{},form:{reportValidity:()=>true}};
  const context={esc:s=>s,modal:(s,cb)=>{html=s;cb({querySelector:k=>nodes[k]||null})},closeModal:()=>{closed=true},api:async(...a)=>calls.push(a),refresh:async()=>{},render:()=>{},error:e=>{throw e}};
  const show=vm.runInNewContext('('+actual('agent-consent.js','function show(c,root)','\n})();')+')',context);show(view,'project');
  assert.match(html,/Запомнить разрешение для текущей сессии/);assert.doesNotMatch(html,/<input[^>]*\bchecked\b/);
  assert.equal(calls.length,0);await nodes['#consent-accept'].onclick();assert.equal(closed,true);
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0])),['consentAnswer','project','current','accept',{},selected?{persist:'session'}:null]);
  show({...view,token:'replacement',sessionAllowed:undefined},'project');assert.doesNotMatch(html,/id="consent-session"/);
 }
});
for(const role of ['worker','coordinator'])test('actual '+role+' dialog preserves explicit session choice in its IPC route',async()=>{
 for(const selected of [false,true]){
  let html='',submit;const calls=[],actions={querySelector:()=>({}),prepend:()=>{}},context={esc:s=>s,formModal:(_title,s,cb)=>{html=s;submit=cb},$:()=>actions,document:{createElement:()=>({})},api:async(...a)=>calls.push(a),loadTeam:async()=>{},load:async()=>{},closeModal:()=>{},error:e=>{throw e}};
  const fn=role==='worker'?actual('orchestration.js','function showWorkerConsent(','\n  taskDialog='):actual('pipeline.js','function permissionDialog(','\n  function workDialog(');
  const show=vm.runInNewContext('('+fn+')',context);
  if(role==='worker')show('project','worker',view);else show('project',{id:'decision',consent:view});
  assert.doesNotMatch(html,/<input[^>]*\bchecked\b/);assert.equal(calls.length,0);await submit(new Map(selected?[['consent-session','session']]:[]));
  const call=JSON.parse(JSON.stringify(calls[0]));
  if(role==='worker')assert.deepEqual(call,['workerConsent','project','worker','current','accept',{},selected?{persist:'session'}:null]);
  else assert.deepEqual(call,['decisionAnswer','project','decision',{action:'accept',content:{},...(selected?{options:{persist:'session'}}:{})}]);
 }
});
