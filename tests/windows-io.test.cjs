'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const source = fs.readFileSync(path.join(__dirname,'../scripts/windows-io.cjs'),'utf8');
let passed=0;
function fixture(result='32', platform='win32', systemRoot='C:\\Windows') {
  const calls=[];
  const box={ module:{exports:{}}, Buffer, process:{platform,env:{SystemRoot:systemRoot}}, require(id) {
    if(id==='node:path')return path;
    if(id==='node:fs')return {
      lstatSync:()=>({isSymbolicLink:()=>false,isFile:()=>true,isDirectory:()=>false,nlink:1,size:149404826}),
      realpathSync:{native:p=>p},
      createReadStream:(p,opts)=>{calls.push({stream:p,opts});return 'stream-stub';}
    };
    assert.equal(id,'node:child_process');
    return {execFileSync:(exe,args,opts)=>{calls.push({exe,args,opts});if(result instanceof Error)throw result;return result;}};
  }};
  vm.runInNewContext(source,box);
  return {api:box.module.exports,calls};
}
(async()=>{
  for(const [result,reparse] of [['32',false],['1056',true],['1024',true]]) {
    const f=fixture(result), io=f.api.windowsIO(), p='D:\\Input\\test.zip';
    const meta=await io.inspect(p);assert.equal(meta.reparse,reparse);
    assert.equal(f.calls[0].exe,'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
    assert.equal(f.calls[0].opts.windowsHide,true);assert.equal(f.calls[0].opts.timeout,10000);
    assert.equal(f.calls[0].args[0],'-NoProfile');assert.equal(f.calls[0].args[1],'-NonInteractive');
    assert.ok(f.calls[0].args[3].includes(Buffer.from(p).toString('base64')));
    assert.equal(io.chunks(p),'stream-stub');assert.equal(f.calls[1].opts.highWaterMark,65536);
    passed++;
  }
  for(const result of ['', 'NaN','-1','9007199254740992','32\nWARNING',new Error('ETIMEDOUT')]) {
    const f=fixture(result);await assert.rejects(()=>f.api.windowsIO().inspect('D:\\Input\\test.zip'));passed++;
  }
  for(const [platform,systemRoot] of [['linux','C:\\Windows'],['win32',undefined],['win32','relative'],['win32','C:\\Windows;evil']]) {
    const f=fixture('32',platform,systemRoot===undefined?'':systemRoot);
    assert.throws(()=>f.api.windowsIO());assert.equal(f.calls.length,0);passed++;
  }
  console.log(JSON.stringify({passed,failed:0,scope:'WINDOWS_IO_MOCKS_ONLY',processesSpawned:0,archiveReads:0}));
})().catch(e=>{console.error(e);process.exitCode=1;});
