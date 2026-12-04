"""Read-only regression: lost stdout must not escape the finite cleanup fault hook."""
import importlib.util,pathlib,sys,types
sys.dont_write_bytecode=True
fixture=pathlib.Path(__file__).with_name('supervisor-faults.py')
original_read=pathlib.Path.read_text
original_stdout=sys.stdout
class BrokenOutput:
    def __init__(self,phase):self.phase=phase
    def write(self,text):
        if self.phase=='write':raise BrokenPipeError('Closed stdout')
        return len(text)
    def flush(self):
        if self.phase=='flush':raise OSError('Flush failed')
for phase in ('write','flush'):
    spec=importlib.util.spec_from_file_location('faults_'+phase,fixture);module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
    calls=[]
    kernel=types.SimpleNamespace(TerminateJobObject=lambda *args:calls.append('terminate') or 1,QueryInformationJobObject=lambda *args:calls.append('query') or 1)
    module.install(kernel,fixture)
    try:
        sys.stdout=BrokenOutput(phase)
        for fn in (kernel.TerminateJobObject,kernel.QueryInformationJobObject):assert [fn(),fn(),fn()]==[0,0,1]
        for _ in range(2):
            try:fixture.read_text();raise AssertionError('Expected injected registry failure')
            except OSError as error:assert str(error)=='Injected registry read failure'
        assert fixture.read_text()==original_read(fixture)
        assert calls==['terminate','query'] and module.log_failed
    finally:sys.stdout=original_stdout;pathlib.Path.read_text=original_read
print('SUPERVISOR_FAULT_STDOUT_WRITE_FLUSH_SAFE')
