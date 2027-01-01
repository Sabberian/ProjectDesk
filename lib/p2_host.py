"""Fixed-input owner tool. Run only through the ProjectDesk serial entry point."""
import hashlib,json,os,sys,time,uuid,zipfile,tomllib
from pathlib import Path
from urllib.parse import urlsplit,urljoin
import requests
PINS=json.loads(Path(__file__).with_name('p2-pins.json').read_text('utf8'))
HOME=Path.home()
LOCAL=HOME/'AppData/Local'
PACK=HOME/'@P2_PROJECT_RELATIVE@/files/private-pack005'
ROOT=LOCAL/'ProjectDeskP2'
JAVA=LOCAL/'Programs/ProjectDeskTools/PrismJava-21.0.7/bin/java.exe'
PRISM=LOCAL/'Programs/PrismLauncher/prismlauncher.exe'
VERSIONS={'net.minecraft':'1.21.1','org.lwjgl3':'3.3.3','net.neoforged':'21.1.268'}
HOSTS={'meta.prismlauncher.org','api.modrinth.com','cdn.modrinth.com','piston-meta.mojang.com'}
LOG=[]
def check(ok,why):
    if not ok: raise ValueError(why)
def safe(p):
    check(p.resolve()==p.absolute(),'Path redirection '+str(p))
    return p
def digest(data,algo='sha256'):
    return hashlib.new(algo,data).hexdigest()
def put(p,data):
    safe(p.parent).mkdir(exist_ok=True,parents=True)
    with safe(p).open('xb') as f: f.write(data)
def dump(p,obj):
    put(p,json.dumps(obj,ensure_ascii=False,indent=2).encode())
def fetch(url,limit=8*1024**2,expected=None,size=None,algo='sha256'):
    record=dict(chain=[],bytes=0,sha256=None,ok=False)
    LOG.append(record)
    try:
        return request_bytes(record,url,limit,expected,size,algo)
    except Exception as e:
        record['failure']=type(e).__name__
        record['reason']=str(e)[:250] if isinstance(e,ValueError) else 'transport failure'
        raise

def request_bytes(record,url,limit,expected,size,algo):
    chain=record['chain']
    for _ in range(4):
        u=urlsplit(url)
        record['finalURL']=u.scheme+'://'+(u.hostname or '')+u.path if u.hostname in HOSTS else '[rejected host]'
        check(u.scheme=='https' and u.netloc in HOSTS and not u.fragment and not u.query,'Disallowed URL')
        chain.append(url)
        with requests.get(url,allow_redirects=False,timeout=(8,20),stream=True,
                          headers={'User-Agent':'Sabberian/ProjectDesk/3.0.41','Accept-Encoding':'identity'}) as r:
            record['httpStatus']=r.status_code
            if r.is_redirect:
                url=urljoin(url,r.headers['Location'])
                continue
            check(r.status_code==200,'HTTP '+str(r.status_code)+' '+url)
            body=bytearray()
            for chunk in r.iter_content(65536):
                body.extend(chunk)
                record['bytes']=len(body)
                check(len(body)<=limit,'Size cap exceeded')
            record['sha256']=digest(body)
            check(size is None or len(body)==size,'Wrong size')
            check(not expected or digest(body,algo)==expected,'Digest mismatch')
            record['ok']=True
            return bytes(body)
    raise ValueError('Redirect limit')

def descriptor(file,pin):
    with zipfile.ZipFile(file) as jar:
        name='META-INF/neoforge.mods.toml'
        check(jar.namelist().count(name)==1 and jar.getinfo(name).file_size<262144,'Invalid descriptor')
        mod=next(m for m in tomllib.loads(jar.read(name).decode())['mods'] if m['modId']==pin['slug'])
        version=mod['version']
        if version=='$'+'{file.jarVersion}':
            check(jar.getinfo('META-INF/MANIFEST.MF').file_size<262144,'Large manifest')
            version=next(x.split(': ',1)[1] for x in jar.read('META-INF/MANIFEST.MF').decode().splitlines() if x.startswith('Implementation-Version: '))
        check(version==pin['version'] or version.startswith(pin['version']+'+'),'Descriptor mismatch '+version)
        return version

def prepare(run):
    profile=run/'inputs'
    instance=run/'instance'
    mods=instance/'minecraft/mods'
    graph={}
    for uid,version in VERSIONS.items():
        prefix='https://meta.prismlauncher.org/v1/'+uid+'/'
        idx=fetch(prefix+'index.json')
        row=next(x for x in json.loads(idx)['versions'] if x['version']==version)
        body=fetch(prefix+version+'.json',expected=row['sha256'])
        meta=json.loads(body)
        check(meta['uid']==uid and meta['version']==version,'Metadata mismatch')
        for ref in meta.get('requires',[]):
            check(VERSIONS.get(ref['uid'])==(ref.get('equals') or ref.get('suggests')),'Missing component')
        put(profile/'meta'/uid/'index.json',idx)
        put(profile/'meta'/uid/(version+'.json'),body)
        graph[uid]=meta
    ai=graph['net.minecraft']['assetIndex']
    assets=fetch(ai['url'],expected=ai['sha1'],size=ai['size'],algo='sha1')
    check(ai['id'].isdigit(),'Asset identity')
    put(profile/'assets/indexes'/(ai['id']+'.json'),assets)
    files=[]
    for pin in PINS['mods']:
        data=json.loads(fetch('https://api.modrinth.com/v2/version/'+pin['id']))
        check(data['project_id']==pin['project'] and data['id']==pin['id'] and 'neoforge' in data['loaders'] and '1.21.1' in data['game_versions'],'Wrong release')
        f=next(f for f in data['files'] if f['primary'])
        check(f['url']==pin['url'] and f['hashes']['sha512']==pin['sha512'] and f['size']==pin['size'],'Release changed')
        jar=fetch(pin['url'],pin['size'],pin['sha512'],pin['size'],'sha512')
        target=mods/pin['filename']
        put(target,jar)
        files.append(dict(name=target.name,version=descriptor(target,pin),sha256=digest(jar),bytes=len(jar)))
    for pin in PINS['local']:
        src=safe(PACK/'profile/.minecraft/mods'/pin['filename'])
        check(src.stat().st_size==pin['bytes'],'Local size mismatch')
        data=src.read_bytes()
        check(digest(data)==pin['sha256'],'Local hash mismatch')
        put(mods/src.name,data)
        files.append(dict(name=src.name,sha256=digest(data),bytes=len(data)))
    dump(instance/'mmc-pack.json',dict(formatVersion=1,components=[dict(uid=u,version=VERSIONS[u],dependencyOnly=(u=='org.lwjgl3'),important=(u=='net.minecraft')) for u in ('org.lwjgl3','net.minecraft','net.neoforged')]))
    put(instance/'instance.cfg',('[General]\nInstanceType=OneSix\nname=ProjectDesk P2 '+run.name[:8]+'\nOverrideJavaLocation=true\nOverrideCommands=true\nOverrideJavaArgs=true\nOverrideJava=true\nJavaPath='+JAVA.with_name('javaw.exe').as_posix()+'\nOverrideMemory=true\nMinMemAlloc=512\nMaxMemAlloc=4096\n').encode())
    dump(run/'lock.json',dict(components=VERSIONS,files=files,sources=LOG,assets=len(json.loads(assets)['objects']),runtimeVerified=False))
    return files

def require_gate():
    import psutil
    gate=Path('@ASSET_PIPELINE@')
    owner=json.loads((gate/'workload-owner.json').read_text())
    check(any(x.pid==owner['pid'] and any('serial_gate.py' in a for a in x.cmdline()) for x in psutil.Process().parents()),'Start via serial_gate.py')

def main(mode):
    check(Path('@ASSET_PIPELINE@').is_absolute() and '@P2_' not in str(PACK),'Local P2 build configuration required')
    check(mode in ('prepare','verify','launch'),'Unknown operation')
    if mode=='launch':
        check(sys.argv[2:]==['--owner-confirm-normal-prism'],'Explicit confirmation required')
    run=safe(ROOT/str(uuid.uuid4()))
    run.mkdir(parents=True)
    print(run,flush=True)
    result=dict(job=run.name,mode=mode,started=time.time(),exitCode=None,events=[],sources=LOG)
    try:
        require_gate()
        if mode=='launch': resources(True)
        if mode in ('prepare','launch'): result['files']=prepare(run)
        if mode!='prepare': probe(run,result,mode=='launch')
        result['exitCode']=0
    except Exception as error:
        result['error']=type(error).__name__ if isinstance(error,requests.RequestException) else str(error)[:500]
        result['exitCode']=1
        if isinstance(error,requests.RequestException): raise RuntimeError(type(error).__name__) from None
        raise
    finally:
        result['finished']=time.time()
        dump(run/'result.json',result)


def resources(launch=False):
    import ctypes,psutil
    values=(ctypes.c_ulonglong*8)()
    values[0]=64
    check(ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(values)),'RAM telemetry')
    check(values[2]>=(5.5 if launch else 2)*2**30 and values[4]>=(12 if launch else 6)*2**30,'Insufficient RAM or commit')
    return [values[2],values[4]]

def managed(run,exe,args,result,game=False,timeout=None):
    import win32api,win32con,win32process as proc,win32job as job,win32event,subprocess,psutil
    result['memory']=resources(game)
    env=os.environ.copy()
    for k in ('JAVA_TOOL_OPTIONS','_JAVA_OPTIONS','JDK_JAVA_OPTIONS','CLASSPATH','QT_PLUGIN_PATH','QT_QPA_PLATFORM_PLUGIN_PATH'):
        env.pop(k,None)
    for k in (('TEMP','TMP') if exe==PRISM else ('TEMP','TMP','APPDATA','LOCALAPPDATA','USERPROFILE','HOME')):
        dest=run/('private-'+k)
        dest.mkdir(exist_ok=True)
        env[k]=str(dest)
    env['JAVA_HOME']=str(JAVA.parent.parent)
    if exe==PRISM and not game: env['QT_WIN_DEBUG_CONSOLE']='attach'
    group=job.CreateJobObject(None,str(uuid.uuid4()))
    info=job.QueryInformationJobObject(group,job.JobObjectExtendedLimitInformation)
    info['BasicLimitInformation']['LimitFlags'] |= job.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    job.SetInformationJobObject(group,job.JobObjectExtendedLimitInformation,info)
    import msvcrt,pywintypes
    startup=proc.STARTUPINFO()
    logname=str(len(result['events']))+'-'+exe.name+'.log'
    with (run/logname).open('xb') as output,open(os.devnull,'rb') as stdin:
        for stream in (stdin,output): os.set_inheritable(stream.fileno(),True)
        startup.dwFlags |= win32con.STARTF_USESTDHANDLES
        startup.hStdInput=pywintypes.HANDLE(msvcrt.get_osfhandle(stdin.fileno()))
        startup.hStdOutput=startup.hStdError=pywintypes.HANDLE(msvcrt.get_osfhandle(output.fileno()))
        try:
            process,thread,pid,_=proc.CreateProcess(str(exe),subprocess.list2cmdline([str(exe),*args]),None,None,True,
                win32con.CREATE_SUSPENDED|win32con.CREATE_NO_WINDOW,env,str(run),startup)
        finally:
            startup.hStdInput.Detach()
            startup.hStdOutput.Detach()
    held={}
    try:
        event=dict(executable=exe.name,pid=pid,exitCode=None,log=logname,started=time.time(),assigned=False)
        result['events'].append(event)
        try: job.AssignProcessToJobObject(group,process)
        except BaseException as err:
            event['assignError']=dict(type=type(err).__name__,code=getattr(err,'winerror',None))
            win32api.TerminateProcess(process,1)
            win32event.WaitForSingleObject(process,win32event.INFINITE)
            raise
        event['assigned']=True
        event['job']=run.name
        event['born']=proc.GetProcessTimes(process)['CreationTime'].timestamp()
        event['phase']='launcherStarted' if game else 'probe'
        proc.ResumeThread(thread)
        deadline=time.monotonic()+(timeout if timeout is not None else (1200 if game else 25))
        while True:
            ids=job.QueryInformationJobObject(group,job.JobObjectBasicProcessIdList)
            if ids and pid not in ids: event['parentExitedFirst']=True
            if not ids: break
            check(time.monotonic()<deadline,'Managed job timeout')
            resources()
            if exe==PRISM and not game and not event.get('versionDialog'):
                import win32gui
                def inspect(hwnd,_):
                    if proc.GetWindowThreadProcessId(hwnd)[1]!=pid or win32event.WaitForSingleObject(process,0)!=win32con.WAIT_TIMEOUT: return
                    values=[win32gui.GetWindowText(hwnd)]
                    win32gui.EnumChildWindows(hwnd,lambda h,_:values.append(win32gui.GetWindowText(h)),None)
                    import re
                    match=re.search(r'Prism\s*Launcher[^0-9]{0,30}([0-9]+(?:[.][0-9]+)+)',' '.join(values),re.I)
                    if match and win32gui.GetClassName(hwnd)=='#32770':
                        event['versionDialog']=match.group(1)
                        win32gui.PostMessage(hwnd,win32con.WM_CLOSE,0,0)
                win32gui.EnumWindows(inspect,None)
            for child in ids:
                if child==pid or child in held: continue
                try:
                    owner=psutil.Process(child)
                    image=Path(owner.exe())
                    if image.name.lower() not in ('java.exe','javaw.exe'): continue
                    handle=win32api.OpenProcess(0x101000,False,child)
                    try:
                        check(job.IsProcessInJob(handle,group),'Unexpected PID')
                        born=proc.GetProcessTimes(handle)['CreationTime'].timestamp()
                        check(abs(born-owner.create_time())<0.003 and owner.is_running(),'PID identity changed')
                        check(image.resolve() in (JAVA,JAVA.with_name('javaw.exe')),'Unexpected Java runtime')
                        if game:
                            allowed=Path(result['instance']).resolve()
                            check(allowed in Path(owner.cwd()).resolve().parents,'Java outside test profile')
                        row=dict(job=run.name,phase='javaStarted',executable=image.name,pid=child,exitCode=None,started=born,born=born,assigned=True)
                    except BaseException:
                        handle.Close()
                        raise
                    held[child]=(handle,row)
                    result['events'].append(row)
                except (psutil.NoSuchProcess,ProcessLookupError): continue
            time.sleep(.2)
        event['exitCode']=proc.GetExitCodeProcess(process)
        for handle,row in held.values():
            check(win32event.WaitForSingleObject(handle,2000)==0,'No Java terminal state')
            row['exitCode']=proc.GetExitCodeProcess(handle)
        check(event['exitCode']==0,'Command failed '+str(event['exitCode']))
        if game:
            check(held,'No owned Java process. Check existing launcher handoff')
            check(all(r['exitCode']==0 for h,r in held.values()),'Managed Java failed')
    except BaseException:
        job.TerminateJobObject(group,1)
        while job.QueryInformationJobObject(group,job.JobObjectBasicProcessIdList):
            time.sleep(.05)
        if 'event' in locals(): event['aborted']=True
        raise
    finally:
        if 'event' in locals():
            for h,row in [(process,event),*held.values()]:
                win32event.WaitForSingleObject(h,win32event.INFINITE)
                row['exitCode']=proc.GetExitCodeProcess(h)
                row['terminalConfirmed']=time.time()
        group.Close()
        thread.Close()
        process.Close()
        for h,r in held.values(): h.Close()

def probe(run,result,game):
    import psutil
    for exe,pin in [(JAVA,'0afb1170b83c156dfdb7f54bb34c9b058064175c329a5d80b782bcc9dbaa2164'),
                    (PRISM,'a048f77170b58bf5b1324ef9ba5abcb124715568eaa31b371e9b8b32e25af6b3')]:
        check(digest(safe(exe).read_bytes())==pin,'Executable changed '+exe.name)
    check(not any((p.info['name'] or '').lower()=='prismlauncher.exe' for p in psutil.process_iter(['name'])),'Existing Prism session, no IPC forwarding')
    check(digest(safe(JAVA.with_name('javaw.exe')).read_bytes())=='1ba6a4fb32a6a3d5c925fe837ae6717e2f75743a71e013e668e6dadb909245ba','javaw.exe changed')
    managed(run,JAVA,['-version'],result)
    managed(run,PRISM,['--version'],result)
    if not game:
        # Use a fixed, short lived JVM to verify that a child outlives its launcher.
        src=run/'Lifecycle.java'
        put(src,b'public class Lifecycle { public static void main(String[] args) throws Exception { Thread.sleep(1300); } }')
        command='import subprocess,sys;subprocess.Popen(sys.argv[1:])'
        managed(run,Path(sys.executable),['-I','-c',command,str(JAVA),'-Xmx64m',str(src)],result)
        check(result['events'][-1]['executable']=='java.exe' and result['events'][-1]['exitCode']==0,'Child not verified')
    if game:
        check(not any((p.info['name'] or '').lower()=='prismlauncher.exe' for p in psutil.process_iter(['name'])),'Prism was opened, refusing IPC')
        resources(True)
        prism=safe(HOME/'AppData/Roaming/PrismLauncher')
        cfg=(prism/'prismlauncher.cfg').read_text('utf8').splitlines()
        check('InstanceDir=instances' in cfg,'Unexpected instance location')
        check(not any(x.startswith(('WrapperCommand=','PreLaunchCommand=','PostExitCommand=')) and x.split('=',1)[1] for x in cfg),'Custom commands configured')
        name='ProjectDesk-P2-'+run.name[:8]
        target=safe(prism/'instances'/name)
        check(not target.exists(),'Existing instance')
        # Same-volume Windows rename rejects existing destination.
        safe(run/'instance').rename(target)
        result['instance']=str(target)
        dump(run/'launch.json',dict(instance=str(target),startGiB=5.5,commitGiB=12))
        print(name,flush=True)
        managed(run,PRISM,['--launch',name],result,True)

if __name__=='__main__': main(sys.argv[1])
