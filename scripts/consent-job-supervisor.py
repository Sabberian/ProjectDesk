"""Own the entire bootstrap tree in a Windows kill-on-close Job; gate waits for zero processes."""
import ctypes as C,json,os,pathlib,shutil,subprocess,sys,time,uuid,_winapi,msvcrt
from ctypes import wintypes as W
ROOT=pathlib.Path(__file__).resolve().parent
kernel=C.WinDLL('kernel32',use_last_error=True)
class BasicLimit(C.Structure):
    _fields_=[('processTime',C.c_int64),('jobTime',C.c_int64),('flags',W.DWORD),('minWorkingSet',C.c_size_t),('maxWorkingSet',C.c_size_t),('activeLimit',W.DWORD),('affinity',C.c_size_t),('priority',W.DWORD),('scheduling',W.DWORD)]
class IO(C.Structure):_fields_=[(n,C.c_uint64) for n in ('readOps','writeOps','otherOps','readBytes','writeBytes','otherBytes')]
class ExtendedLimit(C.Structure):_fields_=[('basic',BasicLimit),('io',IO),('processMemory',C.c_size_t),('jobMemory',C.c_size_t),('peakProcess',C.c_size_t),('peakJob',C.c_size_t)]
class Accounting(C.Structure):_fields_=[('userTime',C.c_int64),('kernelTime',C.c_int64),('periodUser',C.c_int64),('periodKernel',C.c_int64),('faults',W.DWORD),('total',W.DWORD),('active',W.DWORD),('terminated',W.DWORD)]
kernel.CreateJobObjectW.argtypes=[C.c_void_p,W.LPCWSTR];kernel.CreateJobObjectW.restype=W.HANDLE
kernel.SetInformationJobObject.argtypes=[W.HANDLE,C.c_int,C.c_void_p,W.DWORD]
kernel.AssignProcessToJobObject.argtypes=[W.HANDLE,W.HANDLE]
kernel.QueryInformationJobObject.argtypes=[W.HANDLE,C.c_int,C.c_void_p,W.DWORD,C.c_void_p]
kernel.TerminateJobObject.argtypes=[W.HANDLE,W.UINT]
kernel.ResumeThread.argtypes=[W.HANDLE];kernel.ResumeThread.restype=W.DWORD
kernel.CloseHandle.argtypes=[W.HANDLE]
kernel.OpenProcess.argtypes=[W.DWORD,W.BOOL,W.DWORD];kernel.OpenProcess.restype=W.HANDLE
def checked(ok):
    if not ok:raise C.WinError(C.get_last_error())
def run():
    owner=json.loads(pathlib.Path(os.environ['PROJECT_DESK_GATE_OWNER_FILE']).read_text())
    if owner['pid']!=os.getppid():raise RuntimeError('Supervisor must be directly under the shared gate')
    if len(sys.argv)!=3 or sys.argv[1] not in ('probe','suite','setup','crash','build','ui'):raise RuntimeError('Expected fixed bootstrap mode and app-server path')
    run_id=os.environ.get('PROJECT_DESK_LAUNCH_ID') or str(uuid.uuid4());uuid.UUID(run_id)
    job_name='Local\\ProjectDeskConsent-'+str(os.getpid())+'-'+uuid.uuid4().hex
    env=os.environ.copy();env['PROJECT_DESK_PYTHON']=sys.executable;env['PROJECT_DESK_SERIAL_GATE_PID']=str(owner['pid']);env['PROJECT_DESK_SUPERVISOR_PID']=str(os.getpid());env['PROJECT_DESK_JOB_NAME']=job_name;env['PROJECT_DESK_LAUNCH_ID']=run_id
    registry=ROOT.parent/'work'/'child-registry'/(run_id+'.json');registry.parent.mkdir(parents=True,exist_ok=True);env['PROJECT_DESK_CHILD_REGISTRY']=str(registry)
    node=shutil.which('node.exe')
    if not node:raise RuntimeError('Node.js was not found on PATH')
    command=[node,str(ROOT/'consent-bootstrap.cjs'),*sys.argv[1:]]
    job=kernel.CreateJobObjectW(None,job_name);checked(job)
    limits=ExtendedLimit();limits.basic.flags=0x2000 # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    checked(kernel.SetInformationJobObject(job,9,C.byref(limits),C.sizeof(limits)))
    hp=ht=None;code=1
    report=ROOT.parent/'work'/'supervisor-state.json';report.parent.mkdir(parents=True,exist_ok=True)
    persistent=report.parent/'supervisor-runs'/(run_id+'.json');persistent.parent.mkdir(parents=True,exist_ok=True)
    data={'launchId':run_id,'gatePid':owner['pid'],'supervisorPid':os.getpid(),'jobName':job_name,'startedAt':time.time(),'command':command}
    report_failed=False
    faults=None
    if os.environ.get('PROJECT_DESK_SUPERVISOR_FAULT_APIS')=='1':
        import importlib.util
        sys.dont_write_bytecode=True
        fixture=ROOT.parent/'tests/fixtures/consent-bootstrap/supervisor-faults.py'
        spec=importlib.util.spec_from_file_location('supervisor_faults',fixture);faults=importlib.util.module_from_spec(spec);spec.loader.exec_module(faults);faults.install(kernel,registry)
    def save(status,**kwargs):
        # Reporting must never unwind cleanup and release the enclosing serial lease.
        nonlocal report_failed
        data.update(status=status,updatedAt=time.time(),**kwargs)
        for destination in (persistent,report):
            try:
                if os.environ.get('PROJECT_DESK_SUPERVISOR_FAULT_REPORT')=='1' and status!='running':raise OSError('Injected report write failure')
                temporary=destination.with_suffix('.tmp');temporary.write_text(json.dumps(data,indent=2));temporary.replace(destination)
            except BaseException:
                report_failed=True
        if status=='terminal':
            # Independent terminal evidence survives a failed report file; stdout is the launch log.
            try:print(json.dumps({'kind':'supervisor-terminal',**data,'reportWriteFailed':report_failed}),flush=True)
            except BaseException:report_failed=True
    try:
        startup=subprocess.STARTUPINFO();startup.dwFlags|=subprocess.STARTF_USESTDHANDLES
        with open(os.devnull,'rb') as null:
            startup.hStdInput=msvcrt.get_osfhandle(null.fileno());startup.hStdOutput=msvcrt.get_osfhandle(sys.stdout.fileno());startup.hStdError=msvcrt.get_osfhandle(sys.stderr.fileno())
            for h in (startup.hStdInput,startup.hStdOutput,startup.hStdError):os.set_handle_inheritable(h,True)
            hp,ht,pid,tid=_winapi.CreateProcess(command[0],subprocess.list2cmdline(command),None,None,True,0x4|0x08000000,env,str(ROOT.parent),startup)
        checked(kernel.AssignProcessToJobObject(job,hp))
        if kernel.ResumeThread(ht)==0xffffffff:raise C.WinError(C.get_last_error())
        _winapi.CloseHandle(ht);ht=None;save('running',bootstrapPid=pid)
        while _winapi.WaitForSingleObject(hp,500)==258:pass
        code=_winapi.GetExitCodeProcess(hp)
    finally:
        # Also covers abrupt bootstrap failure. Never release the serial lease while descendants live.
        save('cleaning-up')
        while not kernel.TerminateJobObject(job,code):
            save('cleanup-unconfirmed-lease-held',error=str(C.WinError(C.get_last_error())));time.sleep(1)
        if hp is not None and ht is not None:
            _winapi.TerminateProcess(hp,1)
            while _winapi.WaitForSingleObject(hp,500)==258:pass
        while True:
            accounting=Accounting()
            if not kernel.QueryInformationJobObject(job,1,C.byref(accounting),C.sizeof(accounting),None):
                save('cleanup-unconfirmed-lease-held',error=str(C.WinError(C.get_last_error())));time.sleep(1);continue
            if accounting.active==0:break
            time.sleep(.1)
        while True:
            try:
                registered=[]
                if registry.exists():
                    entry=json.loads(registry.read_text());evidence=json.loads(pathlib.Path(entry['jobFile']).read_text())
                    registered=list(dict.fromkeys([*evidence.get('crashPids',{}).values(),*([evidence['appServerPid']] if evidence.get('appServerPid') else [])]))
                    for child_pid in registered:
                        process=kernel.OpenProcess(0x100000,False,child_pid)
                        if not process:
                            if C.get_last_error()!=87:raise C.WinError(C.get_last_error())
                            continue
                        try:
                            while True:
                                waited=_winapi.WaitForSingleObject(process,500)
                                if waited==0:break
                                if waited!=258:raise RuntimeError('Child exit cannot be confirmed')
                                save('waiting-for-registered-child',pid=child_pid)
                        finally:kernel.CloseHandle(process)
                break
            except BaseException as error:
                save('cleanup-unconfirmed-lease-held',error=str(error));time.sleep(1)
        save('terminal',exitCode=code,activeProcesses=0,registeredPidsGone=registered,registry=str(registry),faultLogWriteFailed=bool(faults and faults.log_failed))
        if ht is not None:_winapi.CloseHandle(ht)
        if hp is not None:_winapi.CloseHandle(hp)
        kernel.CloseHandle(job)
    return 1 if report_failed or (faults and faults.log_failed) else code
if __name__=='__main__':sys.exit(run())
