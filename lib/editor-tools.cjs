'use strict';
// Preserve explicitly attached project connections. Only filter inherited
// editor bridges, leaving the serial workload gate and Node tools untouched.
const editors=['blender','unityMCP','Roblox_Studio'];
function inherited(connections,skip){
 if(!skip)return connections;
 const out={...connections};
 for(const id of editors)if(Object.hasOwn(out,id))out[id]={enabled:false};
 return out;
}
module.exports={inherited};
