#if !LAB || !COEXISTENCE
#error This fixture is for the isolated coexistence lab only.
#endif
using System;
using System.IO;
using System.Runtime.InteropServices;

namespace Covo {
    static class Build { public const string Version="0.1.0"; }
    internal static partial class Program {
        static void AssertLab(bool ok,string label){
            if(!ok)throw new InvalidOperationException(Product+" / "+label);
        }
        static void CheckLink(string path,string args,string target=null){
            AssertLab(File.Exists(path),path);
            dynamic shell=Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
            dynamic link=shell.CreateShortcut(path);
            try{
                AssertLab((target??Launcher).Equals(link.TargetPath,StringComparison.OrdinalIgnoreCase)
                    &&link.Arguments==args,"shortcut "+args);
            }finally{Marshal.FinalReleaseComObject(link);Marshal.FinalReleaseComObject(shell);}
        }
        static int Test(){
            try{
                string step=Environment.GetCommandLineArgs()[2];
#if BETA
                const int startup=1;
#else
                const int startup=2;
#endif
                var pins=Path.Combine(LabHome,"TestPins");
                var pin=Path.Combine(pins,Product+".lnk");
                var oldTarget=Payload(new string('a',64));
                if(step=="pin"){
                    Directory.CreateDirectory(pins);
                    dynamic shell=Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
                    dynamic link=shell.CreateShortcut(pin);
                    try{link.TargetPath=oldTarget;link.Save();}
                    finally{Marshal.FinalReleaseComObject(link);Marshal.FinalReleaseComObject(shell);}
                    return 0;
                }
                if(step=="register"){
                    CheckOwnership();
                    Directory.CreateDirectory(Root);
                    File.WriteAllText(Path.Combine(Root,"install.id"),Identity);
                    File.WriteAllText(Launcher,Product); // inert target, never launched
                    Register(startup,Build.Version);
                    AssertLab(DesktopShortcut(false),"desktop");
                }else if(step=="remove"){
                    CheckLink(pin,"");
                    Uninstall();
                    File.Delete(pin);
                    AssertLab(!Directory.Exists(Root)&&!Directory.Exists(Menu)&&!File.Exists(DesktopFile),"files remain");
                    AssertLab(Read(Run,Name)==null,"startup remains");
                    foreach(var key in new[]{Protocol,AppId,Remove})
                        AssertLab(Read(key,"CovoOwner")==null,key);
                    return 0;
                }else if(step!="verify"&&step!="pending")return 2;
                if(step!="register"||File.Exists(pin))CheckLink(pin,"",step=="pending"?oldTarget:Launcher);
                CheckOwnership();
                AssertLab(File.ReadAllText(Launcher)==Product,"launcher");
                AssertLab(Read(Run,Name)==Quote(Launcher)+(startup==1?" --tray":""),"startup");
                AssertLab(Read(Protocol+@"\shell\open\command","")==Quote(Launcher)+" --link \"%1\"","protocol");
                AssertLab(Read(AppId,"DisplayName")==Product,"notification identity");
                AssertLab(Read(Remove,"InstallLocation")==Root,"uninstall");
                CheckLink(DesktopFile,"");
                for(int i=0;i<Shortcuts.Length;i++)CheckLink(Path.Combine(Menu,Shortcuts[i]+".lnk"),Options[i]);
                return 0;
            }catch(Exception e){Console.Error.WriteLine(e);return 1;}
        }
    }
}
