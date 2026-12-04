'use strict';
const fs=require('node:fs'),path=require('node:path');
function fail(code){throw Object.assign(Error(code),{code});}
function relative(value){
  if(typeof value!=='string'||value.length>1024||!value.startsWith('files/')||
    /[\\:\x00-\x1f\x7f<>"|?*%]/.test(value))fail('invalid_path');
  const parts=value.split('/');
  if(parts.length>40||parts.some(p=>!p||p==='.'||p==='..'||/[. ]$/.test(p)||
    /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(p)||
    ['.git','node_modules','dist'].includes(p.toLowerCase())||
    p.toLowerCase().startsWith('.artifact-copy-')))fail('invalid_path');
  if(['imported-chat','.reviews'].includes(parts[1].toLowerCase()))fail('reserved_path');
  return value;
}
function covered(p,scopes){
  return Array.isArray(scopes)&&scopes.some(s=>typeof s==='string'&&
    (s==='.'||p.toLowerCase()===s.toLowerCase()||p.toLowerCase().startsWith(s.toLowerCase()+'/')));
}
function same(a,b){return path.resolve(a).toLowerCase()===path.resolve(b).toLowerCase();}
function inside(root,p){const r=path.relative(root,p);return !r||(!path.isAbsolute(r)&&r!=='..'&&!r.startsWith('..'+path.sep));}
function stat(p){try{return fs.lstatSync(p);}catch(e){if(e.code==='ENOENT')return null;throw e;}}
function ancestors(p){
  let at=path.resolve(p);
  for(;;){const s=stat(at);if(s&&s.isSymbolicLink())fail('link_path');
    const parent=path.dirname(at);if(parent===at)break;at=parent;}
}
function rootCheck(root){
  if(!path.isAbsolute(root))fail('invalid_root');
  ancestors(root);const s=fs.lstatSync(root);
  if(!s.isDirectory()||!same(fs.realpathSync(root),root))fail('aliased_root');
}
function checked(root,rel,{missing=false,links=1}={}){
  relative(rel);rootCheck(root);
  const target=path.resolve(root,rel);if(!inside(root,target))fail('outside_root');
  ancestors(target);let parent=path.dirname(target);
  while(!stat(parent))parent=path.dirname(parent);
  if(!inside(fs.realpathSync(root),fs.realpathSync(parent))||!same(fs.realpathSync(parent),parent))fail('outside_or_aliased_parent');
  const s=stat(target);
  if(!s){if(missing)return target;fail('missing_file');}
  if(!s.isFile()||s.nlink!==links)fail('not_regular_single_link');
  if(!inside(fs.realpathSync(root),fs.realpathSync(target))||!same(fs.realpathSync(target),target))fail('outside_or_aliased_file');
  return target;
}
function parents(root,rel){
  relative(rel);rootCheck(root);let at=root;
  for(const part of rel.split('/').slice(0,-1)){
    at=path.join(at,part);ancestors(at);
    try{fs.mkdirSync(at);}catch(e){if(e.code!=='EEXIST')throw e;}
    const s=fs.lstatSync(at);if(!s.isDirectory()||s.isSymbolicLink()||
      !inside(fs.realpathSync(root),fs.realpathSync(at))||!same(fs.realpathSync(at),at))fail('unsafe_parent');
  }
}
module.exports={fail,relative,covered,same,inside,stat,ancestors,rootCheck,checked,parents};
