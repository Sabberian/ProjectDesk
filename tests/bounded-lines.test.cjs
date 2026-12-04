const test=require('node:test'),assert=require('node:assert/strict'),{PassThrough}=require('node:stream');
const {readLines}=require('../lib/bounded-lines.cjs'),{Codex}=require('../lib/codex.cjs');
test('bounded framing preserves split Unicode, CRLF and final non-newline frame',async()=>{
 const input=new PassThrough(),lines=[],failures=[],reader=readLines(input,{maxBytes:100,onLine:line=>lines.push(line),onFailure:e=>failures.push(e)}),bytes=Buffer.from('ёжик 😀\r\nsecond\nlast');
 for(let i=0;i<bytes.length;i++)input.write(bytes.subarray(i,i+1));input.end();await new Promise(r=>input.on('end',r));
 assert.deepEqual(lines,['ёжик 😀\r','second','last']);assert.deepEqual(failures,[]);assert.equal(reader.pendingBytes,0);
});
test('an unfinished oversized frame fails once and releases accumulated chunks',()=>{
 const input=new PassThrough(),lines=[],failures=[],reader=readLines(input,{maxBytes:16,onLine:line=>lines.push(line),onFailure:e=>failures.push(e)});
 input.write(Buffer.alloc(16,65));assert.equal(reader.pendingBytes,16);input.write(Buffer.from('B\nnext\n'));assert.equal(failures.length,1);assert.equal(failures[0].code,'CODEX_FRAME_LIMIT');assert.equal(reader.pendingBytes,0);assert.deepEqual(lines,[]);input.destroy();
});
test('a stalled Codex input stream rejects new writes without retaining pending requests',async()=>{
 const client=new Codex();let writes=0;client.child={stdin:{writable:true,writableLength:32*1024*1024,write(){writes++;}}};
 await assert.rejects(client.call('test',{},100),/не отправлено/);assert.equal(writes,0);assert.equal(client.pending.size,0);
});
test('Codex rejects an oversized initialization frame and clears pending requests without replay',async t=>{
 const child=new (require('node:events').EventEmitter)();child.stdin=new PassThrough();child.stdout=new PassThrough();child.stderr=new PassThrough();
 t.after(()=>{child.stdin.destroy();child.stdout.destroy();child.stderr.destroy();});
 const client=new Codex();let launches=0,protocolErrors=0,disconnected=0;
 client.on('protocolError',()=>protocolErrors++);client.on('disconnected',()=>disconnected++);
 t.mock.method(client,'launch',()=>{launches++;setImmediate(()=>{child.stdout.write(Buffer.alloc(require('../lib/bounded-lines.cjs').MAX_FRAME_BYTES+1,65));child.emit('exit',1);});return child;});
 await assert.rejects(client.connect(),e=>e.code==='CODEX_FRAME_LIMIT');assert.equal(launches,1);assert.equal(protocolErrors,1);assert.equal(disconnected,1);assert.equal(client.pending.size,0);assert.equal(client.ready,null);
});
