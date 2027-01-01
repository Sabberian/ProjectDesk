const test=require('node:test'),assert=require('node:assert/strict');
const {inherited}=require('../lib/editor-tools.cjs');
test('editor exclusion cannot modify inherited tools for other projects or disable the asset gate',()=>{
 const source={blender:{command:'one'},unityMCP:{command:'two'},Roblox_Studio:{command:'three'},game_asset_pipeline:{command:'gate'},node_repl:{command:'node'}};
 const filtered=inherited(source,true);
 for(const id of ['blender','unityMCP','Roblox_Studio'])assert.deepEqual(filtered[id],{enabled:false});
 assert.equal(filtered.game_asset_pipeline.command,'gate');
 assert.equal(filtered.node_repl.command,'node');
 assert.equal(inherited(source,false).blender.command,'one');
 assert.deepEqual(inherited({},true),{});
});
