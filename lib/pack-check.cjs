'use strict';
const fs=require('node:fs'),path=require('node:path');
const {createHash}=require('node:crypto');
const sha=data=>createHash('sha256').update(data).digest('hex');
function version(s){
 if(typeof s!=='string'||!/^\d{1,8}(?:\.\d{1,8}){0,6}(?:\+[\w.-]+)?$/.test(s))throw Error('unsupported_version');
 return s.split('+')[0].split('.').map(Number);
}
function fits(value,range){
 const actual=version(value),cmp=ref=>{
  const parts=version(ref);
  for(let i=0;i<Math.max(actual.length,parts.length);i++){
   const d=(actual[i]||0)-(parts[i]||0);if(d)return d;
  }
  return 0;
 };
 if(range===undefined||range==='')return true;
 if(typeof range!=='string'||range.length>96)throw Error('unsupported_range');
 const m=/^([[(])([^,]*),([^,]*)([\])])$/.exec(range.replaceAll(' ',''));
 if(!m)return /^\[[0-9.]+\]$/.test(range)?cmp(range.slice(1,-1))===0:(()=>{throw Error('unsupported_range')})();
 return (!m[2]||cmp(m[2])>=(m[1]==='['?0:1))&&(!m[3]||cmp(m[3])<=(m[4]===']'?0:-1));
}
// Conservative subset of NeoForge metadata. Do not infer missing versions from filenames.
function parse(text){
 const root={},mods=[],dependencies=[];let row=root,block='';
 for(const line of text.split(/\r?\n/)){
  if(block){if(line.includes(block))block='';continue;}
  const s=line.trim();if(!s||s.startsWith('#'))continue;
  const multi=s.match(/^\w+\s*=\s*("""|''')/);
  if(multi){if(!s.slice(multi[0].length).includes(multi[1]))block=multi[1];continue;}
  if(s.startsWith('[')){
   row={};
   if(/^\[\[mods\]\]\s*(?:#.*)?$/.test(s))mods.push(row);
   else if(s.startsWith('[[dependencies.')){
    const m=/^\[\[dependencies\."?([a-z0-9_]+)"?\]\]\s*(?:#.*)?$/.exec(s);
    if(!m)throw Error('unsupported_dependency');row.owner=m[1];dependencies.push(row);
   }else if(/dependencies|mods\]/i.test(s))throw Error('unsupported_section');
   continue;
  }
  const m=/^(modLoader|loaderVersion|versionRange|modId|version|type|side)\s*=\s*["']([^"']*)["']\s*(?:#.*)?$/.exec(s);
  if(!m){if(/^(modLoader|loaderVersion|versionRange|modId|version|type|side|mandatory)\s*=/.test(s))throw Error('unsupported_field');continue;}
  if(Object.hasOwn(row,m[1]))throw Error('duplicate_key');row[m[1]]=m[2];
 }
 if(block||root.modLoader!=='javafml'||!root.loaderVersion||!mods.length||mods.length>32||dependencies.length>256)throw Error('unsupported_metadata');
 if([...mods,...dependencies].some(m=>!/^[a-z][a-z0-9_]{1,63}$/.test(m.modId||'')))throw Error('invalid_id');
 for(const mod of mods)version(mod.version);
 for(const d of dependencies)if(!mods.some(m=>m.modId===d.owner)||!['required','optional','incompatible','discouraged'].includes(d.type||'required')||!['CLIENT','SERVER','BOTH'].includes(d.side||'BOTH'))throw Error('unsupported_dependency');
 return {loader:root.loaderVersion,mods,dependencies};
}
function assess(runtime,packs,unsupported=[]){
 const inventory=new Map(),issues=[...unsupported],requirements=[];
 for(const id of ['minecraft','neoforge','javafml']){
  version(runtime[id]);inventory.set(id,{version:runtime[id],source:'runtime'});
 }
 if(!['CLIENT','SERVER'].includes(runtime.side))throw Error('runtime_side');
 for(const pack of packs)for(const m of pack.mods){
  if(inventory.has(m.modId))issues.push({source:pack.source,id:m.modId,reason:'duplicate'});
  else inventory.set(m.modId,{version:m.version,source:pack.source});
 }
 for(const pack of packs.filter(p=>!p.library))for(const d of [{modId:'javafml',versionRange:pack.loader},...pack.dependencies]){
  const side=d.side||'BOTH',type=d.type||'required',actual=inventory.get(d.modId);
  const item={source:pack.source,owner:d.owner,id:d.modId,side,type,range:d.versionRange,found:actual};
  if(side!=='BOTH'&&side!==runtime.side){item.status='other-side';requirements.push(item);continue;}
  try{
   if(!actual)item.status=type==='required'?'missing':'optional';
   else item.status=fits(actual.version,d.versionRange)?(type==='incompatible'?'incompatible':'ok'):type==='incompatible'?'ok':'wrong-version';
  }catch{item.status='unsupported';}
  requirements.push(item);
  if(!['ok','optional'].includes(item.status))issues.push({...item,reason:item.status});
 }
 return {ready:!issues.length,issues,requirements,inputs:packs.map(({source,sha256,mods,features})=>({source,sha256,mods,features})),runtime};
}
function inspect(data,source,features,budget,level=0){
 if(level>2||++budget.count>48||data.length>64*1024**2)throw Error('archive_limit');
 budget.bytes+=data.length;if(budget.bytes>192*1024**2)throw Error('archive_limit');
 const {directory,member}=require('./archive-read.cjs');
 const tick=()=>{if(Date.now()-budget.start>20000)throw Error('time_limit');};
 const rows=directory(data,tick),byName=new Map(rows.map(row=>[row.name,row]));
 const get=name=>member(data,byName.get(name),tick,true);
 const text=name=>{if(!byName.has(name)||byName.get(name).size>512*1024)throw Error('unsupported_metadata');return new TextDecoder('utf-8',{fatal:true}).decode(get(name));};
 if(level>0&&!byName.has('META-INF/neoforge.mods.toml')&&!byName.has('META-INF/mods.toml')&&!byName.has('fabric.mod.json')&&!byName.has('META-INF/jarjar/metadata.json')&&byName.has('META-INF/MANIFEST.MF')){
  return [{source,sha256:sha(data),library:true,mods:[],dependencies:[],features:[]}];
 }
 const metadata=parse(text('META-INF/neoforge.mods.toml'));
 const pack={...metadata,source,sha256:sha(data),features:[]};
 for(const item of features){
  const [namespace,key]=item.id.split(':');
  if(!pack.mods.some(m=>m.modId===namespace))continue;
  const evidence=['blockstates','models/item','models/block'].map(dir=>'assets/'+namespace+'/'+dir+'/'+key+'.json').filter(n=>byName.has(n));
  const types=(item.classes||[]).map(name=>rows.find(r=>r.name.endsWith('/'+name+'.class'))?.name).filter(Boolean);
  const same=item.sha256===pack.sha256;
  pack.features.push({id:item.id,evidence,types,receipt:same?item.receipt:null,status:!same?'changed-input':!evidence.length&&!types.length?'not-found':!evidence.length||types.length!==(item.classes||[]).length||!types.length?'partial':'verify-existing'});
 }
 const packs=[pack];
 if(byName.has('META-INF/jarjar/metadata.json')){
  const {jars}=JSON.parse(text('META-INF/jarjar/metadata.json'));
  if(!Array.isArray(jars)||jars.length>24)throw Error('unsupported_nested');
  for(const entry of jars){
   if(!/^META-INF\/jarjar\/[\w.+-]+\.jar$/.test(entry.path))throw Error('unsupported_nested');
   packs.push(...inspect(get(entry.path),source+'!/'+entry.path,features,budget,level+1));
  }
 }
 return packs;
}
function scan(store,config){
 const {runtime,files,features=[]}=config;
 if(!Array.isArray(files)||files.length<1||files.length>32||!Array.isArray(features)||features.length>32)throw Error('pack_size');
 for(const item of features){
  if(!/^[a-z][a-z0-9_]{1,63}:[a-z0-9_]{1,96}$/.test(item.id)||!/^[a-f0-9]{64}$/.test(item.sha256)||
    !Array.isArray(item.classes)||item.classes.length>8||item.classes.some(k=>!/^[A-Za-z0-9_]{1,96}$/.test(k))||
    item.receipt!==undefined&&!/^[a-zA-Z0-9_-]{1,96}$/.test(item.receipt))throw Error('invalid_feature');
 }
 const packs=[],issues=[],budget={count:0,bytes:0,start:Date.now()};
 for(const row of files){
  if(!/^[\w./+ -]+\.jar$/.test(row.path)||row.path.length>300||row.path.split('/').some(part=>!part||part.startsWith('.'))||!/^[a-f0-9]{64}$/.test(row.sha256))throw Error('invalid_jar');
  try{
   const file=store.resolve(row.path),stat=fs.lstatSync(file);
   if(stat.nlink!==1||!stat.isFile()||stat.size>64*1024**2||Date.now()-budget.start>20000||budget.bytes+stat.size>192*1024**2)throw Error('archive_limit');
   const data=fs.readFileSync(file);
   if(sha(data)!==row.sha256)throw Error('changed-input');
   packs.push(...inspect(data,row.path,features,budget));
  }catch(e){issues.push({source:row.path,reason:'unsupported',detail:/^[a-z0-9_-]+$/.test(e.message)?e.message:'metadata_or_file'});}
 }
 return assess(runtime,packs,issues);
}
function config(value){
 if(!value||JSON.stringify(value).length>24000||!value.runtime||!Array.isArray(value.files)||!value.files.length||value.files.length>32||
 value.files.some(row=>typeof row?.path!=='string'||typeof row.sha256!=='string'||!/^[a-f0-9]{64}$/.test(row.sha256)))throw Error('Нужны runtime и files с путями и SHA-256');
 const {side,javafml,minecraft,neoforge}=value.runtime;
 for(const v of [javafml,minecraft,neoforge])version(v);
 if(!['CLIENT','SERVER'].includes(side))throw Error('Выберите CLIENT или SERVER');
 return {runtime:{side,javafml,minecraft,neoforge},files:value.files.map(({path,sha256})=>({path,sha256})),features:value.features||[]};
}
function scoped(store,args,scope){
 const request=config(args);
 for(const {path} of request.files)if(!path.startsWith('files/')||/^files\/imported-chat\//i.test(path)||scope&&!scope.paths.some(p=>p==='.'||p===path||path.startsWith(p+'/')))throw Error('archive_outside_scope');
 const report=scan(store,request);
 if(JSON.stringify(report).length>64000)throw Error('Сократите перечень файлов');
 return {...report,advisoryOnly:true};
}
module.exports={parse,fits,assess,scan,config,scoped};
