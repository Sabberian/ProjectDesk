'use strict';
const {fork}=require('node:child_process');
const {performance}=require('node:perf_hooks');
const {limits}=require('./archive-read.cjs');
function isolated(source,args,childPath=require.resolve('./archive-child.cjs'),milliseconds=limits.milliseconds){
 const deadline=performance.now()+milliseconds;
 return new Promise((resolve,reject)=>{
  const child=fork(childPath,[],{serialization:'advanced',windowsHide:true,stdio:['ignore','ignore','ignore','ipc'],execArgv:[],
   env:{SystemRoot:process.env.SystemRoot,ELECTRON_RUN_AS_NODE:'1'}});
  let response,timed=false,error;
  function expire(){timed=true;child.kill('SIGKILL');}
  const timer=setTimeout(expire,Math.max(1,deadline-performance.now()));
  child.once('message',message=>{response=message;});
  child.on('error',e=>{error=e;if(child.pid)child.kill('SIGKILL');});
  child.once('close',code=>{
   clearTimeout(timer);
   if(timed||performance.now()>=deadline)return reject(Object.assign(Error('limit_milliseconds'),{code:'limit_milliseconds'}));
   if(error||code!==0||!response)return reject(Error('archive_worker_failed'));
   if(response.error)return reject(Object.assign(Error(response.error),{code:response.error}));
   resolve(response.page);
  });
  const {name,cursor,limit,mode}=args;
  child.send({source,args:{mode,name,cursor,limit}},e=>{if(e&&!timed){error=e;child.kill('SIGKILL');}});
 });
}
module.exports={isolated};
