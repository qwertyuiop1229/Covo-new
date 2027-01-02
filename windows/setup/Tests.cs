#if LAB
using System;
using System.IO;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Windows.Forms;
using Microsoft.Win32;
namespace Covo {
    internal static partial class Program {
        static void Check(bool ok,string label){if(!ok)throw new Exception(label);}
        static void Capture(string name){
            ui.StartPosition=FormStartPosition.Manual;
            ui.Location=new Point(-24000,-24000);
            ui.ShowInTaskbar=false;
            bool activated=false;
            EventHandler onActivation=(s,e)=>activated=true;
            ui.Activated+=onActivation;
            try{ui.Show();}finally{ui.Activated-=onActivation;}
            Check(!activated&&!ui.ContainsFocus,"Offscreen test stole focus: "+name);
            ui.Refresh();
            using(var bitmap=new Bitmap(ui.Width,ui.Height)){
                ui.DrawToBitmap(bitmap,new Rectangle(0,0,ui.Width,ui.Height));
                bitmap.Save(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,name+".png"),ImageFormat.Png);
            }
        }
        static void RunInstalled(string option){
            using(var p=Process.Start(new ProcessStartInfo(Launcher,option){UseShellExecute=false,CreateNoWindow=true})){
                Check(p.WaitForExit(50000)&&p.ExitCode==0,option);
            }
        }
        static void TestResidentLink(bool pending){
#if FILES_ONLY
            Console.WriteLine("SKIP resident link (files-only run)");
            return;
#else
            var path=Active();
            Check(Process.GetProcessesByName("covo-desktop").Length==0,"Close development build before testing");
            // A separately installed channel uses a different single-instance ID.
            string other=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "Programs",Scheme=="covo"?"Covo Stable":"Covo","versions")+Path.DirectorySeparatorChar;
            foreach(var process in Process.GetProcessesByName("CovoDesktop")){
                using(process)Check(process.MainModule.FileName.StartsWith(other,StringComparison.OrdinalIgnoreCase),
                    "Close this channel before testing");
            }
            var info=new ProcessStartInfo(path,"--verify-resident"){UseShellExecute=false,CreateNoWindow=true,WorkingDirectory=Path.GetDirectoryName(path)};
            using(var first=Process.Start(info)){
                try{
                    System.Threading.Thread.Sleep(4000);
                    Check(!first.HasExited&&Running(),"installed resident");
                    RunInstalled("--link \""+Scheme+"://notice/CovoTest12345678\"");
                    Check(!first.HasExited&&Active()==path&&File.Exists(Pending)==pending,"resident version retained");
                    using(var probe=Process.Start(info))Check(probe.WaitForExit(8000)&&probe.ExitCode==0,"resident probe");
                    Check(first.WaitForExit(12000)&&first.ExitCode==10,"installed notification dispatch");
                    Check(!Running()&&Active()==path&&File.Exists(Pending)==pending,"resident exit");
                    Console.WriteLine("Installed notification route passed, pending="+pending);
                }finally{
                    if(!first.HasExited){first.Kill();first.WaitForExit(5000);}
                }
            }
#endif
        }
        static void TestUpdate(Action<string,int> log){
            var dir=AppDomain.CurrentDomain.BaseDirectory;
            int calls=0;
            Func<string,int,byte[]> feed=(name,size)=>{
                calls++;return File.ReadAllBytes(Path.Combine(dir,name.EndsWith(".release")?"0.1.1.release":"0.1.1.gz"));
            };
            Atomic(Mode,new byte[]{50});
            Check(!Stage(false,feed,log)&&calls==0,"manual network");
            Atomic(Mode,new byte[]{48});
            var old=Active();
            var corrupt=feed("x.release",0);corrupt[5]=(byte)(corrupt[5]==65?66:65);
            try{Stage(true,(n,l)=>corrupt,log);throw new Exception("signature");}catch(InvalidDataException){}
            try{Stage(true,(n,l)=>n.EndsWith(".release")?feed(n,l):new byte[1],log);throw new Exception("short");}catch(InvalidDataException){}
            Check(!File.Exists(Pending)&&Active()==old,"rejected");
            Environment.SetEnvironmentVariable("COVO_NO_SPACE","1");
            try{Stage(true,feed,log);throw new Exception("space check");}catch(IOException ex){Check(ex.Message=="space","space");}
            finally{Environment.SetEnvironmentVariable("COVO_NO_SPACE",null);}
            Check(Active()==old&&!File.Exists(Pending),"disk pressure");
            calls=0;
            Check(Stage(false,feed,log)&&Active()==old&&calls==2,"stage");
            Check(ReadyOffline()&&!Stage(false,feed,log)&&calls==2,"cache");
            TestResidentLink(true);
            File.WriteAllText(Payload(Installed(Pending).Hash),"bad");
            try{ApplyPending();throw new Exception("corrupt");}catch(InvalidDataException){}
            Check(Active()==old&&Stage(true,feed,log),"retry");
            foreach(var cut in new[]{"previous","trial","active"}){
                var start=new ProcessStartInfo(Launcher,"--finish"){UseShellExecute=false,CreateNoWindow=true};
                start.EnvironmentVariables["COVO_INTERRUPT_AT"]=cut;
                using(var p=Process.Start(start))Check(p.WaitForExit(15000)&&p.ExitCode==73,"cut "+cut);
                Check((Active()==old)==(cut!="active")&&File.Exists(Pending),"atomic switch "+cut);
            }
            RunInstalled("--finish");
            Check(File.ReadAllText(Previous)==Path.GetFileName(Path.GetDirectoryName(old)),"rollback target survived");
            Console.WriteLine("Simulated low space, termination before/after atomic switch and resume passed");
            Check(Active()!=old&&!File.Exists(Pending)&&Installed(Pointer).Number.ToString()=="0.1.1","apply");
            Check(!Stage(true,feed,log),"unchanged");
            Check(!Stage(true,(n,l)=>null,log)&&!File.Exists(Pending),"empty feed");
            using(ui=new Window()){
                NoUpdate();Capture("no-update");
                Check(ui.UpToDate,"up-to-date face");
                ((System.Windows.Forms.Button)ui.AcceptButton).PerformClick();
                Check(!ui.Visible,"close no update");
            }
            try{Install(0,log);throw new Exception("downgrade");}catch(InvalidDataException){}
            using(ui=new Window()){UpdatePage();Capture("update");Check(!ui.DesktopChoiceVisible,"no shortcut in update policy");ui.CaptureMenu(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"update-menu.png"));}
            using(ui=new Window()){
                CheckFailed(true);Capture("check-failed");
                ((System.Windows.Forms.Button)ui.CancelButton).PerformClick();
                Check(!ui.Visible,"back exits standalone update check");
            }
            TestRecovery(dir,log,feed,old);
            Console.WriteLine("signature, interruption, retry, cache, exit apply and downgrade passed");
        }
        static void TestRecovery(string dir,Action<string,int> log,Func<string,int,byte[]> feed,string old){
            Func<string,int,byte[]> hot=(name,size)=>File.ReadAllBytes(Path.Combine(dir,name.EndsWith(".release")?"0.1.2.release":name.EndsWith(".exe")?"manager-test.exe":"0.1.2.gz"));
            Func<string,int,byte[]> offline=(name,size)=>{throw new IOException("offline");};
            foreach(string arg in new[]{"--fault-exit","--fault-stall","--signal"}){
                using(var p=Process.Start(new ProcessStartInfo(Launcher,arg){UseShellExecute=false,CreateNoWindow=true})){
                    var expected=arg=="--signal"?Health.Ready:arg=="--fault-exit"?Health.Failed:Health.Uncertain;
                    Check(Observe(p,arg=="--fault-stall"?3:20)==expected&&p.WaitForExit(5000),arg);
                }
            }
            Console.WriteLine("Child exit, no startup response and healthy child passed");
            var original=File.ReadAllBytes(Previous);
            var bad=File.ReadAllBytes(Pointer);
            Action reset=()=>{
                Atomic(Pointer,bad);Atomic(Previous,original);Atomic(Trial,bad);
                File.Delete(Failed);File.Delete(Pending);
            };
            var marker=Path.Combine(Root,"user-state");
            File.WriteAllText(marker,"persist");
            int count=0;
            Check(Recover("",cmd=>++count==1?Health.Failed:Health.Ready,hot)&&count==2&&Installed(Pointer).Number.Build==2,"prefer hotfix");
            reset();count=0;
            Check(Recover("",cmd=>++count==3?Health.Ready:Health.Failed,hot)&&count==3&&Active()==old,"failed hotfix rollback");
            try{Stage(true,hot,log);throw new Exception("retry blocked version");}catch(InvalidDataException){}
            reset();count=0;
            Check(Recover("",cmd=>++count==1?Health.Failed:Health.Ready,offline)&&count==2&&Active()==old,"offline rollback");
            reset();
            Check(!Rollback(new Version("0.1.1")),"revoked build");
            File.Delete(Previous);count=0;
            Check(!Recover("",cmd=>{count++;return Health.Failed;},offline)&&count==1,"no fallback");
            Check(!Recover("",cmd=>{count++;return Health.Failed;},offline)&&count==1,"loop prevention");
            reset();
            Check(Recover("",cmd=>Health.Uncertain,offline)&&!File.Exists(Failed),"slow startup");
            File.Delete(Active());
            Stage(true,feed,log);Check(File.Exists(Active()),"repair missing binary");
            Stage(true,hot,log);
            var manager=Manager(Installed(Pending).Hash);
            File.WriteAllText(manager,"partial");
            Check(!ReadyOffline(),"manager damaged");
            try{ApplyPending();throw new Exception("manager accepted");}catch(InvalidDataException){}
            Check(Installed(Pointer).Number.Build==1,"previous manager retained");
            Stage(true,hot,log);
            ApplyPending();
            Check(Installed(Pointer).Number.Build==2&&File.ReadAllText(marker)=="persist","manager recovery and user state");
            TestResidentLink(false);
            File.Delete(marker);
            Console.WriteLine("Hotfix, rollback, blocked version, no loop, offline, missing app, manager interruption passed");
        }
        static int Test(){
            Check(Supported()&&RuntimePresent(),"Windows/WebView2");
            Check(!Directory.Exists(Root),"Test isolation");
            Check(Arguments(new[]{"--link",Scheme+"://notice/abcdefghijklmnop"})==Scheme+"://notice/abcdefghijklmnop","notice link");
            foreach(string bad in new[]{"--tray",Scheme+"://notice/abc",Scheme+"://pair/not-a-token",Scheme+"://notice/abcdefghijklmnop?x=1"}){
                try{Arguments(new[]{"--link",bad});throw new Exception("invalid link");}catch(ArgumentException){}
            }
            using(ui=new Window()){
                Configure();Check(!ui.DesktopLink,"shortcut default");Capture("start");Check(ui.DesktopChoiceVisible,"shortcut setup only");
                ui.ToggleDesktopLink();Check(ui.DesktopLink,"shortcut enabled");Capture("shortcut");
                ui.ToggleDesktopLink();ui.CaptureMenu(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"startup-menu.png"));
                ui.Progress("インストール中",1);
                ui.Sample(45,false);Capture("progress");ui.CheckSwitch();
                ui.Sample(65,true);Capture("gauge");
                ui.Close();Application.DoEvents();
                Check(ui.Visible,"manual close while applying");
                ui.Progress("更新が完了しました",100);
                // Close on the UI continuation just like RestartNow. A nested
                // system-menu loop can prevent DoEvents from returning.
                var limit=Stopwatch.StartNew();
                ui.BeginInvoke(new Action(async ()=>{
                    await ui.FinishMotion();
                    ui.CompleteUpdate();
                }));
                using(var timeout=new Timer {Interval=3000}){
                    timeout.Tick+=(s,e)=>ui.CompleteUpdate();
                    timeout.Start();
                    Application.Run(ui);
                }
                Check(limit.ElapsedMilliseconds<3000,"finish animation timeout");
                Check(!ui.Visible&&ui.IsDisposed,"update window must close");
                using(var motion=new MarkMotion())
                using(var bitmap=new Bitmap(520,432))
                using(var g=Graphics.FromImage(bitmap)){
                    var watch=Stopwatch.StartNew();
                    for(int i=0;i<300;i++)motion.Draw(g,i%101,true);
                    Console.WriteLine("300 animation frames in "+watch.ElapsedMilliseconds+" ms");
                }
            }
#if BETA && SETUP
            using(ui=new Window()){
                ui.Page("ブラウザーで本人確認","管理者限定のベータ版です。下のコードが一致したら、\nブラウザーで「インストールを許可」を押してください。",null,null);
                ui.ApprovalCode("1234ABCD");
                Capture("approval-code");
                var code=ui.Controls;
                bool centered=false;
                foreach(Control label in code){
                    if(label.Text=="1234   ABCD"&&label.Visible){
                        centered=Math.Abs(label.Left*2+label.Width-ui.ClientSize.Width)<=1;
                        Check(label.Top>ui.ClientSize.Height/2&&label.Bottom<ui.ClientSize.Height*0.81,"approval layout");
                    }
                }
                Check(centered,"approval code centered");
                ui.Page("本人確認ができました","Covo for Windows  ベータ版\n起動中の Covo は自動で終了します。","インストール",()=>{});
                Capture("approval-ready");
            }
#endif
            using(ui=new Window()){OfferExit(1);Capture("confirm-exit");}
            using(ui=new Window()){
                RemovePage();Check(!ui.Purge,"purge must be opt-in");Capture("uninstall");
                var box=(CheckBox)ui.Controls[0];
                Check(box.Visible&&box.Enabled&&box.Bounds.Bottom<ui.ClientSize.Height,"removal checkbox");
                box.Checked=true;Check(ui.Purge,"removal opt-in");
                ui.Progress("削除中",1);ui.Sample(70,false);Capture("disperse");ui.CheckSwitch();
                ui.Farewell=true;
                ui.Page("アンインストールしました","端末のログイン情報と暗号鍵は保持されています。","閉じる",()=>ui.Close(),-1,null);
                Capture("farewell");
            }
            Action<string,int> log=(s,p)=>Console.Write(p+" ");
            try{
                Environment.SetEnvironmentVariable("COVO_SETUP_INTERRUPT","1");
                try{Install(2,log);throw new Exception("expected interruption");}catch(OperationCanceledException){}
                Check(!File.Exists(Pointer)&&Read(Run,Name)==null,"incomplete installation activated");
                Environment.SetEnvironmentVariable("COVO_SETUP_INTERRUPT",null);
                Exclusive(()=>{
                    Exception caught=null;
                    var t=new System.Threading.Thread(()=>{try{Install(0,log);}catch(Exception e){caught=e;}});
                    t.Start();t.Join();
                    Check(caught!=null&&caught.Message=="busy","concurrent installer");
                });
                Install(0,log);
                Check(!File.Exists(DesktopFile),"desktop opt-in");
                File.Copy(Path.Combine(Menu,Shortcuts[1]+".lnk"),DesktopFile);
                Check(!DesktopShortcut(false)&&!DesktopShortcut(true)&&File.Exists(DesktopFile),"foreign shortcut protected");
                File.Delete(DesktopFile);
                Check(DesktopShortcut(false)&&DesktopShortcut(false)&&File.Exists(DesktopFile),"desktop shortcut");
                string active=Active();
                Check(Choice()==0&&File.Exists(active),"fresh install");
                Environment.SetEnvironmentVariable("COVO_SETUP_INTERRUPT","1");
                try{Install(1,log);throw new Exception("expected interruption");}catch(OperationCanceledException){}
                Check(Active()==active&&Choice()==0,"preserve prior version");
                Environment.SetEnvironmentVariable("COVO_SETUP_INTERRUPT",null);
                foreach(int mode in new[]{1,2,0}){
                    Install(mode,log);
                    Check(Choice()==mode&&Active()==active,"startup");
                    Check(Directory.GetFiles(Menu,"*.lnk").Length==3,"shortcut count");
                    Check(Read(Protocol+@"\shell\open\command","")==Quote(Launcher)+" --link \"%1\"","protocol");
                    Check(Read(AppId,"DisplayName")==Product&&Read(Remove,"DisplayName")==Product,"AUMID");
                    Check(File.Exists(Path.Combine(Menu,Product+".lnk")),"channel shortcut");
                    Check(Read(Protocol,"")=="URL:"+Product,"channel protocol");
                }
                var pins=Path.Combine(Root,"TestPins");
                Directory.CreateDirectory(pins);
                var pin=Path.Combine(pins,"Covo.lnk");
                dynamic shell=Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
                dynamic link=shell.CreateShortcut(pin);
                link.TargetPath=Payload(new string('a',64));link.Save();
                RepairPins();
                Check(shell.CreateShortcut(pin).TargetPath==Launcher,"repair old version pin");
                link.TargetPath=Payload(new string('b',64));link.Arguments="--custom";link.Save();
                RepairPins();
                Check(shell.CreateShortcut(pin).TargetPath==Payload(new string('b',64)),"preserve custom command");
                File.Delete(pin);Directory.Delete(pins);
                File.WriteAllText(active,"damaged");
                try{Active();throw new Exception("damage not detected");}catch(InvalidDataException){}
                Install(1,log);Check(Active()==active,"repair");
                RunInstalled("--installed-check");
                TestUpdate(log);
                var web=Path.Combine(ProfileHome,"EBWebView");
                var pendingRemoval=web+".covo-removing";
                Directory.CreateDirectory(Path.Combine(web,"Default"));
                File.WriteAllText(Path.Combine(web,"Default","cache"),"lab");
                File.WriteAllText(Path.Combine(ProfileHome,"other"),"keep");
                MoveProfile(web,pendingRemoval);
                RemoveProfile();
                Check(!Directory.Exists(pendingRemoval)&&File.ReadAllText(Path.Combine(ProfileHome,"other"))=="keep","isolated purge retry");
                File.Delete(Path.Combine(ProfileHome,"other"));Directory.Delete(ProfileHome);
                string expected=Digest(File.ReadAllBytes(Launcher));
                RunInstalled("--remove-check");
                Check(Digest(File.ReadAllBytes(RetiredPath()))==expected,"retired launcher");
                File.Delete(RetiredPath());
                Check(!Directory.Exists(Root)&&Read(Run,Name)==null&&Read(AppId,"DisplayName")==null,"removal");
                Directory.CreateDirectory(Root);
                var other=Path.Combine(Root,"unrelated.txt");
                File.WriteAllText(other,"keep");
                try{Install(0,log);throw new Exception("foreign folder");}
                catch(IOException e){Check(e.Message=="occupied"&&File.ReadAllText(other)=="keep","preserve foreign files");}
                File.Delete(other);
                Install(2,log);
                int last=0;
                Uninstall((caption,value)=>{Check(value>last&&value<=100,"removal progress");last=value;});
                Check(last==100,"removal completed");
                Check(!Directory.Exists(Root),"reinstall");
                Console.WriteLine("Install, interrupt, overwrite, repair, registrations, all startup modes, remove and reinstall passed");
            }finally{
                if(Scope==@"Software\CovoTest\"+Lab+@"\")Registry.CurrentUser.DeleteSubKeyTree(Scope.TrimEnd('\\'),false);
            }
            return 0;
        }
    }
}
#endif
