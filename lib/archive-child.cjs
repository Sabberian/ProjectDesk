'use strict';
const {readArchive}=require('./archive-read.cjs');
process.once('message',({source,args})=>{
 let message;
 try{message={page:readArchive(source,args)};}
 catch(e){message={error:/^[a-z_0-9]+$/.test(e.code||'')?e.code:'invalid_archive'};}
 process.send(message,()=>process.disconnect());
});
