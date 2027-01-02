using System;
using System.IO;
using System.Diagnostics;
using System.Threading.Tasks;
using System.Windows.Forms;
using System.Text.RegularExpressions;

// csc.exe otherwise runs with legacy TLS compatibility switches even on .NET 4.8.
[assembly: System.Runtime.Versioning.TargetFramework(".NETFramework,Version=v4.8")]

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
              @"\A"+Scheme+@"://(pair/[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}|notice/[a-zA-Z0-9_-]{16})\z"))return args[1];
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
                    #if BETA && SETUP
                    "本人確認に進む",InstallClicked,Choice());
#else
                    "インストール",InstallClicked,Choice());
#endif
            }
        }
        static string Reason(Exception e){
            if(e.Message=="registration")return "端末の解除を確認できませんでした。アプリと保存データは残しています。ログインと通信を確認してください。";
            if(e.Message=="profile")return "端末登録は解除済みです。Covo を起動せずに、もう一度ローカルデータの削除を試してください。";
            if(e.Message=="running")return "トレイから Covo を終了してください。応答しない場合は未保存の入力に注意し、タスク マネージャーで終了して再試行してください。";
            if(e.Message=="busy")return "別のインストールまたは更新が完了してからお試しください。";
            if(e.Message=="space")return "ドライブの空き容量を確認してください。";
            if(e.Message=="occupied")return "他のアプリが同じ登録先を使用しています。設定は変更していません。";
            return "ファイルの使用状況と保存先のアクセス権を確認してください。";
        }
        static void OfferExit(int mode){
            ui.Page("Covo が起動しています","送信中の操作や未保存の添付ファイルを確認してください。\nトレイの Covo も終了して、インストールを続けますか？","閉じて続行",()=>InstallMode(mode,true));
        }
        static void InstallClicked(){
#if BETA && SETUP
            BeginApproval(ui.Startup);
#else
            InstallMode(ui.Startup,false);
#endif
        }
#if BETA && SETUP
        static void BeginApproval(int mode){
            var nonce=new byte[32];
            using(var random=System.Security.Cryptography.RandomNumberGenerator.Create())random.GetBytes(nonce);
            string challenge=Digest(nonce).ToLowerInvariant();
            try{
                Process.Start(new ProcessStartInfo("https://covo-talk.web.app/?setupBeta="+Build.Version+"&approveBeta="+challenge+"#talk"){UseShellExecute=true});
                WaitForApproval(mode,nonce,challenge);
            }catch{ui.Page("ブラウザーを開けませんでした","既定のブラウザーを確認してください。","戻る",Configure);}
        }
        static byte[] proof;
        static int ApprovalStatus(byte[] data,bool consume){
            var req=(System.Net.HttpWebRequest)System.Net.WebRequest.Create("https://covo-next-chat.astro-fray-server.workers.dev/windows/beta/"+(consume?"confirm":"status"));
            req.Method="POST";req.Timeout=8000;req.ReadWriteTimeout=8000;
            req.UserAgent="CovoBetaSetup/"+Build.Version;
            req.AllowAutoRedirect=false;req.ContentType="application/octet-stream";
            req.ContentLength=data.Length;
            try{
                using(var output=req.GetRequestStream())output.Write(data,0,data.Length);
                using(var response=(System.Net.HttpWebResponse)req.GetResponse())return (int)response.StatusCode;
            }catch(System.Net.WebException error){
                using(var response=error.Response as System.Net.HttpWebResponse){
                    if(response==null)throw;
                    return (int)response.StatusCode;
                }
            }
        }
        static byte[] InstallerProof(byte[] nonce){
            var data=new byte[64];
            Buffer.BlockCopy(nonce,0,data,0,32);
            using(var file=File.OpenRead(Application.ExecutablePath))
            using(var sha=System.Security.Cryptography.SHA256.Create())
                Buffer.BlockCopy(sha.ComputeHash(file),0,data,32,32);
            return data;
        }
        static void RetryApproval(int mode,int status){
            proof=null;
            if(status==409){
                ui.Page("ファイルを確認できません","配布中のファイルと一致しません。Web 版の青い矢印から最新版を入手してください。","閉じる",()=>ui.Close(),-1,null);
                return;
            }
            ui.Page(status==0?"通信できませんでした":"もう一度確認してください",
                status==0?"接続を確認してから、本人確認をやり直してください。":"許可の期限が切れたか、別の申請に切り替わりました。新しいコードで確認してください。",
                "やり直す",()=>BeginApproval(mode));
        }
        static async void WaitForApproval(int mode,byte[] nonce,string challenge){
            ui.Page("ブラウザーで本人確認","コードが一致したら、ブラウザーで「インストールを許可」を押してください。",null,null);
            ui.ApprovalCode(challenge.ToUpperInvariant());
            byte[] data;
            try{data=await Task.Run(()=>InstallerProof(nonce));}
            catch{RetryApproval(mode,409);return;}
            var timer=Stopwatch.StartNew();
            int status=0,errors=0;
            while(timer.Elapsed.TotalMinutes<3){
                await Task.Delay(timer.Elapsed.TotalSeconds<20?1500:4000);
                if(ui.IsDisposed||!ui.Visible)return;
                try{status=await Task.Run(()=>ApprovalStatus(data,false));}
                catch{status=0;}
                if(ui.IsDisposed||!ui.Visible)return;
                if(status==409||status==410){RetryApproval(mode,status);return;}
                if(status!=204){
                    errors=status==202?0:errors+1;
                    if(errors>=4){
                        string detail=status==0?"通信を開始できません。ネットワーク接続を確認してください。":
                            "確認サービスから応答がありました（HTTP "+status+"）。";
                        ui.Page("許可を取得できません",detail+"\n許可済みなら、同じコードで再試行できます。",
                            "同じコードで再試行",()=>WaitForApproval(mode,nonce,challenge),-1,"閉じる");
                        ui.ApprovalCode(challenge.ToUpperInvariant());
                        return;
                    }
                    ui.ApprovalHint(errors>0?"通信を再試行中です。許可済みの場合はそのままお待ちください。":"コードが一致したら、ブラウザーで「インストールを許可」を押してください。");
                    continue;
                }
                proof=data;
                ui.Page("本人確認ができました","Covo Beta  "+Build.Version+"\n許可から2分以内に続行してください。起動中のベータ版を終了します。","インストール",()=>InstallMode(mode,Running()));
                ui.WindowState=FormWindowState.Normal;
                ui.TopMost=true;ui.Activate();ui.BringToFront();ui.TopMost=false;
                return;
            }
            if(!ui.IsDisposed)RetryApproval(mode,errors>0?0:410);
        }
#endif
        static async void InstallMode(int mode,bool approved){
            try{
                if(Running()){
                    if(!approved){OfferExit(mode);return;}
                    ui.Progress("Covo の終了を待っています",0);
                    await Task.Run(()=>{
                        CheckOwnership();
                        var installed=Active();
                        if(Running())Start(installed,"--quit-for-setup");
                        for(int i=0;i<100&&Running();i++)System.Threading.Thread.Sleep(100);
                    });
                    if(Running()){
                        ui.Page("終了を確認できませんでした","ログインや端末の解除が完了してから、もう一度お試しください。","終了を再試行",()=>InstallMode(mode,true));
                        return;
                    }
                }
#if BETA && SETUP
                var data=proof;
                proof=null;
                if(data==null){RetryApproval(mode,410);return;}
                ui.Progress("インストールの許可を確認中",1);
                int status;
                try{status=await Task.Run(()=>ApprovalStatus(InstallerProof(data),true));}
                catch{status=0;}
                if(status!=204){RetryApproval(mode,status);return;}
#endif
                ui.Progress("準備中",2);
                bool shortcut=ui.DesktopLink;
                bool linked=await Task.Run(()=>{
                    Install(mode,ui.Progress);
                    return !shortcut||DesktopShortcut(false);
                });
                await ui.FinishMotion();
                ui.Page("インストールが完了しました",linked?"Covo で会話を始めましょう。":"ショートカットを作成できませんでした。\nアプリ情報から再試行できます。","Covo を開く",()=>{
                    try{Start(Launcher,"");ui.Close();}
                    catch(Exception e){ui.Page("起動できませんでした",Reason(e),"閉じる",()=>ui.Close(),-1,null);}
                },-1,"閉じる");
            }catch(Exception e){if(e.Message=="running"){OfferExit(mode);return;}ui.Page("インストールを完了できません",Reason(e),"もう一度試す",Configure);}
        }
        static async void RemoveClicked(){
            try{
                bool purge=ui.Purge;
                ui.Removing=true;
                ui.Progress(purge?"Covo で端末解除を確認中":"アンインストール中",0);
                await System.Threading.Tasks.Task.Run(()=>{
                    if(purge)RemoveProfile(ui.Progress);
                    Uninstall(ui.Progress);
                });
                await ui.FinishMotion();
                ui.Farewell=true;
                ui.Page("アンインストールしました",purge?"Windows 版の端末登録と保存データを削除しました。":"端末のログイン情報と暗号鍵は保持されています。","閉じる",()=>ui.Close(),-1,null);
            }catch(Exception e){ui.Page("削除を完了できません",Reason(e),"もう一度試す",RemoveClicked);}
        }
        static void RemovePage(){
            ui.Page("Covo をアンインストール","通常はログイン情報と暗号鍵を残します。\n下の項目を選ぶと、端末の解除後に復元できないデータも消えます。","アンインストール",RemoveClicked);
            ui.OfferPurge();
        }
        [STAThread]
        static int Main(string[] args){
            // Framework csc targets legacy protocol defaults. Use the OS TLS policy.
            System.Net.ServicePointManager.SecurityProtocol=(System.Net.SecurityProtocolType)0;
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
                    ui=new Window();
                    if(Environment.GetEnvironmentVariable("COVO_CHECK_NOW")=="1"){
                        ui.Text=Product+" の更新";
                        ui.Progress("更新を確認中",1);
                        ui.Shown+=(s,e)=>CheckNow(true);
                    }else UpdatePage();
                }else if(args.Length==1&&args[0]=="--check"){
                    try{Stage(false,Download,(s,p)=>{});return 0;}catch{return 2;}
                }else if(args.Length==1&&(args[0]=="--finish"||args[0]=="--idle")){
                    try{
                        for(int i=0;i<100&&Running();i++)System.Threading.Thread.Sleep(100);
                        Exclusive(ApplyPending);
                        return 0;
                    }catch{return 2;}
                    finally{
                        if(args[0]=="--idle"){
                            bool show=Environment.GetEnvironmentVariable("COVO_RESTORE_VIEW")=="1";
                            Environment.SetEnvironmentVariable("COVO_RESTORE_VIEW",null);
                            Start(Launcher,show?"":"--tray");
                        }
                    }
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
                if(!(e is ArgumentException))MessageBox.Show(Reason(e),Product,MessageBoxButtons.OK,MessageBoxIcon.Warning);
                return 1;
#endif
            }
        }
    }
}
