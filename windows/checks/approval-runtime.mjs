// Run in an actual Framework process. PowerShell's TLS compatibility flags
// can hide a handshake failure that only occurs in the standalone installer.
import {readFileSync,writeFileSync,mkdtempSync,unlinkSync,rmdirSync} from 'node:fs';
import {join,resolve,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import assert from 'node:assert/strict';
const run=promisify(execFile);
const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const setup=join(root,'windows/setup');
const version=JSON.parse(readFileSync(join(root,'windows/app/tauri.conf.json'))).version;
export async function checkRuntime(candidate,endpoint,nonce){
 const live=endpoint===undefined;
 if(!live)assert.match(endpoint,/^http:\/\/127\.0\.0\.1:\d+$/);
 const tmp=mkdtempSync(join(tmpdir(),'covo-approval-'));
 const src=join(tmp,'Test.cs'),exe=join(tmp,'Test.exe');
 try{
  const program=readFileSync(join(setup,'Program.cs'),'utf8');
  const policy=program.match(/System\.Net\.ServicePointManager\.SecurityProtocol=.*?;/)[0];
  let content=program.replace('static int Main(string[] args)','static int SetupEntry(string[] args)');
  if(!live)content=content.replace('https://covo-next-chat.astro-fray-server.workers.dev/windows/beta/',endpoint+'/windows/beta/');
  content=content.replace('File.OpenRead(Application.ExecutablePath)','File.OpenRead(candidate)');
  writeFileSync(src,content+`
namespace Covo {
 static class Build { public const string Version="${version}"; }
 internal static partial class Program {
  static string candidate;
  [STAThread] static int Main(string[] args){
   ${policy}
   candidate=args[0];
   var nonce=new byte[32];
   if(args.Length==1){
    using(var rng=System.Security.Cryptography.RandomNumberGenerator.Create())rng.GetBytes(nonce);
    return ApprovalStatus(InstallerProof(nonce),false)==202?0:2;
   }
   nonce=Convert.FromBase64String(args[1]);
   ui=new Window{ShowInTaskbar=false,Opacity=0};
   int result=3;
   ui.Shown+=async (s,e)=>{
    WaitForApproval(0,nonce,Digest(nonce));
    for(int i=0;i<100;i++){
     await Task.Delay(100);
     var b=(Button)ui.AcceptButton;
     if(b.Visible&&b.Enabled&&b.Text=="インストール"&&proof!=null){result=0;break;}
    }
    ui.Close();
   };
   Application.Run(ui);
   return result;
  }
 }
}`);
  const args=['/nologo','/codepage:65001','/platform:x64','/define:SETUP','/define:BETA','/out:'+exe,src,
   ...['Recovery','Update','Window','MarkMotion','Install'].map(name=>join(setup,name+'.cs')),
   '/resource:'+join(root,'public/covo-splash-mark.png')+',mark','/resource:'+join(root,'public/apple-touch-icon.png')+',icon',
   '/win32icon:'+join(root,'public/favicon.ico'),'/win32manifest:'+join(setup,'manifest.xml')];
  await run(join(process.env.WINDIR,'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),args,{windowsHide:true});
  await run(exe,[resolve(candidate,'CovoSetup.exe'),...(live?[]:[Buffer.from(nonce).toString('base64')])],{windowsHide:true,timeout:25000});
  console.log(live?'Standalone Framework HTTPS returned pending':'Standalone Framework showed the Install button');
 }finally{
  for(const file of [exe,src])try{unlinkSync(file)}catch(e){if(e.code!=='ENOENT')throw e}
  rmdirSync(tmp);
 }
}
if(process.argv[1]===fileURLToPath(import.meta.url))await checkRuntime(process.argv[2]);
