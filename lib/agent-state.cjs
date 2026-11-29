function completedRuntime(agent,turn){return {threadId:agent.threadId,status:turn.status==='completed'&&!agent.stopRequested?'idle':'paused',reason:agent.stopRequested?agent.stopReason:turn.error?.message};}
function ownsConnection(agent,current){return !agent.resetting&&current===agent;}
module.exports={completedRuntime,ownsConnection};
