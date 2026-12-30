using System;
using System.IO;
using System.Diagnostics;
using System.Threading.Tasks;
using System.Windows.Forms;
using System.Text.RegularExpressions;

namespace Covo {
    internal static partial class Program {
        static Window ui;
        static void Start(string path,string args){
            using(var p=Process.Start(new ProcessStartInfo(path,args){UseShellExecute=false,WorkingDirectory=Path.GetDirectoryName(path)})){}
        }
        static string Arguments(string[] args){
            if(args.Length==0)return "";
            if(args.Length==1&&args[0]=="--tray")return "--tray";
            if(args.Length==2&&args[0]=="--link"&&Regex.IsMatch(args[1],
              @"\Acovo://(pair/[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}|notice/[a-zA-Z0-9_-]{16})\z"))return args[1];
            throw new ArgumentException();
        }
        static void Configure(){
            if(!Supported()){
                ui.Page("Windows のバージョンを確認してください","Windows 10 22H2 または Windows 11 の 64 ビット版が必要です。","閉じる",()=>ui.Close(),-1,null);
            }else if(!RuntimePresent()){
                ui.Page("WebView2 が必要です","Microsoft の公式サイトから Evergreen ランタイムを導入して再度お試しください。","公式サイトを開く",()=>Process.Start("https://developer.microsoft.com/microsoft-edge/webview2/"));
            }else{
                ui.Page(File.Exists(Pointer)?"Covo を再インストール":"Covo をインストール",
                    "Windows へのサインイン時に、Covo をどう起動しますか？\nあとからトレイのメニューで変更できます。",
                    "インストール",InstallClicked,Choice());
            }
        }
        static string Reason(Exception e){
            if(e.Message=="running")return "トレイから Covo を終了してください。応答しない場合は未保存の入力に注意し、タスク マネージャーで終了して再試行してください。";
            if(e.Message=="busy")return "別のインストールまたは更新が完了してからお試しください。";
            if(e.Message=="space")return "ドライブの空き容量を確認してください。";
            if(e.Message=="occupied")return "他のアプリが同じ登録先を使用しています。設定は変更していません。";
            return "ファイルの使用状況と保存先のアクセス権を確認してください。";
        }
        static async void InstallClicked(){
            var mode=ui.Startup;
            try{
                ui.Progress("準備中",2);
                await Task.Run(()=>Install(mode,ui.Progress));
                ui.Page("インストールが完了しました","Covo で会話を始めましょう。","Covo を開く",()=>{
                    try{Start(Launcher,"");ui.Close();}
                    catch(Exception e){ui.Page("起動できませんでした",Reason(e),"閉じる",()=>ui.Close(),-1,null);}
                },-1,"閉じる");
            }catch(Exception e){ui.Page("インストールを完了できません",Reason(e),"もう一度試す",Configure);}
        }
        static void RemoveClicked(){
            try{
                Uninstall();
                ui.Page("アンインストールしました","端末のログイン情報と暗号鍵は保持されています。","閉じる",()=>ui.Close(),-1,null);
            }catch(Exception e){ui.Page("削除を完了できません",Reason(e),"もう一度試す",RemoveClicked);}
        }
        static void RemovePage(){
            ui.Page("Covo をアンインストール","この PC からアプリを削除します。\nログイン情報や暗号鍵は削除しません。","アンインストール",RemoveClicked);
        }
        [STAThread]
        static int Main(string[] args){
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            try{
#if LAB
                if(!Regex.IsMatch(Lab??"",@"\A[a-f0-9]{32}\z"))return 9;
                if(args.Length==1&&args[0]=="--fault-exit")return 27;
                if(args.Length==1&&(args[0]=="--fault-stall"||args[0]=="--signal")){
                    if(args[0]=="--signal")File.WriteAllText(Path.Combine(Root,"ready-"+Process.GetCurrentProcess().Id),"1");
                    System.Threading.Thread.Sleep(3000);return 0;
                }
                if(args.Length>0&&args[0]=="--test")return Test();
                if(args.Length==1&&args[0]=="--installed-check"){
                    using(var child=Process.Start(new ProcessStartInfo(Active(),"--verify-login-screen"){UseShellExecute=false,CreateNoWindow=true}))
                        return child.WaitForExit(45000)?child.ExitCode:5;
                }
                if(args.Length==1&&args[0]=="--remove-check"&&Application.ExecutablePath==Launcher){
                    Uninstall();
                    return 0;
                }
#endif
#if SETUP
                ui=new Window();
                Configure();
#else
                if(DelegateManager(args))return 0;
                if(args.Length==1&&args[0]=="--uninstall"){
                    ui=new Window();RemovePage();
                }else if(args.Length==1&&args[0]=="--repair"){
                    ui=new Window();UpdatePage();
                }else if(args.Length==1&&args[0]=="--check"){
                    try{Stage(false,Download,(s,p)=>{});return 0;}catch{return 2;}
                }else if(args.Length==1&&(args[0]=="--finish"||args[0]=="--idle")){
                    try{
                        for(int i=0;i<100&&Running();i++)System.Threading.Thread.Sleep(100);
                        Exclusive(ApplyPending);
                        return 0;
                    }catch{return 2;}
                    finally{if(args[0]=="--idle")Start(Launcher,"--tray");}
                }else{
                    var command=Arguments(args);
                    Launch(command);
                    return 0;
                }
#endif
                Application.Run(ui);
                return 0;
            }catch(Exception e){
#if LAB
                Console.Error.WriteLine(e);return 1;
#else
                if(!(e is ArgumentException))MessageBox.Show(Reason(e),"Covo",MessageBoxButtons.OK,MessageBoxIcon.Warning);
                return 1;
#endif
            }
        }
    }
}
