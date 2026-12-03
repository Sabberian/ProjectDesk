// Stream checkpoints contain only unfinished output. Never load a whole chat
// to discover whether one of these messages was already committed.
const {atomic,json}=require('./store.cjs');
function persist(agent,store){
  if(!agent.fragments||!agent.fragmentsDirty)return false;
  atomic(store.resolve('chats/stream.json'),agent.fragments);
  agent.fragmentsDirty=false;
  return true;
}
function recover(store){
  const fragments=json(store.resolve('chats/stream.json'),{});
  const entries=Object.entries(fragments);
  if(!entries.length)return 0;
  let count=0;
  for(const [id,text] of entries){
    if(typeof text!=='string'||!text)continue;
    const old=store.messageById(id);
    if(old&&!old.partial)continue;
    store.appendMessage({id,role:'assistant',text,partial:true});
    count++;
  }
  atomic(store.resolve('chats/stream.json'),{});
  return count;
}
module.exports={persist,recover};
