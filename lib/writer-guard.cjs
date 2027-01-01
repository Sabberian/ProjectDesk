'use strict';
const fs=require('node:fs'),path=require('node:path');
const {randomBytes,createHash}=require('node:crypto');
const image=path.join(__dirname,'DeskWriter.exe');
// Release-time pin, never read from a recipe, worker folder or adjacent sidecar.
const pin='78d4a53494fadd52d1ec55226993c5c494dd8d885b7f128e67a6dc7013d11f96';
const hash=()=>createHash('sha256');
const raw=new WeakMap();
function check(ok,why){if(!ok)throw Error('WORK17_EVIDENCE: '+why);}
function preflight(){
  check(process.platform==='win32'&&process.arch==='x64','unsupported writer host');
  const st=fs.lstatSync(image);
  check(st.isFile()&&st.nlink===1&&st.size<1024*1024&&
    fs.realpathSync.native(image).toLowerCase()===image.toLowerCase()&&
    hash().update(fs.readFileSync(image)).digest('hex')===pin,'writer image mismatch');
}
function decode(s){
  check(typeof s==='string'&&s.length>0&&s.length<=2**22,'writer frame length');
  const b=Buffer.from(s,'base64');
  check(b.toString('base64')===s,'writer encoding');return b;
}
class WriterGuard {
  constructor(params,binding,emit){
    preflight();
    check(params.processId&&params.processId===binding.jobId&&params.sandboxPolicy?.type==='workspaceWrite'&&
      params.cwd===binding.cwd&&params.command[0]===binding.command&&
      path.isAbsolute(binding.command)&&Number.isInteger(params.timeoutMs)&&params.timeoutMs>0,
      'writer request mismatch');
    this.id=params.processId;
    this.attempt=hash().update(randomBytes(32)).update(JSON.stringify(['W1',pin,binding,params])).digest('hex');
    this.request={...params,command:[image,this.attempt,String(params.timeoutMs),...params.command],
      streamStdoutStderr:true,outputBytesCap:52*1024**2};
    // Windows Core supports only a bounded final response. W1 frames
    // retain the writer's own sequence, stream hashes and terminal proof.
    delete this.request.streamStdoutStderr;
    delete this.request.processId;
    delete this.request.outputBytesCap;
    this.emit=emit;this.digest=hash();this.seq=0;this.bytes=0;this.wire=0;this.pending='';
    this.parts={stdout:[],stderr:[]};
  }
  accept(p){
    try{
      check(!this.closed&&!this.failed&&p.processId===this.id&&p.stream==='stdout'&&!p.capReached&&!p.truncated,'writer transport');
      const b=decode(p.deltaBase64);this.wire+=b.length;
      check(this.wire<=52*1024**2&&!b.some(x=>x>127),'writer wire limit');
      const lines=(this.pending+b.toString('ascii')).split('\n');
      this.pending=lines.pop();
      check(this.pending.length<=16500,'writer frame cap');
      for(const line of lines)this.line(line);
    }catch(error){this.failed=error;throw error;}
  }
  line(line){
    check(!this.final&&line.length<=16500,'extra writer data');
    const a=line.split(' ');
    if(!this.pid){
      check(a.length===3&&a[0]==='W1'&&a[1]===this.attempt&&/^[1-9]\d{0,9}$/.test(a[2]),'writer identity');
      this.pid=a[2];
    }else if(a[0]==='D'){
      const [,n,stream,deltaBase64]=a;
      check(a.length===4&&n===String(this.seq)&&this.seq<131072&&Object.hasOwn(this.parts,stream),'writer sequence');
      const b=decode(deltaBase64);this.bytes+=b.length;
      check(b.length<=12288&&this.bytes<=32*1024**2,'writer output cap');
      this.parts[stream].push(b);
      this.emit({processId:this.id,stream,sequence:Number(n),deltaBase64});
      this.seq++;
    }else{
      check(a.length===12&&a[0]==='Z'&&a[1]===this.attempt&&a[2]===this.pid&&
        String(Number(a[3])|0)===a[3]&&a[4]===String(this.seq)&&a[9]==='0'&&a[10]==='0','writer terminal');
      const digest=this.digest.update(a.slice(0,-1).join(' ')).digest('base64');
      check(digest===a[11],'writer transcript mismatch');
      const buffers={};
      for(const [name,index] of [['stdout',5],['stderr',7]]){
        const bytes=Buffer.concat(this.parts[name]);
        check(a[index]===String(bytes.length)&&a[index+1]===hash().update(bytes).digest('base64'),'writer stream mismatch');
        buffers[name]=bytes;
      }
      this.final={exitCode:Number(a[3]),chunkCount:Number(a[4]),digest,buffers};return;
    }
    this.digest.update(line+'\n');
  }
  finish(r){
    if(this.failed)throw this.failed;
    if(r?.stdout){
      try{
        const wire=r.stdout;
        check(!this.closed&&!this.wire&&!this.pid&&typeof wire==='string'&&
          wire.length<=30*1024**2&&!/[^ -~\n]/.test(wire),'writer response');
        this.wire=wire.length;
        let start=0;
        while(start<wire.length){
          const end=wire.indexOf('\n',start);
          check(end>=start&&end-start<=16500,'writer frame cap');
          this.line(wire.slice(start,end));start=end+1;
        }
        r={...r,stdout:''};
      }catch(error){this.failed=error;throw error;}
    }
    preflight();
    check(!this.closed&&!this.proof&&this.final&&this.pending===''&&r?.exitCode===0&&r.stdout===''&&r.stderr===''&&
      !r.truncated&&!r.capReached&&!r.outputTruncated&&!r.stdoutTruncated&&!r.stderrTruncated&&!r.signal&&!r.cancelled&&!r.timeout&&!r.timedOut,
      'writer termination unconfirmed');
    const {exitCode,chunkCount,digest,buffers}=this.final;
    this.proof=Object.freeze({terminal:true,jobId:this.id,attempt:this.attempt,pid:this.pid,pin,digest,chunkCount});
    const result={exitCode,chunkCount,terminal:this.proof.terminal,writer:this.proof,
      stdout:buffers.stdout.toString('utf8'),stderr:buffers.stderr.toString('utf8')};
    raw.set(result,buffers);return result;
  }
  close(){
    if(!this.closed)this.closed=this.proof||Object.freeze({terminal:false,jobId:this.id});
    return this.closed;
  }
}
function bytes(result,name){return raw.get(result)?.[name]??Buffer.from(result[name]);}
module.exports={WriterGuard,bytes,preflight,pin};

