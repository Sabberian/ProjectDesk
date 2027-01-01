using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;

// A nested job for the compiler only. DeskWriter remains the outer supervisor.
// No inheritable job handle, no breakaway, no discovery of other processes.
internal static class Work17Compiler {
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern IntPtr CreateJobObjectW(IntPtr attributes, string name);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool SetInformationJobObject(IntPtr job, int type, byte[] limits, int size);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    static int Main(string[] args) {
        if (IntPtr.Size!=8 || args.Length!=1 ||
            !System.Text.RegularExpressions.Regex.IsMatch(args[0],@"\A[0-9a-f]{64}\z") ||
            Environment.GetEnvironmentVariable("ELECTRON_RUN_AS_NODE")!="1") return 80;
        var job=CreateJobObjectW(IntPtr.Zero,null);
        var limits=new byte[144];
        BitConverter.GetBytes(0x2000).CopyTo(limits,16);
        // The OS closes this handle on exit, including timeout/cancellation.
        if (job==IntPtr.Zero || !SetInformationJobObject(job,9,limits,limits.Length) ||
            !AssignProcessToJobObject(job,Process.GetCurrentProcess().Handle)) {
            Console.Error.WriteLine("Compiler job admission failed: "+Marshal.GetLastWin32Error());
            return 81;
        }
        var exe=Path.GetFullPath(@"dist\v3.0.101\ProjectDesk-win32-x64\ProjectDesk.exe");
        var launch=new ProcessStartInfo(exe,"scripts/w17-native-report.cjs --compiler "+args[0]);
        launch.UseShellExecute=false;
        using(var compiler=Process.Start(launch)) {
            compiler.WaitForExit();
            return compiler.ExitCode;
        }
    }
}
