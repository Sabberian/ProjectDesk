'use strict';
// A host-side observer. Never signs a runner receipt or approves a review.
const fs=require('node:fs'),path=require('node:path');
const {busy,inspectTree}=require('../profile-archive.cjs');
const {hash}=require('../runner-receipts.cjs');
function check(ok){if(!ok)throw Error('Incomplete or inconsistent game evidence');}
function verifyEvents(id,text){
 const lines=text.trim().split(/\r?\n/);
 check(lines.length===7&&lines[0]==='BEGIN '+id&&lines[1].startsWith('WALK '));
 const walk=Number(lines[1].slice(5));
 check(walk>=0.25&&walk<=4&&lines[2].startsWith('AIM '));
 const angles=lines[2].slice(4).split(' ').map(Number);
 check(angles.length===2&&angles.every(Number.isFinite)&&angles[1]>45&&angles[1]<85);
 check(/^CROUCH_USE BlockPos\{x=-?\d+, y=300, z=-?\d+\}$/.test(lines[3]));
 check(lines.slice(4).join('|')==='INTERRUPTED clear=true|SAVED|REOPENED clear=true');
 return {walk,angles,block:lines[3]};
}
function observe(root,id,run){
 check(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)&&!busy());
 const record=JSON.parse(fs.readFileSync(path.join(root,'ledger',id+'.json')));
 const active=path.join(root,'instances','ProjectDesk-'+id);
 check(record.id===id&&record.active===active&&record.role==='temporary'&&!record.pinned);
 check(run.instance===active&&run.events.length===1&&run.events[0].exitCode===0&&run.events[0].ended>run.events[0].started);
 const tree=inspectTree(active);
 check(tree.worldFiles>0);
 const dir=path.join(active,'.minecraft');
 const events=verifyEvents(id,fs.readFileSync(path.join(dir,'desk-events.txt'),'utf8'));
 check(fs.statSync(path.join(dir,'saves','DeskProbe-'+id,'level.dat')).size>0&&!busy());
 return {events,runHash:hash(run),profile:id,taskId:record.taskId,origin:record.initial.pin,...tree,terminal:true,saved:true,reopened:true};
}
module.exports={verifyEvents,observe};
