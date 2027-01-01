const {spawn}=require('node:child_process');
const {readLines,MAX_FRAME_BYTES}=require('./bounded-lines.cjs');
const {EventEmitter}=require('node:events');
class Codex extends EventEmitter {
  constructor(binary='codex',args=[],{cwd,home,prepareHome}={}) { super(); this.binary=binary; this.args=args; this.cwd=cwd; this.home=home; this.prepareHome=prepareHome; this.pending=new Map(); this.seq=0; }
  launch(){if(process.env.PROJECT_DESK_TEST_MODE==='1'&&process.env.PROJECT_DESK_TEST_FIXTURE)return spawn(process.execPath,[process.env.PROJECT_DESK_TEST_FIXTURE],{cwd:this.cwd,windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,ELECTRON_RUN_AS_NODE:'1'}});const route=require('./proxy.cjs').codexEnvironment();this.proxySource=route.source;if(route.source==='windows-unsupported')throw Error('Включён системный прокси Windows, но его формат не поддерживается. Проверь настройки прокси.');const args=['app-server','--listen','stdio://',...this.args];
    if(this.home){this.prepareHome?.();route.env.CODEX_HOME=this.home;route.env.CODEX_SQLITE_HOME=this.home;args.push('-c','sqlite_home='+JSON.stringify(this.home));}
    return spawn(this.binary,args,{cwd:this.cwd,windowsHide:true,stdio:['pipe','pipe','pipe'],env:route.env});}
  async connect() {
    if(this.ready) return this.ready;
    this.ready=(async()=>{
      this.consentTrace=require('./consent-trace.cjs').diagnosticTrace()?.connection();
      const launchStarted=Date.now(),child=this.child=this.launch();
      child.deskSession={id:require('node:crypto').randomUUID(),launchStarted,launchEnded:Date.now()};
      child.on('error',e=>{if(this.child===child)this.fail(e);});
      child.on('exit',(code)=>{if(this.child!==child)return;this.reader?.close();this.fail(Error(`Codex завершился (${code})`));this.emit('disconnected');});
      child.stderr.on('data',()=>{});child.stdin.on('error',e=>{if(this.child===child)this.fail(e);});
      this.reader=readLines(child.stdout,{onLine:line=>{if(this.child!==child)return;try {this.receive(JSON.parse(line));} catch(e) {this.emit('protocolError',e.message);}},onFailure:error=>{if(this.child!==child)return;this.emit('protocolError',error.message);this.fail(error);this.closeTree();}});
      const init=await this.call('initialize',{clientInfo:{name:'project_desk',version:require('../package.json').version,title:'Project Desk'},capabilities:{}});
      this.notify('initialized',{}); return init;
    })();
    try {return await this.ready;} catch(e){this.closeTree();this.ready=null;throw e;}
  }
  receive(m) {
    if(this.guard&&m.method==='command/exec/outputDelta'){
      try{this.guard.accept(m.params);}
      catch(error){this.fail(error);this.closeTree();}
      return;
    }
    if(m.method==='mcpServer/elicitation/request')this.consentTrace?.received(m);
    if(m.method==='serverRequest/resolved')this.consentTrace?.record('resolved',m.params?.requestId);
    if(m.id!=null && !m.method) { const p=this.pending.get(m.id); if(p){clearTimeout(p.timer);this.pending.delete(m.id);m.error?p.reject(Error(m.error.message)):p.resolve(m.result);} }
    else if(m.id!=null) this.emit('request',m);
    else this.emit('notification',m);
  }
  write(m) { if(!this.child?.stdin?.writable) throw Error('Нет подключения к Codex');const frame=JSON.stringify(m)+'\n',bytes=Buffer.byteLength(frame);if(bytes>MAX_FRAME_BYTES||(this.child.stdin.writableLength||0)+bytes>MAX_FRAME_BYTES)throw Error('Буфер отправки Codex заполнен или сообщение слишком велико. Действие не отправлено.');this.child.stdin.write(frame); }
  call(method,params={},timeoutMs=60000,binding) {
    if(binding){
      if(this.guard||method!=='command/exec')throw Error('Invalid diagnostic runner');
      const {WriterGuard}=require('./writer-guard.cjs');
      const guard=this.guard=new WriterGuard(params,binding,p=>this.emit('notification',{method:'command/exec/outputDelta',params:p}));
      return this.call(method,guard.request,timeoutMs).then(r=>guard.finish(r));
    }
    return new Promise((resolve,reject)=>{const id=++this.seq; const timer=setTimeout(()=>{this.pending.delete(id);this.emit('timeout',{method});reject(Object.assign(Error(`Нет ответа: ${method}`),{code:'CODEX_RPC_TIMEOUT',method}));},timeoutMs); this.pending.set(id,{resolve,reject,timer}); try{this.write({id,method,params});}catch(e){clearTimeout(timer);this.pending.delete(id);reject(e);} }); }
  notify(method,params) {this.write({method,params});}
  respond(id,result) {this.write({id,result});this.consentTrace?.record('write',id,result);}
  fail(e) {this.consentTrace?.disconnect();for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(e);} this.pending.clear();this.ready=null;}
  close() {this.closeTree();}
  closeTree() {
    if(!this.guard)return this.closeTransport();
    if(!this.writerClosed){
      this.writerClosed=this.guard.close();
      this.closeTransport();
    }
    return this.writerClosed;
  }
  closeTransport() {
    this.reader?.close();this.reader=null;
    this.fail(Error('Соединение Codex закрыто'));
    if(!this.child?.pid||this.child.exitCode!=null||this.child.signalCode!=null)return;
    if(process.platform==='win32'){try{require('node:child_process').execFileSync('taskkill.exe',['/PID',String(this.child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore',timeout:10000});return;}catch{}}
    this.child.kill();
  }
}
module.exports={Codex};
