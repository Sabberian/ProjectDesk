const {createHash}=require('node:crypto'),{atomic,json}=require('./store.cjs');
function file(store,id){if(typeof id!=='string'||!id||id.length>16000)throw Error('Некорректный ID события');const hash=createHash('sha256').update(id).digest('hex');return store.resolve('.orchestrator/event-receipts/'+hash.slice(0,2)+'/'+hash+'.json');}
function has(store,id){return json(file(store,id))?.id===id;}
function read(store,id){return json(file(store,id));}
function record(store,id,metadata={}){atomic(file(store,id),{...metadata,id,processedAt:new Date().toISOString()});}
function reserve(store,id,dispatchId){const target=file(store,id);if(!json(target))atomic(target,{id,status:'outcome-unknown',dispatchId,reservedAt:new Date().toISOString()});}
module.exports={has,read,record,reserve};
