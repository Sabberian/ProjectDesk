const test=require('node:test'),assert=require('node:assert/strict');
const {text}=require('../lib/limited-response.cjs');
test('network metadata byte limit preserves split Unicode and cancels oversized streams',async()=>{
 const bytes=Buffer.from('Привет'),stream=new ReadableStream({start(c){c.enqueue(bytes.subarray(0,3));c.enqueue(bytes.subarray(3));c.close();}});
 assert.equal(await text(new Response(stream),bytes.length),'Привет');
 let cancelled=false,reads=0;const huge=new ReadableStream({pull(c){reads++;c.enqueue(new Uint8Array(100));},cancel(){cancelled=true;}});
 await assert.rejects(text(new Response(huge),50),/размер/);assert.equal(cancelled,true);assert.ok(reads<=2);assert.equal(huge.locked,false);
 await assert.rejects(text(new Response(null),20),/Пустой/);
});
