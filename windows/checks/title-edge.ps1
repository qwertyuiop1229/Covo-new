# Use a verified candidate from channels.ps1. Run only the isolated login smoke profile.
param([Parameter(Mandatory=$true)][string]$Candidate,[switch]$Maximize)
$ErrorActionPreference='Stop'
$native=(Get-Content -LiteralPath (Join-Path $Candidate 'windows.release'))[6]
if($native -notmatch '^[a-f0-9]{64}$'){throw 'Unexpected native digest'}
if(-not ('CovoEdgeProbe' -as [type])){
Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
public static class CovoEdgeProbe {
    delegate bool Visitor(IntPtr hwnd, IntPtr data);
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int Left, Top, Right, Bottom; }
    [DllImport("user32")] static extern bool EnumWindows(Visitor fn, IntPtr data);
    [DllImport("user32")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32", CharSet=CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr parent, IntPtr last, string cls, string name);
    [DllImport("user32")] static extern bool GetClientRect(IntPtr hwnd, out Rect rect);
    [DllImport("user32")] static extern int GetWindowRgn(IntPtr hwnd,IntPtr rgn);
    [DllImport("dwmapi")] static extern int DwmGetWindowAttribute(IntPtr hwnd,int attr,out int value,int size);
    static void CheckCorners(IntPtr hwnd) {
        int preference;
        if(DwmGetWindowAttribute(hwnd,33,out preference,4)!=0 || preference!=2)
            throw new Exception("Missing Windows 11 rounded corner preference");
    }
    [DllImport("user32")] static extern int GetDpiForWindow(IntPtr hwnd);
    [DllImport("user32")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32")] static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int w, int h, uint flags);
    [DllImport("user32")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("gdi32")] static extern IntPtr CreateRectRgn(int x,int y,int right,int bottom);
    [DllImport("gdi32")] static extern bool PtInRegion(IntPtr rgn,int x,int y);
    [DllImport("gdi32")] static extern bool RectInRegion(IntPtr rgn, ref Rect rect);
    [DllImport("gdi32")] static extern bool DeleteObject(IntPtr rgn);

    [DllImport("user32")] static extern bool GetWindowRect(IntPtr hwnd,out Rect r);
    [DllImport("user32")] static extern IntPtr SendMessage(IntPtr hwnd, uint msg, IntPtr wp, IntPtr lp);
    static int Hit(IntPtr hwnd,int x,int y){
        return SendMessage(hwnd,0x84,IntPtr.Zero,new IntPtr((x&65535)|(y<<16))).ToInt32();
    }
    [StructLayout(LayoutKind.Sequential)] struct Point { public int X,Y; }
    [DllImport("user32")] static extern bool ClientToScreen(IntPtr hwnd,ref Point pt);
    [DllImport("user32")] static extern bool IsZoomed(IntPtr hwnd);
    [DllImport("user32")] static extern bool ShowWindow(IntPtr hwnd,int cmd);
    [DllImport("user32",CharSet=CharSet.Unicode,SetLastError=true)]
    static extern IntPtr CreateDesktop(string name,IntPtr device,IntPtr mode,uint flags,uint access,IntPtr security);
    [DllImport("user32")] static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("user32")] static extern bool EnumDesktopWindows(IntPtr desktop,Visitor fn,IntPtr data);
    [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]
    struct Startup {
        public int size;
        public string reserved, desktop, title;
        public int x,y,width,height,columns,rows,fill,flags;
        public short show,padding;
        public IntPtr extra,input,output,error;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Info { public IntPtr process, thread; public int pid, tid; }
    [DllImport("kernel32",CharSet=CharSet.Unicode,SetLastError=true)]
    static extern bool CreateProcess(string exe,System.Text.StringBuilder cmd,IntPtr proc,IntPtr thread,
        bool inherit,uint flags,IntPtr env,string cwd,ref Startup startup,out Info info);
    [DllImport("kernel32")] static extern bool GetExitCodeProcess(IntPtr handle,out uint code);
    [DllImport("kernel32")] static extern bool CloseHandle(IntPtr handle);

    // A separate desktop lets the actual window change state without taking focus
    // or resizing anything on the user's input desktop. Never switch desktops.
    public static string Isolated(string exe) {
        string name="CovoProbe"+Guid.NewGuid().ToString("N");
        var desktop=CreateDesktop(name,IntPtr.Zero,IntPtr.Zero,0,0x1ff,IntPtr.Zero);
        if(desktop==IntPtr.Zero) throw new System.ComponentModel.Win32Exception();
        var prior=SetThreadDpiAwarenessContext(new IntPtr(-4));
        try {
            Startup start=new Startup { size=Marshal.SizeOf(typeof(Startup)),desktop=name };
            Info info;
            if(!CreateProcess(exe,new System.Text.StringBuilder("CovoTitleCheck.exe --verify-login-screen"),
                IntPtr.Zero,IntPtr.Zero,false,0,IntPtr.Zero,null,ref start,out info))
                throw new System.ComponentModel.Win32Exception();
            try {
                using(var child=Process.GetProcessById(info.pid)) {
                    string result;
                    try {result=Check(child,desktop);}
                    finally {if(!child.WaitForExit(40000))throw new Exception("Login smoke did not finish");}
                    uint code;
                    if(!GetExitCodeProcess(info.process,out code)||code!=0)throw new Exception("Login smoke failed: "+code);
                    return result;
                }
            } finally { CloseHandle(info.thread); CloseHandle(info.process); }
        } finally {
            if(prior!=IntPtr.Zero) SetThreadDpiAwarenessContext(prior);
            CloseDesktop(desktop);
        }
    }
    static string Check(Process process,IntPtr desktop) {
        IntPtr main=IntPtr.Zero, grip=IntPtr.Zero;
        var timer=Stopwatch.StartNew();
        while(!process.HasExited && timer.ElapsedMilliseconds<10000 && grip==IntPtr.Zero) {
            Visitor visit=delegate(IntPtr hwnd, IntPtr unused) {
                uint pid;
                GetWindowThreadProcessId(hwnd,out pid);
                if(pid!=process.Id || IsWindowVisible(hwnd)) return true;
                grip=FindWindowEx(hwnd,IntPtr.Zero,"TAURI_DRAG_RESIZE_BORDERS","TAURI_DRAG_RESIZE_WINDOW");
                if(grip!=IntPtr.Zero) main=hwnd;
                return grip==IntPtr.Zero;
            };
            if(desktop==IntPtr.Zero) EnumWindows(visit,IntPtr.Zero);
            else EnumDesktopWindows(desktop,visit,IntPtr.Zero);
            Thread.Sleep(10);
        }
        if(grip==IntPtr.Zero) throw new Exception("No isolated resize window");
        int dpi=GetDpiForWindow(main);
        if(dpi<=0) throw new Exception("DPI unavailable");
        IntPtr region=CreateRectRgn(0,0,0,0);
        try {
            string sizes="";
            int previous=0;
            foreach(int width in new[]{0,960,1250}) {
                if(process.HasExited || IsWindowVisible(main)) throw new Exception("Lost hidden test window");
                if(width!=0 && !SetWindowPos(main,IntPtr.Zero,0,0,width*dpi/96,640*dpi/96,0x16))
                    throw new Exception("Resize failed");
                Rect r;
                if(!GetClientRect(grip,out r) || r.Right<=0 || r.Bottom<=0 || previous==r.Right || GetWindowRgn(grip,region)==0)
                    throw new Exception("Missing or stale resize region");
                previous=r.Right;
                Rect top=new Rect { Right=r.Right, Bottom=(38*dpi+95)/96 };
                if(RectInRegion(region,ref top)) throw new Exception("Top strip intercepted at width "+r.Right);
                Rect win,client;
                if(!GetWindowRect(main,out win) || !GetWindowRect(grip,out client))
                    throw new Exception("Missing screen coordinates");
                // HTCLIENT = 1. The parent and child have independent hit tests.
                for(int dx=0;dx<=44*dpi/96;dx+=4) {
                    foreach(int dy in new[]{0,1,top.Bottom/2,top.Bottom-1}) {
                        if(Hit(main,win.Left+dx,win.Top+dy)!=1 ||
                           Hit(main,win.Right-1-dx,win.Top+dy)!=1)
                            throw new Exception("Parent intercepted title corner at offset "+dx+","+dy+" hit "+Hit(main,win.Left+dx,win.Top+dy)+","+Hit(main,win.Right-1-dx,win.Top+dy));
                    }
                }
                if(win.Left!=client.Left || win.Right!=client.Right || win.Top!=client.Top)
                    throw new Exception("WebView does not reach outer corners");
                // The left, right and bottom must still route to their native grips.
                if(Hit(main,win.Left,win.Top+r.Bottom/2)!=10 ||
                   Hit(main,win.Right-1,win.Top+r.Bottom/2)!=11 ||
                   Hit(main,win.Left+r.Right/2,win.Bottom-1)!=15 ||
                   !PtInRegion(region,0,r.Bottom/2) || !PtInRegion(region,r.Right-1,r.Bottom/2) ||
                   !PtInRegion(region,r.Right/2,r.Bottom-1))
                    throw new Exception("Missing side or bottom grip");
                CheckCorners(main);
                sizes+=" "+r.Right+"x"+r.Bottom;
            }
            if(desktop!=IntPtr.Zero) {
                Rect normal;
                if(!GetWindowRect(main,out normal))throw new Exception("No normal frame");
                for(int round=0;round<2;round++) {
                    ShowWindow(main,3); // SW_MAXIMIZE
                    Rect zoom,child;
                    if(!IsZoomed(main) || !GetClientRect(main,out zoom) || !GetClientRect(grip,out child))
                        throw new Exception("Maximize failed");
                    if(child.Right!=0 || child.Bottom!=0)
                        throw new Exception("Resize grip still active when maximized");
                    var origin=new Point();
                    if(!ClientToScreen(main,ref origin) || zoom.Right<=0 || zoom.Bottom<=0 ||
                       Hit(main,origin.X,origin.Y)!=1 || Hit(main,origin.X+zoom.Right-1,origin.Y)!=1)
                        throw new Exception("Maximized title corners intercepted");
                    sizes+=" max:"+zoom.Right+"x"+zoom.Bottom;
                    ShowWindow(main,9); // SW_RESTORE
                    CheckCorners(main);
                    Rect restored;
                    if(IsZoomed(main) || !GetWindowRect(main,out restored) ||
                       restored.Right-restored.Left!=normal.Right-normal.Left ||
                       restored.Bottom-restored.Top!=normal.Bottom-normal.Top)
                        throw new Exception("Restore failed");
                    if(Hit(main,restored.Left,restored.Top)!=1 || Hit(main,restored.Right-1,restored.Top)!=1 ||
                       GetWindowRgn(grip,region)==0 || PtInRegion(region,previous-1,0) ||
                       !PtInRegion(region,previous-1,200))throw new Exception("Restore changed title hit tests");
                }
                ShowWindow(main,0);
            }
            return "DPI "+dpi+" full title strip clear, sides and bottom resizable:"+sizes;
        } finally { DeleteObject(region); }
    }
    public static string Run(Process process) {
        var prior=SetThreadDpiAwarenessContext(new IntPtr(-4));
        try {return Check(process,IntPtr.Zero);}
        finally {if(prior!=IntPtr.Zero) SetThreadDpiAwarenessContext(prior);}
    }
}
'@
}
$exe=Join-Path ([IO.Path]::GetTempPath()) ("CovoTitleCheck-"+[guid]::NewGuid().ToString('N')+".exe")
$dest=[IO.File]::Open($exe,[IO.FileMode]::CreateNew)
try {
    try {
        $source=[IO.File]::OpenRead((Resolve-Path -LiteralPath (Join-Path $Candidate 'app.gz')).Path)
        try {
            $gzip=[IO.Compression.GZipStream]::new($source,[IO.Compression.CompressionMode]::Decompress)
            try {$gzip.CopyTo($dest)} finally {$gzip.Dispose()}
        } finally {$source.Dispose()}
    } finally {$dest.Dispose()}
    if((Get-FileHash -LiteralPath $exe).Hash -ne $native){throw 'Native payload mismatch'}
    if($Maximize) {
        [CovoEdgeProbe]::Isolated($exe)
        return
    }
    $child=Start-Process -FilePath $exe -WindowStyle Hidden -ArgumentList '--verify-login-screen' -PassThru
    try {
        [CovoEdgeProbe]::Run($child)
    } finally {
        if(!$child.WaitForExit(40000)){throw 'Login smoke did not finish'}
    }
    if($child.ExitCode -ne 0){throw "Login smoke failed: $($child.ExitCode)"}
} finally {
    Remove-Item -LiteralPath $exe
}
