// Give follow-up chat messages a warm connection. Pending work always wins.
const CHAT_IDLE_MS=20000;
function releasable(agent,{worker=false,preparing=false}={}){
  const expired=Number.isFinite(agent?.idleSince)&&Date.now()-agent.idleSince>=CHAT_IDLE_MS;
  return !!agent?.client&&(worker||expired)&&!preparing&&!agent.busy&&!agent.starting&&
    !agent.consent&&!agent.question&&!(agent.client.pending?.size)&&
    !Object.keys(agent.fragments||{}).length;
}
function summary(agents){
  let busy=0,idle=0,pendingRequests=0,streamChars=0;
  for(const a of agents.values()){
    if(a.busy||a.starting)busy++;else idle++;
    pendingRequests+=a.client?.pending?.size||0;
    streamChars+=Object.values(a.fragments||{}).reduce((n,s)=>n+s.length,0);
  }
  const m=process.memoryUsage(),mb=n=>Math.round(n/1048576*10)/10;
  return {sampledAt:new Date().toISOString(),servicePid:process.pid,
    service:{rssMB:mb(m.rss),heapUsedMB:mb(m.heapUsed),heapTotalMB:mb(m.heapTotal),externalMB:mb(m.external)},
    agents:{resident:agents.size,busy,idle,pendingRequests,streamChars}};
}
module.exports={releasable,summary};
