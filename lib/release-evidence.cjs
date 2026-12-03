// current identity and verifyProducer are host-owned facts, never model declarations.
// This module cannot grant approval or manufacture independent acceptance.
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const digest=require('./backups.cjs').digest;
const stable=x=>Array.isArray(x)?x.map(stable):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,stable(x[k])])):x;
const hash=x=>createHash('sha256').update(JSON.stringify(stable(x))).digest('hex');
const sha=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const stages=['preparation','review','runtime','install'];
const fields=['sourceHashes','toolchainHashes','testIdentity','environmentIdentity','criteriaHash','scope','terminal','producer','dependencyClosure','artifacts'];
function manifestHash(value){const {hash:ignored,...body}=value;return hash(body);}
function fromRunner(receipt,plan,artifacts){
 // Current and historical runner receipts observe only direct inputs. Even a
 // signed complete flag from an older release cannot prove transitive closure.
 const input=receipt.inputClosure,source=Array.isArray(input?.source)?input.source:[];
 const sources=source.map(file=>({id:'source:'+file.path,hash:file.sha256,dependencies:[]}));
 const nodes=[...sources,{id:'source-tree',hash:receipt.sourceHash,dependencies:sources.map(n=>n.id)},{id:'execution-environment',hash:receipt.environment,dependencies:[]},{id:'test',hash:receipt.recipeHash,dependencies:['source-tree','execution-environment']}];
 const value={version:1,sourceHashes:[{id:'source-tree',hash:receipt.sourceHash}],toolchainHashes:[{id:'execution-environment',hash:receipt.environment}],testIdentity:receipt.recipeHash,environmentIdentity:receipt.environment,criteriaHash:hash({criteria:plan.criteria,expertise:plan.expertise||'',baseline:plan.baseline}),scope:{workId:plan.workId,stage:'review',paths:plan.paths},terminal:receipt.exitCode===0?'pass':'failed',producer:{id:receipt.id,kind:'runner'},dependencyClosure:{complete:false,boundary:input?.boundary||'unknown',roots:['test'],nodes},artifacts};
 value.hash=manifestHash(value);return value;
}
function canonicalPath(p){return typeof p==='string'&&p.length<=1024&&p.startsWith('files/')&&p===path.posix.normalize(p)&&!/[\\:\x00-\x1f]/.test(p)&&p.split('/').every(s=>s&&!/[. ]$/.test(s));}
function requirements(value){
 if(!value||value.version!==1||fields.some(k=>!Object.hasOwn(value,k)))return 'missing identity fields';
 for(const field of ['sourceHashes','toolchainHashes'])if(!Array.isArray(value[field])||!value[field].length||value[field].some(x=>!x||typeof x.id!=='string'||!x.id||!sha(x.hash))||new Set(value[field].map(x=>x.id)).size!==value[field].length)return 'missing '+field;
 if(!sha(value.testIdentity)||!sha(value.environmentIdentity)||!sha(value.criteriaHash))return 'missing test, environment or criteria identity';
 if(!value.scope||typeof value.scope.workId!=='string'||!value.scope.workId||!stages.includes(value.scope.stage)||!Array.isArray(value.scope.paths)||!value.scope.paths.length||value.scope.paths.some(p=>!canonicalPath(p)))return 'missing scope';
 if(value.terminal!=='pass'||!value.producer||typeof value.producer.id!=='string'||!value.producer.id||typeof value.producer.kind!=='string'||!value.producer.kind)return 'missing successful producer';
 const closure=value.dependencyClosure;
 if(!closure||closure.complete!==true||!Array.isArray(closure.roots)||!closure.roots.length||!Array.isArray(closure.nodes)||!closure.nodes.length||closure.nodes.length>12500)return 'incomplete dependency closure';
 const nodes=new Map();
 for(const node of closure.nodes){if(!node||typeof node.id!=='string'||!node.id||nodes.has(node.id)||!sha(node.hash)||!Array.isArray(node.dependencies)||node.dependencies.some(id=>typeof id!=='string'))return 'invalid dependency node';nodes.set(node.id,node);}
 const seen=new Set(),visiting=new Set();
 function visit(id,depth=0){if(depth>40)return false;if(seen.has(id))return true;if(visiting.has(id)||!nodes.has(id))return false;visiting.add(id);if(!nodes.get(id).dependencies.every(child=>visit(child,depth+1)))return false;visiting.delete(id);seen.add(id);return true;}
 if(!closure.roots.every(id=>visit(id))||seen.size!==nodes.size)return 'missing, cyclic or unbound dependency';
 for(const item of [...value.sourceHashes,...value.toolchainHashes])if(nodes.get(item.id)?.hash!==item.hash)return 'identity outside dependency closure';
 if(!Array.isArray(value.artifacts)||!value.artifacts.length||value.artifacts.length>12000||value.artifacts.some(a=>!canonicalPath(a.path)||!sha(a.sha256)||!Number.isSafeInteger(a.size)||a.size<0)||new Set(value.artifacts.map(a=>a.path.toLowerCase())).size!==value.artifacts.length)return 'missing artifact identity';
 return null;
}
function assess(value,current,{store,verifyProducer}={}){
 const missing=requirements(value)||requirements(current);if(missing)return {state:'unknown',reusable:false,reason:missing};
 if(!sha(value.hash)||manifestHash(value)!==value.hash)return {state:'stale',reusable:false,reason:'manifest identity changed'};
 for(const field of fields)if(hash(value[field])!==hash(current[field]))return {state:'stale',reusable:false,reason:field+' changed'};
 if(!store||!verifyProducer)return {state:'unknown',reusable:false,reason:'physical verification or producer unavailable'};
 try{
  if(verifyProducer(value.producer,value)!==true)return {state:'unknown',reusable:false,reason:'producer not verified'};
  for(const artifact of value.artifacts){const file=store.resolve(artifact.path),stat=fs.lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.size!==artifact.size||digest(file)!==artifact.sha256)throw Error('artifact changed: '+artifact.path);}
 }catch(error){return {state:'stale',reusable:false,reason:error.message};}
 return {state:'reused',reusable:true,evidenceHash:value.hash,producer:value.producer,originalTerminal:value.terminal,newExecution:false,newReview:false};
}
function independentStages(records=[],{candidateIdentity,verify}={}){
 const result=Object.fromEntries(stages.map(stage=>[stage,{state:'NOT_RUN',evidenceIdentity:null}]));
 for(const stage of stages){const rows=records.filter(r=>r?.stage===stage);if(!rows.length)continue;
  const record=rows.at(-1);result[stage]={state:'unknown',evidenceIdentity:record.evidenceIdentity||null};
  if(!sha(record.evidenceIdentity)||!candidateIdentity||record.candidateIdentity!==candidateIdentity||!['PASS','FAIL'].includes(record.state)||!verify)continue;
  if(stage==='install'&&(!sha(record.installerHash)||record.installerHash!==candidateIdentity))continue;
  try{if(verify(record)===true)result[stage]={state:record.state,evidenceIdentity:record.evidenceIdentity,reused:record.reused===true};}catch{}
 }
 return result;
}
class EvidenceIndex{
 constructor(store,artifactStore=store){this.store=store;this.artifactStore=artifactStore;}
 file(id){if(!sha(id))throw Error('Invalid evidence identity');return this.store.resolve('.reviews/evidence-index/'+id+'.json');}
 read(id){const file=this.file(id),stat=fs.statSync(file);if(stat.size>4*1024*1024)throw Error('Evidence manifest too large');const value=JSON.parse(fs.readFileSync(file,'utf8'));if(manifestHash(value)!==id)throw Error('Evidence bundle changed');return value;}
 accept(value,current,verifyProducer){const proof=assess(value,current,{store:this.artifactStore,verifyProducer});if(!proof.reusable)throw Error(proof.reason);const target=this.file(value.hash),bytes=JSON.stringify(stable(value));if(Buffer.byteLength(bytes)>4*1024*1024)throw Error('Evidence manifest too large');fs.mkdirSync(path.dirname(target),{recursive:true});try{fs.writeFileSync(target,bytes,{flag:'wx'});}catch(error){if(error.code!=='EEXIST')throw error;if(fs.readFileSync(target,'utf8')!==bytes)throw Error('Accepted bundle is immutable');}return proof;}
 reuse(id,current,verifyProducer){try{return assess(this.read(id),current,{store:this.artifactStore,verifyProducer});}catch(error){return {state:'stale',reusable:false,reason:error.message};}}
}
module.exports={hash,manifestHash,requirements,assess,independentStages,EvidenceIndex,fromRunner};
