using Microsoft.Win32;
using System;
using System.IO;
using System.IO.Compression;
using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows.Forms;
using System.Reflection;
using System.Runtime.InteropServices;

namespace Covo {
    internal static partial class Program {
#if LAB
        static readonly string Lab=Environment.GetEnvironmentVariable("COVO_SETUP_LAB");
        static readonly string Scope=@"Software\CovoTest\"+Lab+@"\";
        static readonly string LabHome=Path.Combine(Path.GetTempPath(),"CovoTest-"+Lab);
#if COEXISTENCE
        static readonly string Root=Path.Combine(LabHome,"Programs",Folder);
        static readonly string Menu=Path.Combine(LabHome,"Menu",MenuFolder);
#else
        static readonly string Root=LabHome;
        static readonly string Menu=Path.Combine(Root,"Menu");
#endif
#else
        static readonly string Root=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"Programs",Folder);
        const string Scope="";
        static readonly string Menu=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs),MenuFolder);
#endif
#if BETA
        // The previously distributed builds were beta. Preserve their login store and ownership marker.
        internal const string Product="Covo Beta";
        const string Identity="dev.covo.windows",Name="CovoDesktop",Scheme="covo",Folder="Covo",MenuFolder="Covo Beta";
#else
        internal const string Product="Covo";
        const string Identity="dev.covo.windows.stable",Name="CovoStable",Scheme="covo-stable",Folder="Covo Stable",MenuFolder="Covo Stable";
#endif
        const string Run=@"Software\Microsoft\Windows\CurrentVersion\Run";
        const string Protocol=@"Software\Classes\"+Scheme;
        const string AppId=@"Software\Classes\AppUserModelId\"+Identity;
        const string Remove=@"Software\Microsoft\Windows\CurrentVersion\Uninstall\"+Name;
        static readonly string Launcher=Path.Combine(Root,"Covo.exe");
        static readonly string Pointer=Path.Combine(Root,"active");
        static readonly string[] Shortcuts={Product,Product+" の更新と修復",Product+" のアンインストール"};
        static readonly string[] Options={"","--repair","--uninstall"};
        static string Quote(string path){return "\""+path+"\"";}
        static string Read(string key,string name){
            using(var k=Registry.CurrentUser.OpenSubKey(Scope+key))
                return k==null?null:k.GetValue(name) as string;
        }
        static void Write(string key,string name,string value){
            using(var k=Registry.CurrentUser.CreateSubKey(Scope+key)){
                if(value==null)k.DeleteValue(name,false);
                else k.SetValue(name,value,RegistryValueKind.String);
            }
        }
        static int Choice(){
            var cmd=Read(Run,Name);
            return cmd==null?0:cmd.EndsWith(" --tray",StringComparison.Ordinal)?1:2;
        }
        static void EnsureFolder(string folder){
            Directory.CreateDirectory(folder);
            if((File.GetAttributes(folder)&FileAttributes.ReparsePoint)!=0)throw new IOException("folder");
        }
        static void Atomic(string file,byte[] bytes){
            var tmp=file+"."+Guid.NewGuid().ToString("N")+".part";
            try{
                using(var f=new FileStream(tmp,FileMode.CreateNew,FileAccess.Write,FileShare.None)){
                    f.Write(bytes,0,bytes.Length);f.Flush(true);
                }
                if(File.Exists(file))File.Replace(tmp,file,null);
                else File.Move(tmp,file);
            }finally{File.Delete(tmp);}
        }
        static string Digest(byte[] bytes){
            using(var sha=SHA256.Create())return BitConverter.ToString(sha.ComputeHash(bytes)).Replace("-","").ToLowerInvariant();
        }
        static string Payload(string hash){
            if(hash==null||!Regex.IsMatch(hash,@"\A[a-f0-9]{64}\z"))throw new InvalidDataException();
            return Path.Combine(Root,"versions",hash,"CovoDesktop.exe");
        }
        static string Active(){
            var hash=Installed(Pointer).Hash;
            var path=Payload(hash);
            if(Digest(File.ReadAllBytes(path))!=hash)throw new InvalidDataException();
            return path;
        }
        static string DesktopFile {
            get {
#if LAB
                string desktop=LabHome;
#else
                string desktop=Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
#endif
                if(String.IsNullOrEmpty(desktop))throw new IOException();
                return Path.Combine(desktop,Product+".lnk");
            }
        }
        static bool DesktopShortcut(bool remove){
            try{
                string target=DesktopFile,source=Path.Combine(Menu,Shortcuts[0]+".lnk");
                if(!File.Exists(target)){
                    if(!remove)File.Copy(source,target,false);
                    return true;
                }
                if((File.GetAttributes(target)&FileAttributes.ReparsePoint)!=0)return false;
                dynamic shell=Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
                dynamic link=shell.CreateShortcut(target);
                try{
                    if(!Launcher.Equals(link.TargetPath,StringComparison.OrdinalIgnoreCase)||link.Arguments!="")return false;
                }finally{Marshal.FinalReleaseComObject(link);Marshal.FinalReleaseComObject(shell);}
                if(remove)File.Delete(target);
                return true;
            }catch{return false;}
        }
        static void Shortcut(int i){
            dynamic shell=Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
            dynamic link=shell.CreateShortcut(Path.Combine(Menu,Shortcuts[i]+".lnk"));
            try{
                link.TargetPath=Launcher;link.Arguments=Options[i];
                link.Description=Shortcuts[i];link.WorkingDirectory=Root;
                link.IconLocation=Launcher+",0";link.Save();
            }finally{Marshal.FinalReleaseComObject(link);Marshal.FinalReleaseComObject(shell);}
        }
        // Only migrate existing, plain Covo shortcuts. Never create a pin or
        // rewrite links to another channel, executable, or custom command.
        static void RepairPins(){
#if LAB && COEXISTENCE
            string pins=Path.Combine(LabHome,"TestPins");
#elif LAB
            string pins=Path.Combine(Root,"TestPins");
#else
            string pins=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
                @"Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar");
#endif
            try{
                if(!Directory.Exists(pins)||(File.GetAttributes(pins)&FileAttributes.ReparsePoint)!=0)return;
                foreach(var file in Directory.GetFiles(pins,"Covo*.lnk")){
                    try{
                        if((File.GetAttributes(file)&FileAttributes.ReparsePoint)!=0)continue;
                        dynamic shell=Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
                        dynamic link=null;
                        try{
                            link=shell.CreateShortcut(file);
                            string target=link.TargetPath;
                            if(!String.IsNullOrEmpty((string)link.Arguments)||String.IsNullOrEmpty(target))continue;
                            var hash=Path.GetFileName(Path.GetDirectoryName(target));
                            if(!Regex.IsMatch(hash,@"\A[a-f0-9]{64}\z")||!String.Equals(target,Payload(hash),StringComparison.OrdinalIgnoreCase))continue;
                            link.TargetPath=Launcher;link.WorkingDirectory=Root;link.IconLocation=Launcher+",0";link.Save();
                        }finally{
                            if(link!=null)Marshal.FinalReleaseComObject(link);
                            Marshal.FinalReleaseComObject(shell);
                        }
                    }catch{/* A locked or unrelated shortcut cannot block an update. */}
                }
            }catch{/* Explorer profiles may not have a writable pins directory. */}
        }
        static void Register(int startup,string version){
            RepairPins();
#if BETA && !LAB
            bool upgrading=Read(Remove,"CovoOwner")==Launcher;
#endif
            Write(Remove,"CovoOwner",Launcher);
            EnsureFolder(Menu);
            for(int i=0;i<Shortcuts.Length;i++)Shortcut(i);
#if BETA && !LAB
            if(upgrading){
                var oldMenu=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs),"Covo");
                if(FolderExists(oldMenu)){
                    foreach(var shortcut in Shortcuts){
                        var path=Path.Combine(oldMenu,shortcut.Replace("Covo Beta","Covo")+".lnk");
                        if(!File.Exists(path))continue;
                        dynamic shell=Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
                        dynamic link=shell.CreateShortcut(path);
                        try{if(String.Equals(link.TargetPath,Launcher,StringComparison.OrdinalIgnoreCase))File.Delete(path);}
                        finally{Marshal.FinalReleaseComObject(link);Marshal.FinalReleaseComObject(shell);}
                    }
                    EmptyFolder(oldMenu);
                }
            }
#endif
            Write(Protocol, "CovoOwner",Launcher);
            Write(Protocol,"","URL:"+Product);Write(Protocol,"URL Protocol","");
            Write(Protocol+@"\DefaultIcon","",Quote(Launcher)+",0");
            Write(Protocol+@"\shell\open\command","",Quote(Launcher)+" --link \"%1\"");
            Write(AppId,"CovoOwner",Launcher);
            Write(AppId,"DisplayName",Product);Write(AppId,"IconUri",Path.Combine(Root,"Covo.png"));
            Write(AppId,"IconBackgroundColor","0");
            Write(Remove,"DisplayName",Product);
            Write(Remove,"Publisher","Covo");Write(Remove,"InstallLocation",Root);
            Write(Remove,"DisplayVersion",version);Write(Remove,"DisplayIcon",Launcher);
            Write(Remove,"UninstallString",Quote(Launcher)+" --uninstall");
            Write(Run,Name,startup==0?null:Quote(Launcher)+(startup==1?" --tray":""));
        }
        static bool RuntimePresent(){
            const string key=@"Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";
            foreach(var hive in new[]{RegistryHive.LocalMachine,RegistryHive.CurrentUser})
                using(var registry=RegistryKey.OpenBaseKey(hive,RegistryView.Registry32))
                using(var client=registry.OpenSubKey(key)){
                    Version v;
                    if(client!=null&&Version.TryParse(client.GetValue("pv") as string,out v)&&v.Major>0)return true;
                }
            return false;
        }
        static bool Supported(){
            int build;
            return Environment.Is64BitOperatingSystem&&Int32.TryParse(Registry.GetValue(@"HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows NT\CurrentVersion","CurrentBuildNumber","") as string,out build)&&build>=19045;
        }
        static bool Running(){
            foreach(var p in Process.GetProcessesByName("CovoDesktop")){
                using(p){
                    try{
                        if(p.MainModule.FileName.StartsWith(Root+@"\",StringComparison.OrdinalIgnoreCase))return true;
                    }catch(InvalidOperationException){}catch(System.ComponentModel.Win32Exception){}
                }
            }
            return false;
        }
        static byte[] Resource(string name){
            using(var data=Assembly.GetExecutingAssembly().GetManifestResourceStream(name))
            using(var mem=new MemoryStream()){
                if(data==null)throw new InvalidDataException();
                data.CopyTo(mem);
                return mem.ToArray();
            }
        }
        static void CheckOwnership(){
            var auto=Read(Run,Name);
            if(auto!=null&&auto!=Quote(Launcher)&&auto!=Quote(Launcher)+" --tray")throw new IOException("occupied");
            if(Directory.Exists(Root)){
                EnsureFolder(Root);
                var marker=Path.Combine(Root,"install.id");
                if(!File.Exists(marker)||File.ReadAllText(marker)!=Identity){
                    if(Directory.GetFileSystemEntries(Root).Length!=0)throw new IOException("occupied");
                }
            }
            if(Directory.Exists(Menu)){
                EnsureFolder(Menu);
                if(Read(Remove,"CovoOwner")!=Launcher&&Directory.GetFileSystemEntries(Menu).Length!=0)throw new IOException("occupied");
            }
            foreach(var path in new[]{Protocol,AppId,Remove}){
                using(var key=Registry.CurrentUser.OpenSubKey(Scope+path)){
                    if(key!=null&&!Launcher.Equals(key.GetValue("CovoOwner") as string,StringComparison.OrdinalIgnoreCase))
                        throw new IOException("occupied");
                }
            }
        }
        static void Exclusive(Action operation){
            using(var mutex=new System.Threading.Mutex(false,@"Local\CovoSetup-"+Digest(Encoding.UTF8.GetBytes(Root)))){
                try{if(!mutex.WaitOne(0))throw new IOException("busy");}
                catch(System.Threading.AbandonedMutexException){}
                try{operation();}finally{mutex.ReleaseMutex();}
            }
        }
        static void Install(int startup,Action<string,int> progress){
            Exclusive(()=>InstallFiles(startup,progress));
        }
        static void InstallFiles(int startup,Action<string,int> progress){
            if(!Supported()||!RuntimePresent()||startup<0||startup>2)throw new InvalidOperationException();
            if(Running())throw new IOException("running");
            CheckOwnership();
            EnsureFolder(Root);
            var marker=Path.Combine(Root,"install.id");
            if(!File.Exists(marker))Atomic(marker,Encoding.ASCII.GetBytes(Identity));
            var versions=Path.Combine(Root,"versions");EnsureFolder(versions);
            progress("ファイルを確認中",10);
            var package=new Package(Resource("release"));
            if(package.Number!=new Version(Build.Version)||Digest(Resource("launcher"))!=package.Shell)throw new InvalidDataException();
            if(File.Exists(Pointer)&&Installed(Pointer).Number>package.Number)throw new InvalidDataException();
            var bytes=package.Expand(Resource("app"));
            string hash=Digest(bytes),path=Payload(hash);
            if(new DriveInfo(Path.GetPathRoot(Root)).AvailableFreeSpace<bytes.Length+8388608L)throw new IOException("space");
            EnsureFolder(Path.GetDirectoryName(path));
            progress("インストール中",34);
            if(!File.Exists(path)||Digest(File.ReadAllBytes(path))!=hash)Atomic(path,bytes);
            if(Digest(File.ReadAllBytes(path))!=hash)throw new InvalidDataException();
            progress("起動の準備中",65);
            var shell=Resource("launcher");
            Atomic(Path.Combine(Root,"Covo.png"),Resource("icon"));
            if(!File.Exists(Launcher)||Digest(File.ReadAllBytes(Launcher))!=Digest(shell))Atomic(Launcher,shell);
#if LAB
            if(Environment.GetEnvironmentVariable("COVO_SETUP_INTERRUPT")=="1")throw new OperationCanceledException();
#endif
            progress("Windows に登録中",85);
            Register(startup,Build.Version);
            Atomic(Record(hash),package.Data);
            File.Delete(Pending);File.Delete(Failed);File.Delete(Trial);File.Delete(Previous);
            Atomic(Pointer,Encoding.ASCII.GetBytes(hash));
            progress("完了",100);
        }
        static void EmptyFolder(string path){
            if(Directory.Exists(path)&&Directory.GetFileSystemEntries(path).Length==0)Directory.Delete(path);
        }
        static string RetiredPath(){
#if LAB
            return Path.Combine(Path.GetTempPath(),"Covo-"+Lab+".tmp");
#else
            return Path.Combine(Path.GetTempPath(),"Covo-"+Guid.NewGuid().ToString("N")+".tmp");
#endif
        }
#if LAB
        static readonly string ProfileHome=Path.Combine(Root,"test-profile");
#else
        static readonly string ProfileHome=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),Identity);
#endif
        static bool FolderExists(string path){
            try{
                var flags=File.GetAttributes(path);
                if((flags&FileAttributes.ReparsePoint)!=0||(flags&FileAttributes.Directory)==0)throw new IOException("occupied");
                return true;
            }catch(DirectoryNotFoundException){return false;}catch(FileNotFoundException){return false;}
        }
        static void EraseFolder(string path){
            if(!FolderExists(path))return;
            foreach(string entry in Directory.GetFileSystemEntries(path)){
                var flags=File.GetAttributes(entry);
                if((flags&FileAttributes.ReparsePoint)!=0)throw new IOException("occupied");
                if((flags&FileAttributes.Directory)!=0)EraseFolder(entry);
                else File.Delete(entry);
            }
            Directory.Delete(path);
        }
        static void RemoveProfile(Action<string,int> report=null){
            if(Running())throw new IOException("running");
            CheckOwnership();
            if(Read(Remove,"CovoOwner")!=Launcher||!FolderExists(ProfileHome))throw new IOException("registration");
            string profile=Path.Combine(ProfileHome,"EBWebView");
            string retired=Path.Combine(ProfileHome,"EBWebView.covo-removing");
            if(FolderExists(profile)){
                if(FolderExists(retired))EraseFolder(retired);
                // Only the signed installed client can authenticate its own linked device.
                using(var child=Process.Start(new ProcessStartInfo(Active(),"--remove-device"){UseShellExecute=false,WorkingDirectory=Root})){
                    if(!child.WaitForExit(180000)||child.ExitCode!=47)throw new IOException("registration");
                }
                if(report!=null)report("保存データを整理中",18);
                MoveProfile(profile,retired);
            }else if(!FolderExists(retired))throw new IOException("registration");
            try{EraseFolder(retired);}catch(IOException){throw new IOException("profile");}
        }
        static void MoveProfile(string profile,string retired){
            for(int i=0;i<50;i++){
                if(Running()||!FolderExists(ProfileHome)||!FolderExists(profile))throw new IOException("profile");
                try{Directory.Move(profile,retired);return;}
                catch(IOException){System.Threading.Thread.Sleep(200);}
            }
            throw new IOException("profile");
        }
        static void Uninstall(Action<string,int> report=null){Exclusive(()=>UninstallFiles(report));}
        static void UninstallFiles(Action<string,int> report){
            if(Running())throw new IOException("running");
            CheckOwnership();
            if(!Launcher.Equals(Read(Remove,"CovoOwner"),StringComparison.OrdinalIgnoreCase))throw new IOException("owner");
            if((File.GetAttributes(Root)&FileAttributes.ReparsePoint)!=0)throw new IOException();
            if(report!=null)report("アプリを削除中",38);
            var versions=Path.Combine(Root,"versions");
            if(Directory.Exists(versions)){
                EnsureFolder(versions);
                foreach(var dir in Directory.GetDirectories(versions)){
                    if(!Regex.IsMatch(Path.GetFileName(dir),@"\A[a-f0-9]{64}\z"))continue;
                    EnsureFolder(dir);
                    File.Delete(Path.Combine(dir,"release"));File.Delete(Path.Combine(dir,"Manager.exe"));
                    File.Delete(Payload(Path.GetFileName(dir)));EmptyFolder(dir);
                }
                EmptyFolder(versions);
            }
            DesktopShortcut(true);
            if(report!=null)report("ショートカットを削除中",65);
            if(Directory.Exists(Menu)){
                EnsureFolder(Menu);
                foreach(var name in Shortcuts)File.Delete(Path.Combine(Menu,name+".lnk"));
                EmptyFolder(Menu);
            }
            var auto=Read(Run,Name);
            if(auto==Quote(Launcher)||auto==Quote(Launcher)+" --tray")Write(Run,Name,null);
            foreach(string key in new[]{Protocol,AppId,Remove})
                if(Read(key,"CovoOwner")==Launcher)Registry.CurrentUser.DeleteSubKeyTree(Scope+key,false);
            if(report!=null)report("残りのファイルを整理中",88);
            foreach(var file in new[]{Stamp,Mode,Pending,Previous,Failed,Trial})File.Delete(file);
            File.Delete(Pointer);File.Delete(Path.Combine(Root,"Covo.png"));
            if(Launcher.Equals(Application.ExecutablePath,StringComparison.OrdinalIgnoreCase))
                File.Move(Launcher,RetiredPath());
            else File.Delete(Launcher);
            File.Delete(Path.Combine(Root,"install.id"));
            EmptyFolder(Root);
            if(report!=null)report("完了",100);
        }
    }
}
