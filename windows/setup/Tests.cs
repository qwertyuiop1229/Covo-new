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
            ui.Show();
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
        static int Test(){
            Check(Supported()&&RuntimePresent(),"Windows/WebView2");
            Check(!Directory.Exists(Root),"Test isolation");
            Check(Arguments(new[]{"--link","covo://notice/abcdefghijklmnop"})=="covo://notice/abcdefghijklmnop","notice link");
            foreach(string bad in new[]{"--tray","covo://notice/abc","covo://pair/not-a-token","covo://notice/abcdefghijklmnop?x=1"}){
                try{Arguments(new[]{"--link",bad});throw new Exception("invalid link");}catch(ArgumentException){}
            }
            using(ui=new Window()){
                Configure();Capture("start");
                ui.Progress("インストール中",65);Capture("progress");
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
                    Check(Read(AppId,"DisplayName")=="Covo","AUMID");
                }
                File.WriteAllText(active,"damaged");
                try{Active();throw new Exception("damage not detected");}catch(InvalidDataException){}
                Install(1,log);Check(Active()==active,"repair");
                RunInstalled("--installed-check");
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
                Install(2,log);Uninstall();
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
