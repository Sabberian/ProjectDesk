"""Finite diagnostic fault injection; real Win32 calls resume after two failures."""
import ctypes,json,pathlib,time,os,sys
log_failed=False
class FaultOutput:
    def write(self,text):
        if os.environ.get('PROJECT_DESK_SUPERVISOR_FAULT_STDOUT')=='write':raise OSError('Injected stdout write failure')
        return sys.stdout.write(text)
    def flush(self):
        if os.environ.get('PROJECT_DESK_SUPERVISOR_FAULT_STDOUT')=='flush':raise OSError('Injected stdout flush failure')
        return sys.stdout.flush()
def install(kernel,registry):
    counts={'terminate':0,'query':0,'registry':0}
    def fail(name):
        global log_failed
        if counts[name]>=2:return False
        counts[name]+=1
        try:print(json.dumps({'kind':'injected-cleanup-fault','phase':name,'attempt':counts[name],'at':time.time()}),file=FaultOutput(),flush=True)
        except BaseException:log_failed=True
        return True
    terminate=kernel.TerminateJobObject;query=kernel.QueryInformationJobObject;read=pathlib.Path.read_text
    def terminate_fault(*args):
        if fail('terminate'):ctypes.set_last_error(5);return 0
        return terminate(*args)
    def query_fault(*args):
        if fail('query'):ctypes.set_last_error(5);return 0
        return query(*args)
    def registry_fault(self,*args,**kwargs):
        if self==registry and fail('registry'):raise OSError('Injected registry read failure')
        return read(self,*args,**kwargs)
    kernel.TerminateJobObject=terminate_fault;kernel.QueryInformationJobObject=query_fault;pathlib.Path.read_text=registry_fault
