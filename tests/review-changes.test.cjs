const test=require('node:test'),assert=require('node:assert/strict');
const {changes}=require('../lib/review-changes.cjs');
test('review changes never disclose neighbours or rename sources',()=>{
 const git=(_,a)=>a[0]==='rev-parse'?a[2]:[':000000 100644 000 abc A','files/a/file x',':100644 000000 def 000 D','files/ab/private',''].join('\0');
 const result=changes(git,'.',['files/a']);
 assert.equal(result.outside,1);assert.equal(result.files[0].after,'abc');
 assert.equal(JSON.stringify(result).includes('private'),false);
});

test('pin actual Git contents, deletion, addition and both sides of rename, never adjacent paths',t=>{
 const fs=require('fs'),path=require('path'),crypto=require('crypto');
 const root=fs.mkdtempSync(path.resolve(__dirname,'../.work/diff-read-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:3}));
 const git=(cwd,args)=>{const s=require('../lib/codebase-git.cjs').git(cwd,args);return args.includes('-z')?s:s.trim();};
 const run=(...args)=>git(root,args);
 run('init','-b','staging');
 const write=(name,body)=>fs.writeFileSync(path.join(root,name),body);
 fs.mkdirSync(path.join(root,'files'));
 write('files/fixed','same');
 write('files/unicode','a'.repeat(8191)+'🌐тест');write('files/source','a'.repeat(20000));write('files/removed','previous');write('files/before','renamed');write('files/private','private');
 run('add','.');run('commit','-m','base');run('checkout','-b','goal');
 write('files/unicode',Buffer.from([0,255]));write('files/source','next');write('files/added','added');write('files/private','outside');
 fs.unlinkSync(path.join(root,'files/removed'));fs.renameSync(path.join(root,'files/before'),path.join(root,'files/after'));
 run('add','-A');run('commit','-m','first');
 const api=require('../lib/review-changes.cjs');
 const scope=['unicode','source','removed','added','before','after','fixed','absent'].map(p=>'files/'+p);
 const ref=api.pin(git,root,scope);
 const page=(name,part,offset=0)=>api.read(git,root,scope,ref,{changePath:'files/'+name,part,offset});
 const chunk=opts=>api.read(git,root,scope,ref,{changePath:'files/unicode',part:'before',encoding:'utf8',...opts});
 const first=chunk({}),last=chunk({offset:first.nextOffset,expectedSha256:first.sha256});
 assert.equal(first.pageBytes,8191);assert.equal(last.text,'🌐тест');assert.equal(last.nextOffset,null);
 assert.equal(crypto.createHash('sha256').update(first.text+last.text).digest('hex'),first.sha256);
 assert.equal(crypto.createHash('sha256').update(last.text).digest('hex'),last.pageSha256);
 assert.throws(()=>chunk({offset:8191}));assert.throws(()=>chunk({offset:8191,expectedSha256:'0'.repeat(64)}));
 assert.throws(()=>chunk({part:'after'}));assert.equal(page('unicode','after').pageBytes,2);
 const original=page('source','before'),diff=page('source','diff');
 write('files/source','later');run('add','.');run('commit','-m','later');
 assert.deepEqual(page('source','diff'),diff);
 const text=p=>Buffer.from(p.base64,'base64').toString();
 let full=text(original),next=original.nextOffset;
 while(next!==null){const p=page('source','before',next);full+=text(p);next=p.nextOffset;}
 assert.equal(full,'a'.repeat(20000));assert.equal(crypto.createHash('sha256').update(full).digest('hex'),original.sha256);
 assert.equal(text(page('source','after')),'next');
 assert.equal(text(page('after','after')),'renamed');assert.equal(text(page('before','before')),'renamed');
 assert.equal(page('added','before').missing,true);assert.equal(page('removed','after').missing,true);
 for(const name of ['fixed','absent'])assert.throws(()=>page(name,'after'),/нет записи.*file_read.*SHA-256/);
 assert.throws(()=>page('private','before'),/^Error: Файл недоступен для этого ревью$/);assert.throws(()=>page('source','diff',-1));
 assert.throws(()=>api.read(git,root,['files'],ref,{changePath:'files/private'}));
});
