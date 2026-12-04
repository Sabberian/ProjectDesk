"""Temporary WFP deny for the offline sandbox identity; dynamic session, no persistent edits.
Run only under this task's serial-gated bootstrap. Closing stdin removes all owned filters.
ABI follows Windows SDK 10.0.22621 fwpmtypes.h/fwptypes.h.
"""
import ctypes as C,json,os,sys,uuid
from ctypes import wintypes as W
P=C.c_void_p
class Guid(C.Structure):
    _fields_=[('d1',W.DWORD),('d2',W.WORD),('d3',W.WORD),('d4',C.c_ubyte*8)]
def guid(s=None):return Guid.from_buffer_copy(uuid.UUID(s).bytes_le if s else uuid.uuid4().bytes_le)
class Display(C.Structure):_fields_=[('name',W.LPWSTR),('description',W.LPWSTR)]
class Blob(C.Structure):_fields_=[('size',W.DWORD),('data',P)]
class ValueUnion(C.Union):_fields_=[('u8',C.c_ubyte),('u16',W.WORD),('u32',W.DWORD),('ptr',P)]
class Value(C.Structure):_fields_=[('type',C.c_int),('value',ValueUnion)]
class Session(C.Structure):_fields_=[('key',Guid),('display',Display),('flags',W.DWORD),('timeout',W.DWORD),('pid',W.DWORD),('sid',P),('username',W.LPWSTR),('kernel',W.BOOL)]
class Sublayer(C.Structure):_fields_=[('key',Guid),('display',Display),('flags',W.DWORD),('provider',P),('data',Blob),('weight',W.WORD)]
class Condition(C.Structure):_fields_=[('key',Guid),('match',C.c_int),('value',Value)]
class Action(C.Structure):_fields_=[('type',W.DWORD),('key',Guid)]
class Context(C.Union):_fields_=[('raw',C.c_uint64),('key',Guid)]
class Filter(C.Structure):
    _fields_=[('key',Guid),('display',Display),('flags',W.DWORD),('provider',P),('data',Blob),('layer',Guid),('sublayer',Guid),('weight',Value),('count',W.DWORD),('conditions',C.POINTER(Condition)),('action',Action),('context',Context),('reserved',P),('id',C.c_uint64),('effectiveWeight',Value)]
api=C.WinDLL('fwpuclnt',use_last_error=True);adv=C.WinDLL('advapi32',use_last_error=True);kernel=C.WinDLL('kernel32',use_last_error=True)
api.FwpmEngineOpen0.argtypes=[W.LPCWSTR,W.DWORD,P,C.POINTER(Session),C.POINTER(P)]
api.FwpmEngineClose0.argtypes=[P]
api.FwpmSubLayerAdd0.argtypes=[P,C.POINTER(Sublayer),P]
api.FwpmFilterAdd0.argtypes=[P,C.POINTER(Filter),P,C.POINTER(C.c_uint64)]
adv.LookupAccountNameW.argtypes=[W.LPCWSTR,W.LPCWSTR,P,C.POINTER(W.DWORD),W.LPWSTR,C.POINTER(W.DWORD),C.POINTER(W.DWORD)]
adv.ConvertSidToStringSidW.argtypes=[P,C.POINTER(W.LPWSTR)]
adv.ConvertStringSecurityDescriptorToSecurityDescriptorW.argtypes=[W.LPCWSTR,W.DWORD,C.POINTER(P),C.POINTER(W.DWORD)]
kernel.LocalFree.argtypes=[P]
def check(code,label):
    if code:raise OSError(code,label)
def offline_sddl():
    size=W.DWORD();domain_size=W.DWORD();use=W.DWORD()
    adv.LookupAccountNameW(None,'CodexSandboxOffline',None,C.byref(size),None,C.byref(domain_size),C.byref(use))
    if not size.value:raise C.WinError(C.get_last_error())
    sid=C.create_string_buffer(size.value);domain=C.create_unicode_buffer(domain_size.value)
    if not adv.LookupAccountNameW(None,'CodexSandboxOffline',sid,C.byref(size),domain,C.byref(domain_size),C.byref(use)):raise C.WinError(C.get_last_error())
    text=W.LPWSTR()
    if not adv.ConvertSidToStringSidW(sid,C.byref(text)):raise C.WinError(C.get_last_error())
    try:return 'D:(A;;CC;;;'+text.value+')'
    finally:kernel.LocalFree(text)
def main():
    # Caller supplies the exact current gate PID; refuse an unowned/bypassed lease.
    owner=json.loads(open(os.environ['PROJECT_DESK_GATE_OWNER_FILE'],encoding='utf-8').read())
    if len(sys.argv) not in (2,3) or owner['pid']!=int(sys.argv[1]):raise RuntimeError('No matching serial lease')
    ports=[int(p) for p in sys.argv[2].split('-')] if len(sys.argv)==3 else []
    if ports and (len(ports)>2 or any(not 1024<=p<=65535 for p in ports) or len(ports)==2 and ports[1]!=ports[0]+1):raise RuntimeError('Invalid fixture port range')
    port=ports[0] if ports else None
    session=Session();session.key=guid();session.display=Display('Project Desk consent temporary network guard',None);session.flags=1
    handle=P();check(api.FwpmEngineOpen0(None,10,None,C.byref(session),C.byref(handle)),'FwpmEngineOpen0')
    sd=P();sdsize=W.DWORD()
    try:
        sub=Sublayer();sub.key=guid();sub.display=Display('Project Desk consent offline deny',None);sub.weight=65535
        check(api.FwpmSubLayerAdd0(handle,C.byref(sub),None),'FwpmSubLayerAdd0')
        if not adv.ConvertStringSecurityDescriptorToSecurityDescriptorW(offline_sddl(),1,C.byref(sd),C.byref(sdsize)):raise C.WinError(C.get_last_error())
        blob=Blob(sdsize.value,sd)
        condition=Condition();condition.key=guid('af043a0a-b34d-4f86-979c-c90371af6e66');condition.match=0
        condition.value.type=14;condition.value.value.ptr=C.cast(C.pointer(blob),P)
        ids=[]
        for index,layer in enumerate(('c38d57d1-05a7-4c33-904f-7fbceee60e82','4a72393b-319f-44bc-84c3-ba54dcb3b6b4','e1cd9fe7-f4b5-4273-96c0-592e487b8650','a3b42c97-9f04-4672-b87e-cee9c483257f')):
            groups=[[condition]]
            if port is not None and index in (0,2):
                address=Condition();address.key=guid('b235ae9a-1d64-49b8-a44c-5ff3d9095045');address.match=10;address.value.type=3;address.value.value.u32=0x7f000001
                endpoint=Condition();endpoint.key=guid('c35a604d-d22b-4e1a-91b4-68f674ee674b' if index==0 else '0c1ba1af-5765-453f-af22-a8f791ac775b');endpoint.match=10;endpoint.value.type=2;endpoint.value.value.u16=port
                groups=[[condition,address],[condition,endpoint]]
                if len(ports)==2:
                    lower=Condition.from_buffer_copy(endpoint);lower.match=2
                    upper=Condition.from_buffer_copy(endpoint);upper.match=1;upper.value.value.u16=ports[1]
                    groups=[[condition,address],[condition,lower],[condition,upper]]
            for group in groups:
                conditions=(Condition*len(group))(*group)
                f=Filter();f.key=guid();f.display=Display('Project Desk consent offline network deny',None);f.layer=guid(layer);f.sublayer=sub.key
                f.weight.type=1;f.weight.value.u8=15;f.count=len(group);f.conditions=conditions;f.action.type=0x1001
                fid=C.c_uint64();check(api.FwpmFilterAdd0(handle,C.byref(f),None,C.byref(fid)),'FwpmFilterAdd0');ids.append(fid.value)
        print(json.dumps({'ready':True,'dynamic':True,'account':'CodexSandboxOffline','filterIds':ids,'fixturePorts':ports}),flush=True)
        sys.stdin.buffer.read()
    finally:
        if sd:kernel.LocalFree(sd)
        check(api.FwpmEngineClose0(handle),'FwpmEngineClose0')
if __name__=='__main__':
    try:main()
    except Exception as e:print(json.dumps({'ready':False,'error':str(e)}),flush=True);sys.exit(1)
