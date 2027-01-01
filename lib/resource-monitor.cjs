const os = require('node:os');
const { execFile } = require('node:child_process');

class ResourceMonitor {
  constructor() {
    this.samples=[];
    this.gpu = null;
    this.cpuUsage = null;
    this.previous = this.cpuTimes();
    this.timer = setInterval(() => this.sample(), 3000);
    this.timer.unref();
    this.sample();
  }

  cpuTimes() {
    return os.cpus().reduce((sum,cpu) => {
      sum.idle += cpu.times.idle;
      sum.total += Object.values(cpu.times).reduce((a,b)=>a+b,0);
      return sum;
    },{idle:0,total:0});
  }

  sample() {
    this.samples=[...this.samples.slice(-2),Math.floor(os.freemem()/1048576)];
    const current = this.cpuTimes(),elapsed = current.total-this.previous.total;
    if(elapsed>0)this.cpuUsage = Math.round(100*(1-(current.idle-this.previous.idle)/elapsed));
    this.previous = current;
    if(this.checkingGpu)return;
    this.checkingGpu = true;
    execFile('nvidia-smi',['--query-gpu=memory.free,memory.total,utilization.gpu','--format=csv,noheader,nounits'],{windowsHide:true,timeout:2500},(error,stdout)=>{
      this.checkingGpu=false;
      if(error){this.gpu=null;return;}
      const [freeMB,totalMB,usage]=stdout.trim().split(/\r?\n/)[0].split(',').map(Number);
      this.gpu=[freeMB,totalMB,usage].every(Number.isFinite)?{freeMB,totalMB,usage}:null;
    });
  }

  heavyCapacity(){
    const now=Date.now();
    const available={stableMB:this.samples.length<2?0:Math.min(...this.samples)};
    if(process.platform!=='win32'||!process.resourcesPath||!process.env.LOCALAPPDATA)return available;
    if(now-this.commitAt<5000)return {...available,commitMB:this.commitMB};
    if(!this.reading){
     this.reading=true;
     try{
      const fs=require('node:fs'),path=require('node:path');
      const exe=path.join(__dirname,'TokenProof.exe');
      if(require('node:crypto').createHash('sha256').update(fs.readFileSync(exe)).digest('hex')!==fs.readFileSync(exe+'.sha256','ascii').trim())throw Error();
      execFile(exe,['memory'],{windowsHide:true,timeout:3000},(e,text)=>{
       this.commitMB=!e&&/^\d+$/.test(text.trim())?Number(text):null;
       this.commitAt=Date.now();this.reading=false;
      });
     }catch{this.reading=false;this.commitMB=null;this.commitAt=now;}
    }
    return {...available,commitMB:null};
  }
  snapshot() {
    return {freeMB:Math.floor(os.freemem()/1048576),totalMB:Math.floor(os.totalmem()/1048576),
      cpu:Math.max(1,os.availableParallelism()-1),cpuUsage:this.cpuUsage,gpu:this.gpu};
  }

  close() { clearInterval(this.timer); }
}
module.exports = { ResourceMonitor };
