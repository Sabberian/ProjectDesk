const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http'),{createHash}=require('node:crypto');
const {encodeWrite,readRequest}=require('../lib/bridge-body.cjs');
test('managed artifact transport preserves fragmented UTF-8 and base64 at the file limit',async t=>{
  const hash=b=>createHash('sha256').update(b).digest('hex');
  const server=http.createServer(async(req,res)=>{
    try{
      const data=await readRequest(req);
      assert.equal(data.tool,'artifact_write');assert.equal(data.action,'agentMutation');
      assert.equal(data.session,'worker');assert.equal(data.args.expectedHash,'previous');
      res.end(hash(Buffer.from(data.args.content,data.args.encoding)));
    }catch(error){res.writeHead(400);res.end(error.message);}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  const url='http://127.0.0.1:'+server.address().port;
  for(const [encoding,bytes] of [['utf8',Buffer.from('Привет🌿\n'.repeat(5000))],['base64',Buffer.alloc(25*1024*1024,211)]]){
    const req=encodeWrite('project','worker',{path:'files/a',encoding,expectedHash:'previous',content:bytes.toString(encoding)});
    const result=await fetch(url,{method:'POST',...req});assert.equal(await result.text(),hash(bytes));
  }
  assert.throws(()=>encodeWrite('p','w',{path:'files/a',content:'x'.repeat(25*1024*1024+1)}),/25 MiB/);
  const control=await fetch(url,{method:'POST',body:'x'.repeat(20001)});assert.equal(control.status,400);
});
