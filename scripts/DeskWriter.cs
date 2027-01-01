// Trusted parent for one approved command inside the existing Core sandbox.
// The worker inherits only its private stdio handles, never the transport or job.
using System;
using System.IO;
using System.Text;
using System.Threading;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.ComponentModel;

internal static class DeskWriter {
    const string K = "kernel32.dll";
    static readonly IntPtr None = IntPtr.Zero;
    [StructLayout(LayoutKind.Sequential)] struct Security {
        public int size; public IntPtr descriptor; public int inherit;
    }
    [StructLayout(LayoutKind.Sequential)] struct Startup {
        public int size; public IntPtr reserved,desktop,title;
        public int x,y,width,height,xChars,yChars,fill,flags;
        public short show,cb; public IntPtr reserved2,input,output,error,attrs;
    }
    [StructLayout(LayoutKind.Sequential)] struct ProcessInfo {
        public IntPtr process,thread; public int pid,tid;
    }
    [DllImport(K, SetLastError=true)] static extern IntPtr CreateJobObjectW(IntPtr sa,IntPtr name);
    [DllImport(K, SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job,int kind,byte[] buffer,int length);
    [DllImport(K, SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job,int kind,[Out] byte[] buffer,int length,IntPtr returned);
    [DllImport(K, SetLastError=true)] static extern bool CreatePipe(out IntPtr read,out IntPtr write,ref Security sa,int bytes);
    [DllImport(K, SetLastError=true)] static extern bool SetHandleInformation(IntPtr handle,int mask,int flags);
    [DllImport(K, SetLastError=true)] static extern bool InitializeProcThreadAttributeList(IntPtr list,int count,int flags,ref IntPtr size);
    [DllImport(K, SetLastError=true)] static extern bool UpdateProcThreadAttribute(IntPtr list,int flags,IntPtr attribute,IntPtr value,IntPtr bytes,IntPtr prior,IntPtr size);
    [DllImport(K, SetLastError=true)] static extern void DeleteProcThreadAttributeList(IntPtr list);
    [DllImport(K, CharSet=CharSet.Unicode, SetLastError=true)] static extern bool CreateProcessW(string exe,StringBuilder args,IntPtr psa,IntPtr tsa,bool inherit,int flags,IntPtr env,IntPtr cwd,ref Startup si,out ProcessInfo pi);
    [DllImport(K, SetLastError=true)] static extern bool ReadFile(IntPtr h,byte[] data,int length,out int read,IntPtr ov);
    [DllImport(K, SetLastError=true)] static extern bool GetExitCodeProcess(IntPtr h,out int code);
    [DllImport(K, SetLastError=true)] static extern uint WaitForSingleObject(IntPtr h,int wait);
    [DllImport(K, SetLastError=true)] static extern bool CloseHandle(IntPtr h);

    static void Check(bool ok) {
        if(!ok) throw new Win32Exception(Marshal.GetLastWin32Error());
    }
    static void Close(ref IntPtr h) {
        if(h!=None) { Check(CloseHandle(h)); h=None; }
    }
    static void Pipe(out IntPtr read,out IntPtr write,bool stdin) {
        var sa=new Security {size=Marshal.SizeOf(typeof(Security)),inherit=1};
        Check(CreatePipe(out read,out write,ref sa,0));
        Check(SetHandleInformation(stdin?write:read,1,0));
    }
    static IntPtr Bind(IntPtr list,int key,params IntPtr[] handles) {
        int bytes=handles.Length*IntPtr.Size;
        IntPtr data=Marshal.AllocHGlobal(bytes);
        Marshal.Copy(handles,0,data,handles.Length);
        Check(UpdateProcThreadAttribute(list,0,new IntPtr(key),data,new IntPtr(bytes),None,None));
        return data;
    }
    static string Quote(string s) {
        var b=new StringBuilder("\""); int slashes=0;
        foreach(char ch in s) {
            if(ch=='\\'){slashes++;continue;}
            if(ch=='"')b.Append('\\',slashes+1);
            b.Append('\\',slashes).Append(ch);slashes=0;
        }
        return b.Append('\\',2*slashes).Append('"').ToString();
    }

    static readonly object gate=new object();
    static readonly SHA256 hash=SHA256.Create();
    static readonly Stream transport=Console.OpenStandardOutput();
    static readonly SHA256[] channel={SHA256.Create(),SHA256.Create()};
    static readonly long[] lengths=new long[2];
    static string Summary(int index) {
        channel[index].TransformFinalBlock(new byte[0],0,0);
        return lengths[index]+" "+Convert.ToBase64String(channel[index].Hash);
    }
    // Host verifies only the independent framed transport. The local copy is
    // diagnostic evidence, never authority and never a source of terminal status.
    static FileStream journal;
    static int sequence;
    static long size;
    static void Send(string line,bool digest) {
        byte[] bytes=Encoding.ASCII.GetBytes(line+"\n");
        if(digest)hash.TransformBlock(bytes,0,bytes.Length,bytes,0);
        journal.Write(bytes,0,bytes.Length);
        journal.Flush(true);
        transport.Write(bytes,0,bytes.Length); transport.Flush();
    }
    static Thread Drain(IntPtr h,string name) {
        var thread=new Thread(delegate() {
            try {
                byte[] buffer=new byte[12288]; int count;
                while(true) {
                    if(!ReadFile(h,buffer,buffer.Length,out count,None)) {
                        if(Marshal.GetLastWin32Error()==109)break; // all write handles closed
                        Check(false);
                    }
                    if(count==0)continue;
                    lock(gate) {
                        size+=count;
                        if(size>32L*1024*1024||sequence>=131072)throw new IOException();
                        int index=name=="stdout"?0:1;
                        lengths[index]+=count;channel[index].TransformBlock(buffer,0,count,buffer,0);
                        Send("D "+sequence+" "+name+" "+Convert.ToBase64String(buffer,0,count),true);
                        sequence++;
                    }
                }
            } catch { Environment.Exit(92); }
        });
        thread.IsBackground=true;thread.Start();return thread;
    }
    // Hold each directory without write/delete sharing through process creation.
    // Open one component at a time relative to the pinned parent, never re-walk a path.
    [StructLayout(LayoutKind.Sequential)] struct Name {
        public ushort length,capacity; public IntPtr buffer;
    }
    [StructLayout(LayoutKind.Sequential)] struct Attributes {
        public int length; public IntPtr root,name; public int flags; public IntPtr security,qos;
    }
    [StructLayout(LayoutKind.Sequential)] struct Status { public IntPtr status,info; }
    [StructLayout(LayoutKind.Sequential)] struct Tag { public uint attributes,tag; }
    [DllImport(K,CharSet=CharSet.Unicode,SetLastError=true)]
    static extern IntPtr CreateFileW(string path,uint access,uint share,IntPtr security,uint mode,uint flags,IntPtr template);
    [DllImport(K,SetLastError=true)]
    static extern bool GetFileInformationByHandleEx(IntPtr handle,int kind,out Tag tag,int size);
    [DllImport("ntdll.dll")]
    static extern int NtCreateFile(out IntPtr handle,uint access,ref Attributes attributes,out Status status,
        IntPtr allocation,uint attrs,uint share,uint disposition,uint options,IntPtr ea,uint length);
    static readonly System.Collections.Generic.List<IntPtr> pins=new System.Collections.Generic.List<IntPtr>();
    static IntPtr Pin(IntPtr handle) {
        pins.Add(handle);
        Tag tag;
        Check(GetFileInformationByHandleEx(handle,9,out tag,Marshal.SizeOf(typeof(Tag))));
        if((tag.attributes & 0x410)!=0x10)throw new IOException(); // directory, no reparse point
        return handle;
    }
    const uint Traverse=0x1000a0; // synchronize, read attributes, traverse
    const uint Open=1,CreateNew=2,OpenIf=3,WriteThrough=2;
    static IntPtr Child(IntPtr parent,string component,uint disposition) {
        if(component.Length==0||component.Length>255||component=="."||component==".."||
           component.IndexOfAny(Path.GetInvalidFileNameChars())>=0)throw new IOException();
        bool file=disposition==CreateNew;
        var name=new Name {length=(ushort)(2*component.Length),capacity=(ushort)(2*component.Length+2)};
        var attr=new Attributes {length=Marshal.SizeOf(typeof(Attributes)),root=parent,flags=0x40};
        try {
            name.buffer=Marshal.StringToHGlobalUni(component);
            attr.name=Marshal.AllocHGlobal(Marshal.SizeOf(typeof(Name)));
            Marshal.StructureToPtr(name,attr.name,false);
            Status status;IntPtr handle;
            // FILE_OPEN_REPARSE_POINT | FILE_SYNCHRONOUS_IO_NONALERT, plus file/directory type.
            uint options=0x200020u|(file?(0x40u|WriteThrough):1u);
            int rc=NtCreateFile(out handle,file?0x40100000u:Traverse,ref attr,out status,
                None,0,file?0u:1u,disposition,options,None,0);
            if(rc!=0)throw new IOException("Journal open "+rc);
            return file?handle:Pin(handle);
        } finally {
            Marshal.FreeHGlobal(attr.name);Marshal.FreeHGlobal(name.buffer);
        }
    }
    static FileStream OpenJournal(string attempt) {
        string cwd=Directory.GetCurrentDirectory();
        if(cwd.Length<4||cwd.Substring(1,2)!=":\\"||
           !System.Text.RegularExpressions.Regex.IsMatch(cwd,"^[a-zA-Z]"))throw new IOException();
        IntPtr root=CreateFileW(cwd.Substring(0,3),Traverse,1,None,3,0x02200000,None);
        Check(root!=new IntPtr(-1));
        IntPtr parent=Pin(root);
        foreach(string part in cwd.Substring(3).Split('\\'))parent=Child(parent,part,Open);
        parent=Child(parent,".work",OpenIf);
        parent=Child(parent,"desk-writer",OpenIf);
        // Native equivalents of FileMode.CreateNew, FileShare.None and FileOptions.WriteThrough.
        var handle=new Microsoft.Win32.SafeHandles.SafeFileHandle(Child(parent,attempt+".log",CreateNew),true);
        try {return new FileStream(handle,FileAccess.Write,4096,false);}
        catch {handle.Dispose();throw;}
    }
    static int Main(string[] args) {
        IntPtr job=None;
        try {
            if(IntPtr.Size!=8||args.Length<3||args[0].Length!=64||
               !System.Text.RegularExpressions.Regex.IsMatch(args[0],"^[0-9a-f]{64}$"))return 90;
            Thread.CurrentThread.CurrentCulture=System.Globalization.CultureInfo.InvariantCulture;
            int timeout=int.Parse(args[1],System.Globalization.CultureInfo.InvariantCulture);
            if(timeout<1||timeout>3600000||!Path.IsPathRooted(args[2]))return 90;
            var cmd=new StringBuilder();
            for(int i=2;i<args.Length;i++){if(i>2)cmd.Append(' ');cmd.Append(Quote(args[i]));}
            journal=OpenJournal(args[0]);
            job=CreateJobObjectW(None,None);Check(job!=None);
            // x64 JOBOBJECT_EXTENDED_LIMIT_INFORMATION. Kill on last handle close.
            var limits=new byte[144];
            BitConverter.GetBytes(0x2000).CopyTo(limits,16);
            Check(SetInformationJobObject(job,9,limits,limits.Length));
            IntPtr input,outRead,errRead;
            var si=new Startup{size=Marshal.SizeOf(typeof(Startup)),flags=0x100};
            Pipe(out si.input,out input,true);Close(ref input);
            Pipe(out outRead,out si.output,false);Pipe(out errRead,out si.error,false);
            IntPtr bytes=None;
            InitializeProcThreadAttributeList(None,2,0,ref bytes);
            if(bytes==None)return 91;
            si.attrs=Marshal.AllocHGlobal(bytes);
            Check(InitializeProcThreadAttributeList(si.attrs,2,0,ref bytes));
            var handles=Bind(si.attrs,0x20002,si.input,si.output,si.error);
            // PROC_THREAD_ATTRIBUTE_JOB_LIST. No gap between create and containment.
            var jobs=Bind(si.attrs,0x2000D,job);
            ProcessInfo pi;
            Check(CreateProcessW(args[2],cmd,None,None,true,0x08080000,None,None,ref si,out pi));
            DeleteProcThreadAttributeList(si.attrs);
            Marshal.FreeHGlobal(jobs);Marshal.FreeHGlobal(handles);Marshal.FreeHGlobal(si.attrs);
            Close(ref si.input);Close(ref si.output);Close(ref si.error);Close(ref pi.thread);
            var timer=System.Diagnostics.Stopwatch.StartNew();
            Send("W1 "+args[0]+" "+pi.pid,true);
            var stdout=Drain(outRead,"stdout");var stderr=Drain(errRead,"stderr");
            if(WaitForSingleObject(pi.process,timeout)!=0)return 93;
            int code;Check(GetExitCodeProcess(pi.process,out code));Close(ref pi.process);
            // JOBOBJECT_BASIC_ACCOUNTING_INFORMATION.ActiveProcesses, not just parent.
            var accounting=new byte[48];
            do {
                if(timer.ElapsedMilliseconds>=timeout)return 93;
                Check(QueryInformationJobObject(job,1,accounting,accounting.Length,None));
                if(BitConverter.ToUInt32(accounting,40)==0)break;
                Thread.Sleep(20);
            } while(true);
            Close(ref job);
            if(!stdout.Join(2000)||!stderr.Join(2000))return 94;
            Close(ref outRead);Close(ref errRead);
            string last="Z "+args[0]+" "+pi.pid+" "+code+" "+sequence+" "+Summary(0)+" "+Summary(1)+" 0 0";
            byte[] end=Encoding.ASCII.GetBytes(last);
            hash.TransformFinalBlock(end,0,end.Length);
            Send(last+" "+Convert.ToBase64String(hash.Hash),false);
            return 0;
        } catch(Win32Exception error) {
            Console.Error.WriteLine("Writer supervisor Windows error "+error.NativeErrorCode);
            return 91;
        } catch {return 95;}
        finally {
            if(job!=None)CloseHandle(job);
            try {if(journal!=null)journal.Dispose();}
            finally {for(int i=pins.Count-1;i>=0;i--)CloseHandle(pins[i]);}
        }
    }
}

