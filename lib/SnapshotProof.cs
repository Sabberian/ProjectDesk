using System;
using System.IO;
using System.Security.Cryptography;
// Only a local, read-only snapshot. No project data or paths on stderr.
internal static class SnapshotProof {
  [System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
  struct Info {
    public uint Attributes;
    public System.Runtime.InteropServices.ComTypes.FILETIME Created, Accessed, Modified;
    public uint Volume, HighSize, LowSize, Links, HighIndex, LowIndex;
  }
  [System.Runtime.InteropServices.DllImport("kernel32.dll")]
  static extern bool GetFileInformationByHandle(Microsoft.Win32.SafeHandles.SafeFileHandle handle,out Info info);
  [System.Runtime.InteropServices.DllImport("kernel32.dll",CharSet=System.Runtime.InteropServices.CharSet.Unicode)]
  static extern uint GetFinalPathNameByHandle(Microsoft.Win32.SafeHandles.SafeFileHandle handle,System.Text.StringBuilder output,uint length,uint flags);
  [System.Runtime.InteropServices.DllImport("kernel32.dll")]
  static extern IntPtr GetStdHandle(int id);
  static bool Bound(Microsoft.Win32.SafeHandles.SafeFileHandle handle,string[] args){
    Info info;
    if(!GetFileInformationByHandle(handle,out info)||info.Volume.ToString()!=args[2]||
       (((ulong)info.HighIndex<<32)|info.LowIndex).ToString()!=args[3])return false;
    var name=new System.Text.StringBuilder(32768);
    uint len=GetFinalPathNameByHandle(handle,name,32768,0);
    return len>0&&len<32768&&String.Equals(name.ToString(),@"\\?\"+args[4],StringComparison.OrdinalIgnoreCase);
  }
  static int Main(string[] args) {
    try {
      int size;
      if((args.Length != 5 && args.Length != 6) || !Int32.TryParse(args[1],out size) || size < 0 ||
         size > 33554432 || !Path.IsPathRooted(args[0]) || args[0].StartsWith(@"\\") ||
         args[0].IndexOf(':',2) >= 0) return 2;
      var bytes = new byte[size];
      using(var stream = new FileStream(args[0], FileMode.Open, FileAccess.Read, FileShare.Read, 65536, FileOptions.SequentialScan)) {
        if(!Bound(stream.SafeFileHandle,args) || stream.Length != size) return 3;
        if(args.Length==6){
          using(var original=new Microsoft.Win32.SafeHandles.SafeFileHandle(GetStdHandle(-10),false)){
            if(args[5]!="inherited"||original.IsInvalid||!Bound(original,args))return 3;
          }
        }
        for(int i=0;i<size;) {
          int n=stream.Read(bytes,i,size-i);
          if(n<=0) return 3;
          i+=n;
        }
        if(stream.ReadByte()!=-1) return 3;
      }
      using(var sha=SHA256.Create()) Console.Write(BitConverter.ToString(sha.ComputeHash(bytes)).Replace("-","").ToLowerInvariant());
      return 0;
    } catch (Exception) { return 4; }
  }
}
