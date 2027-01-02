using System;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Text;
using System.Threading.Tasks;
using System.Security.Cryptography;
using System.Text.RegularExpressions;

namespace Covo {
    internal static partial class Program {
        const string Releases="https://github.com/qwertyuiop1229/Covo-new/releases/";
        static string Pending {get{return Path.Combine(Root,"pending");}}
        static string Stamp {get{return Path.Combine(Root,"checked");}}
        static string Mode {get{return Path.Combine(Root,"mode");}}
        static string Record(string hash){return Path.Combine(Path.GetDirectoryName(Payload(hash)),"release");}
        static int Policy(){
            string value=File.Exists(Mode)?File.ReadAllText(Mode):"0";
            return value=="0"?0:value=="1"?1:2;
        }
        sealed class Package {
            public readonly string Hash,Packed,Shell;
            public readonly Version Number,Floor;
            public readonly int Size;
            public readonly byte[] Data;
            public Package(byte[] raw){
                if(raw.Length>4096)throw new InvalidDataException();
                string[] parts=Encoding.ASCII.GetString(raw).Split('\n');
                if(parts.Length!=9||parts[7]!="1")throw new InvalidDataException();
                var data=Encoding.ASCII.GetBytes(String.Join("\n",parts,1,8));
                bool valid=false;
                foreach(var anchor in Encoding.ASCII.GetString(Resource("trust")).Trim().Split('\n')){
                    using(var key=CngKey.Import(Convert.FromBase64String(anchor),CngKeyBlobFormat.GenericPublicBlob))
                    using(var rsa=new RSACng(key)){
                        if(rsa.VerifyData(data,Convert.FromBase64String(parts[0]),HashAlgorithmName.SHA256,RSASignaturePadding.Pss)){valid=true;break;}
                    }
                }
                if(!valid)throw new InvalidDataException();
                Number=new Version(parts[2]);Floor=new Version(parts[3]);Size=int.Parse(parts[4]);
#if BETA
                if(parts[1]!="covo.windows.x64.beta.v1"&&!(parts[1]=="covo.windows.x64.v1"&&Number<=new Version("0.1.10")))throw new InvalidDataException();
#else
                if(parts[1]!="covo.windows.x64.stable.v1")throw new InvalidDataException();
#endif
                Packed=parts[5];Hash=parts[6];Shell=parts[8];Data=raw;
                if(Number<Floor||Size<1||Size>64000000)throw new InvalidDataException();
                Payload(Hash);
            }
            public byte[] Expand(byte[] bytes){
                if(bytes.Length!=Size||Digest(bytes)!=Packed)throw new InvalidDataException();
                using(var zip=new GZipStream(new MemoryStream(bytes),CompressionMode.Decompress)){
                    var app=Limited(zip,128000000);
                    if(Digest(app)!=Hash)throw new InvalidDataException();
                    return app;
                }
            }
        }
        static byte[] Limited(Stream input,int limit){
            using(var output=new MemoryStream()){
                var buf=new byte[65536];int count;
                while((count=input.Read(buf,0,buf.Length))>0){
                    if(output.Length+count>limit)throw new InvalidDataException();
                    output.Write(buf,0,count);
                }
                return output.ToArray();
            }
        }
        static Package Installed(string pointer){
            var hash=File.ReadAllText(pointer);
            var pkg=new Package(File.ReadAllBytes(Record(hash)));
            if(pkg.Hash!=hash)throw new InvalidDataException();
            return pkg;
        }
        static byte[] Download(string name,int limit){
#if BETA
            string target=Environment.GetEnvironmentVariable("COVO_BETA_TARGET")??"";
            if(!Regex.IsMatch(target,@"\A\d{1,5}\.\d{1,5}\.\d{1,5}\z"))throw new InvalidDataException();
            string path=Releases+"download/windows-beta-v"+target+"/";
            if(name=="latest/download/windows.release")return ReadRemote(path+"windows.release",4096);
            if(name=="download/windows-v"+target+"/Covo.exe")return ReadRemote(path+"Covo.exe",limit);
            if(name!="download/windows-v"+target+"/app.gz")throw new InvalidDataException();
            var encrypted=ReadRemote(path+"app.gz.enc",limit+32);
            using(var cipher=Aes.Create()){
                cipher.Key=Convert.FromBase64String(Environment.GetEnvironmentVariable("COVO_BETA_KEY"));
                var iv=new byte[16];Buffer.BlockCopy(encrypted,0,iv,0,16);cipher.IV=iv;
                // Package.Expand checks the signed size and SHA-256 before decompression.
                using(var unwrap=cipher.CreateDecryptor())return unwrap.TransformFinalBlock(encrypted,16,encrypted.Length-16);
            }
#else
            // The asset endpoint can close without a status when there is no stable release.
            // Check the stable release index first. A missing asset on an existing release is an error.
            if(name=="latest/download/windows.release"){
                const string api="https://api.github.com/repos/qwertyuiop1229/Covo-new/releases";
                try{ReadRemote(api+"/latest",65536);}
                catch(WebException missing){
                    using(var error=missing.Response as HttpWebResponse){
                        if(error==null||error.StatusCode!=HttpStatusCode.NotFound)throw;
                    }
                    var list=Encoding.UTF8.GetString(ReadRemote(api+"?per_page=1",65536)).Trim();
                    if(!list.StartsWith("[")||!list.EndsWith("]"))throw new InvalidDataException();
                    return null;
                }
            }
            return ReadRemote(Releases+name,limit);
#endif
        }
        static byte[] ReadRemote(string url,int limit){
            var request=(HttpWebRequest)WebRequest.Create(url);
            request.Timeout=20000;request.ReadWriteTimeout=20000;
            request.UserAgent="Covo-Windows/"+Build.Version;
            request.MaximumAutomaticRedirections=5;
            using(var response=(HttpWebResponse)request.GetResponse()){
                if(response.StatusCode!=HttpStatusCode.OK||response.ResponseUri.Scheme!="https"||response.ContentLength>limit)
                    throw new InvalidDataException();
                using(var input=response.GetResponseStream())return Limited(input,limit);
            }
        }
        static long Space(){
#if LAB
            if(Environment.GetEnvironmentVariable("COVO_NO_SPACE")=="1")return 0;
#endif
            return new DriveInfo(Path.GetPathRoot(Root)).AvailableFreeSpace;
        }
        static void Checkpoint(string step){
#if LAB
            if(Environment.GetEnvironmentVariable("COVO_INTERRUPT_AT")==step)Environment.Exit(73);
#endif
        }
        static bool Stage(bool manual,Func<string,int,byte[]> fetch,Action<string,int> progress){
            if(!Supported())throw new InvalidOperationException();
            if(!manual&&(Policy()==2||File.Exists(Stamp)&&DateTime.UtcNow-File.GetLastWriteTimeUtc(Stamp)<TimeSpan.FromHours(12)))return false;
            bool ready=false;
            using(var guard=new System.Threading.Mutex(false,@"Local\CovoUpdate-"+Digest(Encoding.UTF8.GetBytes(Root)))){
                try{if(!guard.WaitOne(0))throw new IOException("busy");}catch(System.Threading.AbandonedMutexException){}
                try{
                    var current=Installed(Pointer);
                    progress("更新を確認中",10);
                    var metadata=fetch("latest/download/windows.release",4096);
                    if(metadata==null){
                        Exclusive(()=>{if(File.Exists(Pointer))Atomic(Stamp,new byte[0]);});
                        return false;
                    }
                    var next=new Package(metadata);
                    if(Rejected(next))throw new InvalidDataException();
                    if(next.Number<current.Number){
                        Exclusive(()=>{if(File.Exists(Pointer))Atomic(Stamp,new byte[0]);});
                        return false;
                    }
                    if(next.Number==current.Number&&next.Hash!=current.Hash)throw new InvalidDataException();
                    if(next.Number==current.Number&&manual&&!Running()&&(!File.Exists(Payload(current.Hash))||Digest(File.ReadAllBytes(Payload(current.Hash)))!=current.Hash)){
                        var repair=next.Expand(fetch("download/windows-v"+next.Number+"/app.gz",next.Size));
                        Exclusive(()=>{if(!Running()&&Installed(Pointer).Hash==next.Hash)Atomic(Payload(next.Hash),repair);});
                    }
                    if(next.Number>current.Number){
                        if(next.Hash==current.Hash)throw new InvalidDataException();
                        if(Space()<next.Size*4L+8388608L)throw new IOException("space");
                        var target=Payload(next.Hash);
                        var prefix="download/windows-v"+next.Number+"/";
                        progress("ダウンロード中",30);
                        byte[] bytes=File.Exists(target)&&Digest(File.ReadAllBytes(target))==next.Hash?null:next.Expand(fetch(prefix+"app.gz",next.Size));
                        var shell=Digest(File.ReadAllBytes(Launcher))==next.Shell||File.Exists(Manager(next.Hash))&&Digest(File.ReadAllBytes(Manager(next.Hash)))==next.Shell?null:fetch(prefix+"Covo.exe",4000000);
                        if(shell!=null&&Digest(shell)!=next.Shell)throw new InvalidDataException();
                        progress("署名とファイルを確認中",75);
                        Exclusive(()=>{
                            if(Installed(Pointer).Number>=next.Number)return;
                            if(File.Exists(Pending)){
                                Package prior=null;
                                try{prior=Installed(Pending);}catch(InvalidDataException){}catch(FileNotFoundException){}
                                if(prior!=null&&prior.Number>next.Number)throw new InvalidDataException();
                            }
                            EnsureFolder(Path.GetDirectoryName(target));
                            if(bytes!=null)Atomic(target,bytes);
                            if(shell!=null)Atomic(Manager(next.Hash),shell);
                            Atomic(Record(next.Hash),next.Data);
                            Atomic(Pending,Encoding.ASCII.GetBytes(next.Hash));
                            ready=true;
                        });
                    }
                    Exclusive(()=>{if(File.Exists(Pointer))Atomic(Stamp,new byte[0]);});
                    return ready;
                }finally{guard.ReleaseMutex();}
            }
        }
        // Caller holds the same short-lived lock used to launch the desktop process.
        static void ApplyPending(){
            if(!File.Exists(Pending)||Running())return;
            var next=Installed(Pending);
            var current=Installed(Pointer);
            if(next.Hash==current.Hash){Write(Remove,"DisplayVersion",current.Number.ToString());File.Delete(Pending);return;}
            if(Rejected(next)||next.Number<=current.Number||Digest(File.ReadAllBytes(Payload(next.Hash)))!=next.Hash)throw new InvalidDataException();
            if(Digest(File.ReadAllBytes(Launcher))!=next.Shell){
                var bytes=File.ReadAllBytes(Manager(next.Hash));
                if(Digest(bytes)!=next.Shell)throw new InvalidDataException();
                // The stable launcher selects this verified manager through the same atomic pointer.
            }
            if(!Rejected(current)&&(!File.Exists(Trial)||File.ReadAllText(Trial)!=current.Hash))Atomic(Previous,Encoding.ASCII.GetBytes(current.Hash));
            Checkpoint("previous");
            Atomic(Trial,Encoding.ASCII.GetBytes(next.Hash));
            Checkpoint("trial");
            Atomic(Pointer,Encoding.ASCII.GetBytes(next.Hash));
            Checkpoint("active");
            File.Delete(Pending);
            Write(Remove,"DisplayVersion",next.Number.ToString());
        }
        static async void RestartNow(){
            try{
                ui.Progress("更新ファイルを確認中",10);
                await Task.Run(()=>{
                    if(File.Exists(Pending)&&!ReadyOffline())throw new InvalidDataException();
                    if(Running()){
                        ui.Progress("Covo の終了を待っています",30);
                        Start(Active(),"--restart-update");
                    }
                    for(int i=0;i<100&&Running();i++)System.Threading.Thread.Sleep(100);
                    if(Running())throw new IOException("running");
                    ui.Progress("更新を適用中",60);
                    for(int i=0;;i++){
                        try{Exclusive(ApplyPending);break;}
                        catch(IOException ex){if(ex.Message!="busy"||i>=30)throw;System.Threading.Thread.Sleep(100);}
                    }
                    if(File.Exists(Pending))throw new IOException("running");
                    ui.Progress("起動ファイルを確認中",82);
                    Active();
                    ui.Progress("Covo を起動中",94);
                    Start(Launcher,"");
                });
                ui.Progress("更新が完了しました",100);
                await ui.FinishMotion();
                ui.CompleteUpdate();
            }catch(Exception e){
                ui.Page("更新を完了できませんでした",Reason(e),"再試行",RestartNow);
            }
        }
        static bool ReadyOffline(){
            if(!File.Exists(Pending))return false;
            try{
                var staged=Installed(Pending);
                return !Rejected(staged)&&staged.Number>Installed(Pointer).Number&&
                    Digest(File.ReadAllBytes(Payload(staged.Hash)))==staged.Hash&&
                    (Digest(File.ReadAllBytes(Launcher))==staged.Shell||Digest(File.ReadAllBytes(Manager(staged.Hash)))==staged.Shell);
            }catch(IOException){return false;}catch(InvalidDataException){return false;}catch(FormatException){return false;}
        }
        static async Task PresentReady(){
            bool running=await Task.Run(()=>{
                Exclusive(ApplyPending);
                return Running();
            });
            if(running)ui.Page("更新の準備ができました","送信中の操作や未保存の入力を確認してください。\n後で更新する場合は、トレイから終了したときに適用します。","再起動して更新",RestartNow,-1,"後で");
            else ui.Page("更新しました","新しいバージョンを起動できます。","Covo を開く",RestartNow,-1,"閉じる");
        }
        // The public manifest only announces a version. Download and approval
        // still require the signed-in owner. Never execute a URL from metadata.
        static async void CheckNow(bool standalone){
            try{
                var mode=ui.Startup;
                if(!standalone&&mode>=0)Atomic(Mode,Encoding.ASCII.GetBytes(mode.ToString()));
                ui.Progress("更新を確認中",1);
                if(await Task.Run(()=>ReadyOffline())){await PresentReady();return;}
                bool ready=await Task.Run(()=>Stage(true,Download,ui.Progress));
                if(ready||File.Exists(Pending)){
                    await PresentReady();
                }else{
                    await Task.Run(()=>Active());
                    NoUpdate();
                }
            }catch(WebException error){
                CheckFailed(standalone,error.Status==WebExceptionStatus.ProtocolError?"配信サービスが応答エラーを返しました。時間をおいて再度お試しください。":null);
            }catch(InvalidDataException){CheckFailed(standalone,"更新ファイルの検証に失敗しました。インストールは行っていません。");}
            catch(Exception){CheckFailed(standalone,"端末上の更新処理を完了できませんでした。空き容量や他の更新処理をご確認ください。");}
        }
        static void NoUpdate(){
            ui.Page("新しい一般公開版はありません","Covo for Windows  "+Installed(Pointer).Number+"\n現在のバージョンをそのままお使いいただけます。","閉じる",()=>ui.Close(),-1,null);
            ui.UpToDate=true;
        }
        static void CheckFailed(bool standalone,string reason=null){
            var detail=reason??"通信状況を確認して、もう一度お試しください。";
            if(standalone)ui.Page("更新を確認できませんでした",detail,"もう一度確認",()=>CheckNow(standalone),-1,"戻る");
            else ui.Page("更新を確認できませんでした",detail,"戻る",UpdatePage);
        }
        static void UpdatePage(){
            ui.UpdateChoices();
#if BETA
            ui.Page("ベータ版の更新","更新はログイン後に「アプリ情報」から確認できます。","保存する",()=>CheckNow(false),Policy()==2?2:0);
#else
            ui.Page("Covo の更新と修復","Windows 版の更新方法を選択してください。","保存して更新を確認",()=>CheckNow(false),Policy());
#endif
        }
    }
}
