'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const {config,verify}=require('../lib/jdk-probe.cjs');
const files=[{path:'libs/a.jar',sha256:'a'.repeat(64)}];
const r={command:path.resolve('bin/javac.exe'),args:['-proc:none','-cp','libs/a.jar','-d','out','A.java'],output:'out'};
test('only exact jar and source paths on admitted isolated compiler',()=>{
 assert.deepEqual(config(r,files),files);verify(files,files);
 for(const name of ['C:/a.jar','../a.jar','lib/*','@args','a.jar'+path.delimiter+'a.jar','lib//a.jar','./lib.jar']){
  assert.throws(()=>config({...r,args:['-proc:none','-cp',name]},[{...files[0],path:name}]));
 }
 for(const change of [{local:true},{network:true},{command:'fakejavac'},{args:r.args.slice(1)},{args:[...r.args,'@a']},{args:[...r.args,'--class-path=evil.jar']}]){
  assert.throws(()=>config({...r,...change},files));
 }
 assert.throws(()=>verify(files,[]));assert.throws(()=>verify(files,[{...files[0],sha256:'b'.repeat(64)}]));
});
