const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname,'../desktop.cjs'),'utf8');
const connectCode = source.slice(source.indexOf('function startBackgroundService()'),source.indexOf('const methods='));

function serviceFixture({cold,readyAt}) {
  let now=0;
  let launches=0;
  const client={
    connected:false,
    pid:42,
    async connect() {
      if(now>=readyAt){this.connected=true;return;}
      if(cold&&now===0)throw Object.assign(Error('Missing service pipe'),{code:'ENOENT'});
      now+=10000;
      throw Error('Service handshake timed out');
    }
  };
  const events=[];
  const context=vm.createContext({
    app:{isPackaged:true},client,connecting:null,quitting:false,userStopped:false,
    home:'fixture',process:{env:{},execPath:'fixture.exe'},Date:{now:()=>now},
    spawn(){launches++;return {once(){},unref(){}};},
    setTimeout(callback,delay){now+=delay;callback();},
    send(...event){events.push(event);}
  });
  vm.runInContext(connectCode,context);
  return {connect:()=>context.connect(),launches:()=>launches,events};
}

test('a cold service may take over one minute to become ready without a second spawn',async()=>{
  const fixture=serviceFixture({cold:true,readyAt:110000});
  assert.equal((await fixture.connect()).pid,42);
  assert.equal(fixture.launches(),1);
  const status=fixture.events.filter(([name])=>name==='serviceStatus');
  assert.equal(status.length,1);
  assert.equal(status[0][1].connected,true);
  assert.equal(fixture.events.at(-1),status[0]);
  assert.ok(fixture.events.some(([name,data])=>name==='startupProgress'&&data.phase==='handshake'&&data.elapsedMs>=5000));
  assert.equal(fixture.events.at(-2)[1].phase,'connected');
});

test('a stalled existing service reaches the warm timeout without a duplicate process',async()=>{
  const fixture=serviceFixture({cold:false,readyAt:Infinity});
  await assert.rejects(fixture.connect(),/60/);
  assert.equal(fixture.launches(),0);
});
