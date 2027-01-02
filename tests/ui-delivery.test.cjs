'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {patchMetadata}=require('../scripts/ui-delivery.cjs');
const encode=data=>Buffer.from(JSON.stringify(data,null,2));
const source={name:'project-desk',version:'3.0.104',dependencies:{example:'1.0.0'}};
test('UI patch only updates application and root lock version',()=>{
  const lock={...source,packages:{'':source,'node_modules/example':{version:'1.0.0'}}};
  assert.deepEqual(JSON.parse(patchMetadata(encode(source))),{...source,version:'3.0.105'});
  assert.deepEqual(JSON.parse(patchMetadata(encode(lock),true)),{
    ...lock,version:'3.0.105',packages:{...lock.packages,'':{...source,version:'3.0.105'}}
  });
});
test('UI patch rejects foreign metadata and accidental changes to dependency versions',()=>{
  assert.throws(()=>patchMetadata(encode({...source,name:'other'})));
  assert.throws(()=>patchMetadata(encode({...source,version:'3.0.101'})));
  assert.throws(()=>patchMetadata(encode({...source,packages:{'':source,other:{version:source.version}}}),true));
});
