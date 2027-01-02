using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Windows.Forms;

namespace Covo {
    internal static partial class Program {
        static string Previous {get{return Path.Combine(Root,"previous");}}
        static string Failed {get{return Path.Combine(Root,"failed");}}
        static string Trial {get{return Path.Combine(Root,"trial");}}
        static string Manager(string hash){return Path.Combine(Path.GetDirectoryName(Payload(hash)),"Manager.exe");}
        // The original signed-package verifier remains available if a manager update is interrupted.
        static bool DelegateManager(string[] args){
            if(Application.ExecutablePath!=Launcher||args.Length==1&&args[0]=="--uninstall")return false;
            string command;
            if(args.Length==1&&Array.IndexOf(new[]{"--check","--finish","--idle","--repair","--tray"},args[0])>=0)command=args[0];
            else command=(args.Length==2?"--link ":"")+Arguments(args);
            try{
                var active=Installed(Pointer);
                if(active.Shell==Digest(File.ReadAllBytes(Launcher)))return false;
                string manager=Manager(active.Hash);
                if(!File.Exists(manager)||Digest(File.ReadAllBytes(manager))!=active.Shell)return false;
                using(var p=Process.Start(new ProcessStartInfo(manager,command){UseShellExecute=false,WorkingDirectory=Root})){
                    return !p.WaitForExit(2000)||p.ExitCode==0||p.ExitCode==2;
                }
            }catch{return false;}
        }
        static bool Rejected(Package item){
            if(!File.Exists(Failed))return false;
            return Array.IndexOf(File.ReadAllLines(Failed),item.Hash)>=0;
        }
        static void Reject(Package item){
            if(!Rejected(item))File.AppendAllText(Failed,item.Hash+"\n",Encoding.ASCII);
        }
        static bool Rollback(Version floor){
            if(!File.Exists(Previous))return false;
            var old=Installed(Previous);
            if(old.Number<floor||Rejected(old)||Digest(File.ReadAllBytes(Payload(old.Hash)))!=old.Hash)return false;
            Atomic(Pointer,Encoding.ASCII.GetBytes(old.Hash));
            Write(Remove,"DisplayVersion",old.Number.ToString());
            File.Delete(Pending);
            File.Delete(Trial);
            return true;
        }
        enum Health { Ready, Failed, Uncertain }
        static Health Monitor(string command){
            Process child=null;
            try{
                Exclusive(()=>{
                    var path=Active();
                    if(Running()){Start(path,command);return;}
                    child=Process.Start(new ProcessStartInfo(path,command){UseShellExecute=false,WorkingDirectory=Path.GetDirectoryName(path)});
                });
                if(child==null)return Health.Uncertain;
                using(child)return Observe(child,120);
            }catch(IOException e){if(e.Message=="busy")throw;return Health.Failed;}
            catch(InvalidDataException){return Health.Failed;}
            catch(System.ComponentModel.Win32Exception){return Health.Failed;}
        }
        static Health Observe(Process child,int ticks){
            var signal=Path.Combine(Root,"ready-"+child.Id);
            try{
                for(int i=0;i<ticks;i++){
                    if(child.WaitForExit(250))return child.ExitCode==0?Health.Uncertain:Health.Failed;
                    if(File.Exists(signal)){
                        if(child.WaitForExit(2000))return child.ExitCode==0?Health.Uncertain:Health.Failed;
                        return Health.Ready;
                    }
                }
                // A slow start or an offline page alone does not justify stopping a process.
                child.Refresh();
                if(!child.Responding&&child.MainWindowHandle!=IntPtr.Zero){
                    if(child.CloseMainWindow()&&child.WaitForExit(5000))return Health.Failed;
                }
                return Health.Uncertain;
            }finally{File.Delete(signal);}
        }
        static bool Recover(string command,Func<string,Health> run,Func<string,int,byte[]> fetch){
            var initial=Installed(Pointer);
            if(!Rejected(initial)){
                if(!File.Exists(Payload(initial.Hash))||Digest(File.ReadAllBytes(Payload(initial.Hash)))!=initial.Hash){
                    try{Stage(true,fetch,(s,p)=>{});Exclusive(ApplyPending);}catch{}
                    initial=Installed(Pointer);
                }
                Health result=run(command);
                if(result==Health.Ready){File.Delete(Trial);return true;}
                if(result==Health.Uncertain)return true;
                Reject(initial);
            }
            if(Running())return false;
            try{
                Stage(true,fetch,(s,p)=>{});
                Exclusive(ApplyPending);
            }catch{/* A missing or invalid hotfix must not prevent offline rollback. */}
            var current=Installed(Pointer);
            if(current.Hash!=initial.Hash&&!Rejected(current)){
                var result=run(command);
                if(result==Health.Ready){File.Delete(Trial);return true;}
                if(result==Health.Uncertain)return true;
                Reject(current);
            }
            bool restored=false;
            Exclusive(()=>{if(!Running())restored=Rollback(current.Floor>initial.Floor?current.Floor:initial.Floor);});
            if(!restored)return false;
            var outcome=run(command);
            if(outcome==Health.Failed){Reject(Installed(Pointer));return false;}
            return true;
        }
        static void Launch(string command){
            try{
                Exclusive(()=>{try{ApplyPending();}catch{ /* use last intact release */ }});
                var before=Installed(Pointer);
                if(command==""||File.Exists(Trial))RepairPins();
                if(Recover(command,Monitor,Download)){
                    var after=Installed(Pointer);
                    if(after.Hash!=before.Hash&&!File.Exists(Trial)){
                        ui=new Window();
                        ui.Page("Covo を復旧しました","Windows 版 "+after.Number+" で起動しました。","閉じる",()=>ui.Close(),-1,null);
                        Application.Run(ui);
                    }
                    return;
                }
            }catch(IOException e){if(e.Message=="busy")throw;}
            catch(InvalidDataException){}
            catch(FormatException){}
            catch(System.Security.Cryptography.CryptographicException){}
            ui=new Window();
            ui.Page("Covo を起動できませんでした","データを保持して自動復旧を停止しました。\n修正版を確認してください。","更新と修復",UpdatePage);
            Application.Run(ui);
        }
    }
}
