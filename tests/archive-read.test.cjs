'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {deflateRawSync} = require('node:zlib');
const {readArchive, limits} = require('../lib/archive-read.cjs');

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const source = bytes => ({origin:'files/sample.jar', bytes, size:bytes.length, sha256:sha(bytes)});
const table = Array.from({length:256}, (_, n) => {
  for (let i = 0; i < 8; i++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n;
});
const crc = b => (~b.reduce((v,x) => (v >>> 8) ^ table[(v ^ x) & 255], -1)) >>> 0;

function zip(...items) {
  const local = [], central = [];
  let pos = 0;
  for (const [path, content = '', compressed = false, declared, tail = ''] of items) {
    const name = Buffer.from(path), bytes = Buffer.from(content);
    const packed = compressed ? Buffer.concat([deflateRawSync(bytes), Buffer.from(tail)]) : bytes;
    const c = Buffer.alloc(46), l = Buffer.alloc(30);
    c.writeUInt32LE(0x02014b50);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(compressed ? 2056 : 2048, 8);
    c.writeUInt16LE(compressed ? 8 : 0, 10);
    c.writeUInt32LE(crc(bytes), 16);
    c.writeUInt32LE(packed.length, 20);
    c.writeUInt32LE(declared ?? bytes.length, 24);
    c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE(pos, 42);
    l.writeUInt32LE(0x04034b50);
    c.copy(l, 4, 6, compressed ? 16 : 28);
    l.writeUInt16LE(name.length, 26);
    local.push(l, name, packed);
    pos += l.length + name.length + packed.length;
    if (compressed) {
      const d = Buffer.alloc(16);
      d.writeUInt32LE(0x08074b50);
      c.copy(d, 4, 16, 28);
      local.push(d);
      pos += 16;
    }
    central.push(c, name);
  }
  const end = Buffer.alloc(22), index = Buffer.concat(central);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(items.length, 8);
  end.writeUInt16LE(items.length, 10);
  end.writeUInt32LE(index.length, 12);
  end.writeUInt32LE(pos, 16);
  return Buffer.concat([...local, index, end]);
}

const list = {mode:'list', limit:1};
const text = {mode:'text', name:'a'};
const reject = (s, code, q = list) => assert.throws(() => readArchive(s, q), {code});
const sample = source(zip(['a', 'A😀Б', true], ['src/X.java', 'class X {}'], ['ф.json', '{}']));

test('list and exact text, including descriptor, SHA and surrogate boundary', () => {
  assert.equal(crc(Buffer.from('123456789')), 0xcbf43926);
  const a = readArchive(sample, list);
  assert.equal(a.source.sha256, sample.sha256);
  assert.equal(a.entries[0].name, 'a');
  const b = readArchive(sample, {...list, cursor:a.next, limit:2});
  assert.deepEqual(b.entries.map(r => r.name), ['src/X.java', 'ф.json']);
  assert.equal(b.next, null);
  const first = readArchive(sample, {...text, limit:2});
  assert.equal(first.text, 'A');
  assert.equal(first.entry.size, 7);
  assert.equal(first.entry.sha256, sha('A😀Б'));
  assert.equal(readArchive(sample, {...text, cursor:first.next}).text, '😀Б');
  assert.equal(readArchive(sample, {...text, name:'ф.json'}).text, '{}');
  assert.equal(readArchive(sample, {...text, name:'src/X.java'}).text, 'class X {}');
  reject(sample, 'invalid_offset', {...text, cursor:{...first.next, offset:2}});
  reject(sample, 'stale_cursor', {...list, cursor:first.next});
  reject(source(zip(['a','new'])), 'stale_cursor', {...text, cursor:first.next});
  reject(sample, 'stale_cursor', {...text, name:'ф.json', cursor:first.next});
  reject(sample, 'limit_list', {...list, limit:65});
  reject(sample, 'missing_file', {...text, name:'A'});
  assert.equal(readArchive(source(zip()), list).total, 0);
});

test('pinned parts, order, missing or corrupt bytes, changed origin', () => {
  const parts = [sample.bytes.subarray(0,7), sample.bytes.subarray(7)]
    .map((bytes,index) => ({bytes, index, size:bytes.length, sha256:sha(bytes)}));
  const s = {...sample, bytes:undefined, parts, origin:'files/index', manifestSha256:sha('fixture')};
  assert.equal(readArchive(s, text).text, 'A😀Б');
  reject({...s, parts:parts.slice(0,1)}, 'parts_size');
  reject({...s, parts:parts.slice().reverse()}, 'invalid_part');
  reject({...s, parts:[undefined, parts[1]]}, 'invalid_part');
  reject({...s, parts:[{...parts[0], bytes:Buffer.alloc(7)}, parts[1]]}, 'part_sha256');
  reject({...s, sha256:sha('wrong')}, 'source_sha256');
  reject({...s, manifestSha256:sha('v2')}, 'stale_cursor', {...list, cursor:readArchive(s,list).next});
  reject({...sample, bytes:undefined}, 'source_size');
  reject({...sample, size:limits.archive+1}, 'limit_archive');
});

test('unsafe names, aliases, collisions and limits', () => {
  for (const path of ['../x','x/./y','x//y','/x','C:x','x\\y','x.','NUL.txt','a\u0000','x\u202e','ａ'])
    reject(source(zip([path])), 'unsafe_name');
  for (const pair of [['x','x'], ['a','A'], ['x/y','x'], ['a','a/b'], ['a/','a/'], ['A/b','a/c'],
    ['ß.json','ẞ.json'], ['ß','SS'], ['ẞ/x','ß/y'], ['ß/','ẞ/']])
    reject(source(zip(...pair.map(n => [n]))), 'ambiguous_name');
  reject(source(zip(['a/'.repeat(limits.depth)+'x'])), 'limit_depth');
  reject(source(zip(['x'.repeat(513)])), 'limit_name');
  reject(source(zip(['a','x',true,10000])), 'limit_ratio');
  reject(source(zip(['a','x',true,limits.entry+1])), 'limit_entry');
});

test('collision keys do not replace exact entry names', () => {
  const s = source(zip(['ẞ.json','ok',true]));
  assert.equal(readArchive(s, list).entries[0].name, 'ẞ.json');
  assert.equal(readArchive(s, {...text, name:'ẞ.json'}).text, 'ok');
  for (const name of ['ß.json','SS.json']) reject(s, 'missing_file', {...text, name});
});

test('deadline takes precedence over a late input error', () => {
  const {performance} = require('node:perf_hooks');
  const original = Object.getOwnPropertyDescriptor(performance, 'now');
  let now = 0;
  Object.defineProperty(performance, 'now', {configurable:true, value:() => now});
  try {
    reject({}, 'invalid_source');
    reject({get origin() { now = limits.milliseconds; return ''; }}, 'limit_milliseconds');
  } finally {
    if (original) Object.defineProperty(performance, 'now', original);
    else delete performance.now;
  }
});

test('index, offsets, flags and integrity', () => {
  function mutate(code, edit, q) {
    const b = zip(['a','x']);
    edit(b, b.readUInt32LE(b.length-6), b.length-22);
    reject(source(b), code, q);
  }
  mutate('limit_entries', (b,c,e) => {b.writeUInt16LE(10001,e+8); b.writeUInt16LE(10001,e+10);});
  mutate('unsupported_zip64', (b,c,e) => b.writeUInt16LE(65535,e+10));
  mutate('directory_bounds', (b,c,e) => b.writeUInt32LE(c+1,e+16));
  mutate('local_bounds', (b,c) => b.writeUInt32LE(1,c+42));
  mutate('local_mismatch', b => b[30]++);
  mutate('local_sizes', b => b[14]++);
  mutate('unsupported_flags', (b,c) => b[c+8] |= 1);
  mutate('unsupported_method_or_version', (b,c) => b[c+10] = 12);
  mutate('unsupported_type', (b,c) => b.writeUInt16LE(0xa000,c+40));
  mutate('entry_crc', b => b[31]++, text);
  const d = zip(['a','x',true]);
  d[d.readUInt32LE(d.length-6)-1] ^= 1;
  reject(source(d), 'unsupported_descriptor');
  reject(source(Buffer.alloc(2)), 'unsupported_eocd');
});

test('actual inflate cap, trailing compressed data and strict text', () => {
  reject(source(zip(['a','hello',true,2])), 'limit_actual_output', text);
  reject(source(zip(['a','x',true,2])), 'actual_size', text);
  reject(source(zip(['a','x',true,1,'!'])), 'trailing_deflate', text);
  reject(source(zip(['a',Buffer.from([255])])), 'invalid_utf8', text);
  reject(source(zip(['a','x\0'])), 'binary_text', text);
  assert.equal(readArchive(source(zip(['a','',true])), text).text, '');
});

test('archive adapter binds ordinary and split sources, respects scope, rejects changed parts',t=>{
 const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
 const {page}=require('../lib/archive-host.cjs');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'pd-archive-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const store={resolve:rel=>path.join(root,rel)},write=(rel,b)=>fs.writeFileSync(store.resolve(rel),b);
 const base='files/example/',data=zip(['src/Value.java','class Value {}'],['src/foo.json','{}',true]);
 fs.mkdirSync(store.resolve(base+'test'),{recursive:true});
 write(base+'sample.jar',data);
 const plain={path:base+'sample.jar',mode:'text',name:'src/Value.java'};
 assert.equal(page(store,plain).text,'class Value {}');
 assert.throws(()=>page(store,{...plain,path:'files/../example/a.jar'}),/invalid_archive_path/);
 const parts=[data.subarray(0,20),data.subarray(20)].map((b,i)=>{
   const p=base+'test/part000'+i;write(p,b);return {path:p,bytes:b.length,offset:i*20,sha256:sha(b)};
 });
 const manifest=Buffer.from(JSON.stringify({archives:[{id:'test',parts,bytes:data.length,sha256:sha(data)}]}));
 const pathName='archive-parts-manifest.json';
 write(base+pathName+'.part0001',manifest);
 write(base+'documents-index.json',JSON.stringify([{path:pathName,bytes:manifest.length,sha256:sha(manifest),parts:1}]));
 const args={path:base+'documents-index.json',archiveId:'test',mode:'text',name:'src/foo.json'};
 assert.equal(page(store,args,{paths:['files/example']}).text,'{}');
 assert.throws(()=>page(store,args,{paths:[args.path]}),/archive_outside_scope/);
 write(parts[0].path,Buffer.alloc(20));assert.throws(()=>page(store,args),/part_sha256/);
 fs.unlinkSync(store.resolve(parts[0].path));assert.throws(()=>page(store,args),/ENOENT/);
});

test('archive deadline stops a blocked child and the host remains responsive',async t=>{
 const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
 const {isolated}=require('../lib/archive-deadline.cjs');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'pd-deadline-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const file=path.join(root,'stall.cjs'),pid=path.join(root,'pid');
 fs.writeFileSync(file,"require('fs').writeFileSync("+JSON.stringify(pid)+",String(process.pid));Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,5000)");
 let ticks=0;
 const timer=setInterval(()=>ticks++,25);
 try{await assert.rejects(isolated(source(zip(['a'])),{mode:'list'},file),{code:'limit_milliseconds'});}
 finally{clearInterval(timer);}
 assert.ok(ticks>1);
 assert.throws(()=>process.kill(Number(fs.readFileSync(pid,'utf8')),0),{code:'ESRCH'});
 assert.equal((await isolated(source(zip(['a','abc',true])),{name:'a',mode:'text'})).text,'abc');
});

test('documentary MCP returns pinned text from split parts after refusing damaged input',async t=>{
 const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
 const {Client}=require('@modelcontextprotocol/sdk/client/index.js'),{StdioClientTransport}=require('@modelcontextprotocol/sdk/client/stdio.js');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'pd-archive-mcp-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const store=new (require('../lib/store.cjs').Store)(root);store.create('Archive fixture');
 const base='files/example/',data=zip(['src/foo.json','{"confirmed":true}',true]);
 const write=(rel,b)=>fs.writeFileSync(store.resolve(rel),b);
 fs.mkdirSync(store.resolve(base+'test'),{recursive:true});
 const parts=[data.subarray(0,20),data.subarray(20)].map((b,i)=>{
   const p=base+'test/part000'+i;write(p,b);return {path:p,bytes:b.length,offset:i*20,sha256:sha(b)};
 });
 const manifest=Buffer.from(JSON.stringify({archives:[{id:'test',parts,bytes:data.length,sha256:sha(data)}]}));
 const file='archive-parts-manifest.json';
 write(base+file+'.part0001',manifest);
 write(base+'documents-index.json',JSON.stringify([{path:file,bytes:manifest.length,sha256:sha(manifest),parts:1}]));
 const args={path:base+'documents-index.json',archiveId:'test',mode:'text',name:'src/foo.json'};
 const client=new Client({name:'archive-test',version:'1'});
 await client.connect(new StdioClientTransport({command:process.execPath,args:[path.resolve(__dirname,'../mcp.cjs'),root],env:{PROJECT_DESK_ROLE:'worker:documentary'}}));
 try{
  const read=()=>client.callTool({name:'archive_read',arguments:args});
  write(parts[0].path,Buffer.alloc(20));
  assert.ok((await read()).isError);
  write(parts[0].path,data.subarray(0,20));
  const result=await read();
  assert.ok(!result.isError,result.content[0].text);
  assert.match(result.content[0].text,/confirmed/);
 }finally{await client.close();}
});

test('release ZIP hashes actual config and documentation bytes before publishing, then accepts corrected metadata', {skip:process.platform!=='win32'}, async t=>{
 const fs=require('node:fs'),path=require('node:path');
 const folder=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'pd-release-'));
 t.after(()=>fs.rmSync(folder,{recursive:true,force:true,maxRetries:3}));
 const exe=path.join(folder,'ArchiveProof.exe');
 require('../scripts/compile-snapshot.cjs').compile(exe,true);
 const {inspect,compare}=require('../lib/archive-proof.cjs');
 const items=[['README.txt','updated text'],['instance.cfg','new value'],['mods/один.jar','stable jar']];
 const bytes=zip(...items);
 fs.writeFileSync(path.join(folder,'pack.zip'),bytes);
 const files=items.map(([path,text])=>({path,sha256:sha(text)}));
 const save=files=>fs.writeFileSync(path.join(folder,'release-sha256.json'),JSON.stringify({archive:'pack.zip',files}));
 save(files.map((item,i)=>i===2?item:{...item,sha256:sha('old')}));
 await assert.rejects(inspect(folder,exe),e=>['README.txt','instance.cfg',sha('old'),sha('new value'),sha('updated text')].every(x=>e.message.includes(x)));
 save(files);assert.deepEqual(await inspect(folder,exe),{archive:'pack.zip',files:3,sha256:sha(bytes)});
 save(files.slice(1));await assert.rejects(inspect(folder,exe),/README.txt/);
 assert.throws(()=>compare([...files,...files],files),/Повтор/);
 assert.throws(()=>compare(files,[{path:'../other',sha256:sha('')}]),/путь/);
});

test('NeoForge inspection binds versions, nested libraries, existing mechanics and paths',t=>{
 const {fits,scoped}=require('../lib/pack-check.cjs'),fs=require('fs'),path=require('path');
 const dir=fs.mkdtempSync(path.join(require('os').tmpdir(),'pd-mod-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const file=path.join(dir,'sample.jar'),store={resolve:()=>file},runtime={minecraft:'1.21.1',neoforge:'21.1.268',javafml:'4',side:'CLIENT'};
 const jar=(id,suffix='')=>['META-INF/neoforge.mods.toml','modLoader="javafml"\nloaderVersion="[4,)"\n[[mods]]\nmodId="'+id+'"\nversion="1.1.1"\n'+suffix];
 const nested=zip(jar('inner')),name='META-INF/jarjar/inner.jar';
 const bytes=zip(jar('sample','[[dependencies.sample]]\nmodId="inner"\nversionRange="[1,2)"\nside="BOTH"'),[name,nested],['META-INF/jarjar/metadata.json',JSON.stringify({jars:[{path:name}]})],['assets/sample/models/item/grate.json','{}'],['sample/Grate.class','x']);
 fs.writeFileSync(file,bytes);
 const row={path:'files/sample.jar',sha256:sha(bytes)},feature={id:'sample:grate',classes:['Grate'],sha256:row.sha256,receipt:'test'};
 const check=(item=feature)=>scoped(store,{runtime,features:[item],files:[row]},{paths:['files']});
 assert.equal(check().ready,true);
 assert.equal(check().inputs[0].features[0].status,'verify-existing');
 assert.equal(check({...feature,classes:['Other']}).inputs[0].features[0].status,'partial');
 assert.equal(check({...feature,id:'sample:missing',classes:['Missing']}).inputs[0].features[0].status,'not-found');
 assert.equal(check({...feature,sha256:'1'.repeat(64)}).inputs[0].features[0].receipt,null);
 runtime.javafml='3';assert.equal(check().issues[0].reason,'wrong-version');
 assert.equal(fits('1.21.1','[1.21, 1.21.1]'),true);
 assert.equal(fits('1.21.1','[1.21,1.21.1)'),false);
 assert.throws(()=>scoped(store,{runtime,files:[row]},{paths:['files/another']}),/outside_scope/);
 fs.appendFileSync(file,'x');assert.equal(check().issues[0].detail,'changed-input');
});

test('recipe records missing dependency before command or probe',async t=>{
 const fs=require('fs'),path=require('path'),{Store}=require('../lib/store.cjs'),{Builds}=require('../lib/builds.cjs');
 const dir=fs.mkdtempSync(path.join(require('os').tmpdir(),'pd-check-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const s=new Store(dir+'/project');s.create('Pack check');fs.mkdirSync(s.resolve('files/src'));
 const bytes=zip(['META-INF/neoforge.mods.toml','modLoader="javafml"\nloaderVersion="[4,)"\n[[mods]]\nmodId="sample"\nversion="1.1.1"\n[[dependencies.sample]]\nmodId="absent"\ntype="required"\nside="BOTH"']);
 fs.writeFileSync(s.resolve('files/src/a.jar'),bytes);
 const b=new Builds({binary:()=>assert.fail('preflight should stop before launch'),nodePath:process.execPath});
 const job=await b.start(s,{id:'check',name:'test',command:'$node',source:'files/src',packCheck:{runtime:{side:'CLIENT',javafml:'4',minecraft:'1.21.1',neoforge:'21.1.268'},files:[{path:'a.jar',sha256:sha(bytes)}]}}).done;
 assert.equal(job.status,'failed');assert.equal(b.list(s)[0].packCheck.issues[0].id,'absent');assert.equal(job.startedAt,undefined);
});
