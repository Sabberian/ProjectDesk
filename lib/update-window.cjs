'use strict';
const {randomUUID}=require('node:crypto');
// Admission only. Never change enabled, paused, cancellation or user decisions.
class UpdateWindow{
 constructor({blockers,begin,changed,interval=1250}){
  Object.assign(this,{blockers,begin,changed,interval});this.current=null;
 }
 reserve(mode,value){
  if(this.current)throw Error('Окно обслуживания уже занято');
  const id=randomUUID();this.current={id,mode,value,waiting:null};
  this.error=null;this.tick(id);return {id};
 }
 tick(id){
  const item=this.current;if(!item||item.id!==id)return;
  try{
   const waiting=this.blockers();
   if(waiting.length){
    if(JSON.stringify(item.waiting)!==JSON.stringify(waiting)){item.waiting=waiting;this.changed();}
    if(this.current===item)this.timer=setTimeout(()=>this.tick(id),this.interval);
    return;
   }
   // begin schedules preparation as a microtask; do not admit a queued
   // turn between the last idle check and the synchronous freeze.
   this.current=null;this.begin(item.mode,item.value);
  }catch(e){this.current=null;this.error=e.message;}
  this.changed();
 }
 cancel(id){
  if(!this.current||this.current.id!==id)throw Error('Ожидание уже завершено');
  clearTimeout(this.timer);this.current=null;this.changed();return true;
 }
 view(status){return {...status,reservation:this.current,busy:!!this.current||status.busy,error:this.error||status.error};}
}
module.exports={UpdateWindow};
