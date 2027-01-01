const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net');
const {Broker,ServiceClient,endpoint}=require('../lib/service-rpc.cjs');
test('local RPC rejects malformed credentials and never replays an unconfirmed mutation',async t=>{const home=fs.mkdtempSync(path.join(os.tmpdir(),'desk-rpc-'));let count=0,release;const handlers=new Map([['increment',()=>{count++;return new Promise(resolve=>release=resolve);} ],['count',()=>count]]),broker=await new Broker(home,handlers).start(),client=new ServiceClient(home);t.after(()=>{client.close();broker.close();fs.rmSync(home,{recursive:true,force:true});});await new Promise((resolve,reject)=>{const socket=net.createConnection(endpoint(home));socket.on('error',()=>{});socket.on('connect',()=>socket.write(JSON.stringify({token:'é'.repeat(64),hello:true})+'\n'));socket.on('close',resolve);setTimeout(()=>{socket.destroy();reject(Error('Invalid credentials were not rejected'));},2000).unref();});await client.connect();const result=client.call('increment');await new Promise(resolve=>setTimeout(resolve,30));client.close();await assert.rejects(result,/Результат действия не подтверждён/);release('done');await client.connect();assert.equal(await client.call('count'),1);assert.equal(count,1);});


test('a stalled UI cannot grow the service outbound buffer or delay another UI',t=>{
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'desk-rpc-backpressure-'));t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
 const broker=new Broker(home,new Map());let serialized=0,stalledWrites=0;const received=[];
 const stalled={writableLength:24*1024*1024,destroyed:false,destroy(){this.destroyed=true;},write(){stalledWrites++;}},healthy={writableLength:0,destroyed:false,destroy(){this.destroyed=true;},write(frame){received.push(JSON.parse(frame));}};
 broker.clients.add(stalled);broker.clients.add(healthy);broker.broadcast('delta',{toJSON(){serialized++;return {text:'latest'};}});
 assert.equal(stalled.destroyed,true);assert.equal(stalledWrites,0);assert.equal(healthy.destroyed,false);assert.deepEqual(received,[{event:'delta',data:{text:'latest'}}]);assert.equal(serialized,1);
 broker.broadcast('status',{state:'paused'});assert.equal(stalledWrites,0);assert.equal(received[1].data.state,'paused');
});

test('status clients cannot receive desktop dialogs', async t => {
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'desk-rpc-ui-'));
  const broker=await new Broker(home,new Map()).start();
  const desktop=new ServiceClient(home,{
    ui(method) {
      assert.equal(method,'openDialog');
      return {canceled:true};
    }
  });
  const reader=new ServiceClient(home);
  t.after(()=>{
    reader.close();
    desktop.close();
    broker.close();
    fs.rmSync(home,{recursive:true,force:true});
  });
  await desktop.connect();
  await reader.connect();
  assert.deepEqual(await broker.requestUI('openDialog',{}),{canceled:true});
  desktop.close();
  await new Promise(resolve=>desktop.socket.once('close',resolve));
  await assert.rejects(broker.requestUI('openDialog',{}),/откройте Project Desk/);
});

test('desktop presence excludes automation clients with a dialog callback',async t=>{
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'desk-rpc-window-'));
 const broker=await new Broker(home,new Map()).start();
 const cli=new ServiceClient(home,{ui:()=>{}}),desktop=new ServiceClient(home,{desktop:true});
 t.after(()=>{cli.close();desktop.close();broker.close();fs.rmSync(home,{recursive:true,force:true});});
 await cli.connect();
 assert.equal(broker.hasDesktop(),false);
 await desktop.connect();
 assert.equal(broker.hasDesktop(),true);
 const closed=new Promise(resolve=>[...broker.clients].find(s=>s.desktop).once('close',resolve));
 desktop.close();await closed;
 assert.equal(broker.hasDesktop(),false);
});
