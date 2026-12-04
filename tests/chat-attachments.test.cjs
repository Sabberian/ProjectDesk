const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {Store}=require('../lib/store.cjs'),attachments=require('../lib/chat-attachments.cjs');
test('pasted image persists and becomes a native image input without allowing escape paths',t=>{
 const base=path.resolve(__dirname,'../.work');fs.mkdirSync(base,{recursive:true});const root=fs.mkdtempSync(path.join(base,'attachment-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const s=new Store(path.join(root,'project'));s.create('Attachments');
 const image='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGMIqjrwHwAFOgKMKldu7gAAAABJRU5ErkJggg==';
 const relative=attachments.saveImage(s,image),text='Look at [image]('+relative+')';assert.deepEqual(attachments.inputs(s,text),[{type:'localImage',path:s.resolve(relative)}]);
 assert.deepEqual(attachments.inputs(s,text+'\n'+text),attachments.inputs(s,text));
 const spaced=path.join(root,'my image.png');fs.writeFileSync(spaced,Buffer.from(image,'base64'));const imported=attachments.importFiles(s,[spaced])[0];assert.deepEqual(attachments.inputs(s,'[image]('+imported.split('/').map(encodeURIComponent).join('/')+')'),[{type:'localImage',path:s.resolve(imported)}]);
 assert.throws(()=>attachments.saveImage(s,'bm90IGFuIGltYWdl'),/Некорректное/);
 assert.throws(()=>attachments.inputs(s,'[escape](files/attachments/00000000-0000-0000-0000-000000000000/../../../../outside.png)'),/предел|путь|Недопустимый/i);
 const file=path.join(root,'file (one).txt');fs.writeFileSync(file,'original');const a=attachments.importFiles(s,[file])[0],b=attachments.importFiles(s,[file])[0];assert.notEqual(a,b);assert.equal(fs.readFileSync(s.resolve(a),'utf8'),'original');assert.ok(!a.includes('('));assert.deepEqual(attachments.inputs(s,'[text]('+a+')'),[]);
});
test('message attachments resolve from the project despite an older broad worker worktree',t=>{
 const root=fs.mkdtempSync(path.resolve(__dirname,'../.work/attachment-delivery-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const s=new Store(path.join(root,'project'));s.create('Delivery');const workerRoot=path.join(root,'worker');fs.mkdirSync(workerRoot);
 const worker=require('../lib/workspaces.cjs').mapStore(new Store(s.root),{path:workerRoot,paths:['.']});
 const relative=attachments.saveImage(s,'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGMIqjrwHwAFOgKMKldu7gAAAABJRU5ErkJggg==');
 assert.equal(fs.existsSync(worker.resolve(relative)),false);
 const result=attachments.delivery(s,'[new image]('+relative+')');assert.equal(result.images[0].path,s.resolve(relative));assert.ok(result.context.includes(JSON.stringify(s.resolve(relative))));
 assert.throws(()=>attachments.delivery(s,'[bad](files/attachments/00000000-0000-0000-0000-000000000000/../../project.json)'),/путь/i);
 assert.throws(()=>attachments.delivery(s,'[missing](files/attachments/00000000-0000-0000-0000-000000000000/missing.txt)'),/ENOENT/);
});
test('preview inspects bounded headers and rejects unsafe dimensions and paths',t=>{
 const {metadata,dimensions}=require('../lib/attachment-preview.cjs'),root=fs.mkdtempSync(path.resolve(__dirname,'../.work/attachment-preview-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const s=new Store(path.join(root,'project'));s.create('Preview');
 const relative=attachments.saveImage(s,'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGMIqjrwHwAFOgKMKldu7gAAAABJRU5ErkJggg==');assert.equal(metadata(s,relative).preview,true);
 const bytes=fs.readFileSync(s.resolve(relative));bytes.writeUInt32BE(100000,16);fs.writeFileSync(s.resolve(relative),bytes);assert.equal(metadata(s,relative).preview,false);
 assert.throws(()=>metadata(s,'project.json'),/путь/);assert.throws(()=>metadata(s,relative+'/../image.png'),/путь/);
 assert.equal(dimensions(Buffer.from([255,216,255,192,0,0])),null);
 const webp=Buffer.alloc(30);webp.write('RIFF');webp.write('WEBP',8);webp.write('VP8X',12);webp.writeUIntLE(63,24,3);webp.writeUIntLE(31,27,3);assert.deepEqual(dimensions(webp),[64,32]);
});
