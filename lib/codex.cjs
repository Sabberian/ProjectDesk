const {spawn}=require('node:child_process');
const readline=require('node:readline');
const {EventEmitter}=require('node:events');
class Codex extends EventEmitter {
  constructor(binary='codex',args=[]) { super(); this.binary=binary; this.args=args; this.pending=new Map(); this.seq=0; }
  launch(){if(process.env.PROJECT_DESK_TEST_MODE==='1'&&process.env.PROJECT_DESK_TEST_FIXTURE)return spawn(process.execPath,[process.env.PROJECT_DESK_TEST_FIXTURE],{windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,ELECTRON_RUN_AS_NODE:'1'}});const route=require('./proxy.cjs').codexEnvironment();this.proxySource=route.source;if(route.source==='windows-unsupported')throw Error('Включён системный прокси Windows, но его формат не поддерживается. Проверь настройки прокси.');return spawn(this.binary,['app-server','--listen','stdio://',...this.args],{windowsHide:true,stdio:['pipe','pipe','pipe'],env:route.env});}
  async connect() {
    if(this.ready) return this.ready;
    this.ready=(async()=>{
      this.child=this.launch();
      this.child.on('error',e=>this.fail(e)); this.child.on('exit',(code)=>{this.fail(Error(`Codex завершился (${code})`));this.emit('disconnected');});
      this.child.stderr.on('data',()=>{});this.child.stdin.on('error',e=>this.fail(e));
      readline.createInterface({input:this.child.stdout}).on('line',line=>{try {this.receive(JSON.parse(line));} catch(e) {this.emit('protocolError',e.message);} });
      const init=await this.call('initialize',{clientInfo:{name:'project_desk',version:require('../package.json').version,title:'Project Desk'},capabilities:{}});
      this.notify('initialized',{}); return init;
    })();
    try {return await this.ready;} catch(e){this.ready=null;throw e;}
  }
  receive(m) {
    if(m.id!=null && !m.method) { const p=this.pending.get(m.id); if(p){clearTimeout(p.timer);this.pending.delete(m.id);m.error?p.reject(Error(m.error.message)):p.resolve(m.result);} }
    else if(m.id!=null) this.emit('request',m);
    else this.emit('notification',m);
  }
  write(m) { if(!this.child?.stdin?.writable) throw Error('Нет подключения к Codex'); this.child.stdin.write(JSON.stringify(m)+'\n'); }
  call(method,params={},timeoutMs=60000) { return new Promise((resolve,reject)=>{const id=++this.seq; const timer=setTimeout(()=>{this.pending.delete(id);this.emit('timeout',{method});reject(Object.assign(Error(`Нет ответа: ${method}`),{code:'CODEX_RPC_TIMEOUT',method}));},timeoutMs); this.pending.set(id,{resolve,reject,timer}); try{this.write({id,method,params});}catch(e){clearTimeout(timer);this.pending.delete(id);reject(e);} }); }
  notify(method,params) {this.write({method,params});}
  respond(id,result) {this.write({id,result});}
  fail(e) {for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(e);} this.pending.clear();this.ready=null;}
  close() {this.child?.kill();}
  closeTree() {if(!this.child?.pid||this.child.exitCode!=null||this.child.signalCode!=null)return;if(process.platform==='win32'){try{require('node:child_process').execFileSync('taskkill.exe',['/PID',String(this.child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore',timeout:10000});return;}catch{}}this.close();}
}
module.exports={Codex};
