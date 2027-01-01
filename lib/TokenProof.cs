using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.Principal;
internal static class TokenProof {
 [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint rights,bool inherit,int id);
 [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
 [DllImport("advapi32.dll")] static extern bool OpenProcessToken(IntPtr h,uint access,out IntPtr tok);
 [DllImport("advapi32.dll")] static extern bool GetTokenInformation(IntPtr t,int cls,out int v,int len,out int used);
 static string Inspect(int pid){
  var process=OpenProcess(0x1000,false,pid);
  if(process==IntPtr.Zero)throw new InvalidOperationException();
  try{
   IntPtr token;
   if(!OpenProcessToken(process,10,out token))throw new InvalidOperationException();
   try{
    int elevated,used;
    if(!GetTokenInformation(token,20,out elevated,4,out used)||used!=4)throw new InvalidOperationException();
    using(var identity=new WindowsIdentity(token)){
     bool admin=new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator);
     return (elevated==0?"0":"1")+(admin?"1":"0");
    }
   }finally{CloseHandle(token);}
  }finally{CloseHandle(process);}
 }
 [StructLayout(LayoutKind.Sequential)] struct Memory {
   public uint length,load;
   public ulong totalPhys,availPhys,totalPage,availPage,totalVirtual,availVirtual,extended;
 }
 [DllImport("kernel32.dll")] static extern bool GlobalMemoryStatusEx(ref Memory state);
 public static int Main(string[] args){
  try{
   if(args.Length!=1)return 2;
   if(args[0]=="memory"){
     var m=new Memory();m.length=(uint)Marshal.SizeOf(typeof(Memory));
     if(!GlobalMemoryStatusEx(ref m))return 3;
     Console.WriteLine(m.availPage/1048576UL);return 0;
   }
   Console.WriteLine(Inspect(int.Parse(args[0]))+":"+Inspect(Process.GetCurrentProcess().Id));
   return 0;
  }catch{return 3;}
 }
}
