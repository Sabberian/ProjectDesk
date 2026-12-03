"""Read-only proof that the calling Node bootstrap belongs to its supervisor's Job."""
import ctypes as C,json,os,re,sys
from ctypes import wintypes as W
if len(sys.argv)!=2 or int(sys.argv[1])!=os.getppid():raise RuntimeError('Expected calling bootstrap PID')
name=os.environ.get('PROJECT_DESK_JOB_NAME','');supervisor=os.environ.get('PROJECT_DESK_SUPERVISOR_PID','')
if not re.fullmatch(r'Local\\ProjectDeskConsent-'+re.escape(supervisor)+r'-[a-f0-9]{32}',name):raise RuntimeError('Missing supervisor Job contract')
k=C.WinDLL('kernel32',use_last_error=True)
k.OpenJobObjectW.argtypes=[W.DWORD,W.BOOL,W.LPCWSTR];k.OpenJobObjectW.restype=W.HANDLE
k.OpenProcess.argtypes=[W.DWORD,W.BOOL,W.DWORD];k.OpenProcess.restype=W.HANDLE
k.IsProcessInJob.argtypes=[W.HANDLE,W.HANDLE,C.POINTER(W.BOOL)]
k.CloseHandle.argtypes=[W.HANDLE]
job=k.OpenJobObjectW(4,False,name);process=k.OpenProcess(0x1000,False,os.getppid())
try:
    if not job or not process:raise C.WinError(C.get_last_error())
    included=W.BOOL()
    if not k.IsProcessInJob(process,job,C.byref(included)):raise C.WinError(C.get_last_error())
    if not included.value:raise RuntimeError('Bootstrap is outside the supervisor Job')
    print(json.dumps({'jobVerified':True,'bootstrapPid':os.getppid(),'jobName':name}))
finally:
    if process:k.CloseHandle(process)
    if job:k.CloseHandle(job)
