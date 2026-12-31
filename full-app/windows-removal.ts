import {auth} from '../admission/auth-bridge';
import {accountSlots,savedAccount} from '../admission/account-slots';
import {loadDeviceDirectory} from './device-directory';
import {nextAction} from './actions';

let started=false;
export async function checkRemoval(uid:string){
 const win=window as Window & {__COVO_REMOVING__?:boolean;__COVO_DESKTOP__?:{window:(action:string)=>Promise<boolean>}};
 const host=win.__COVO_DESKTOP__;
 if(!host||!win.__COVO_REMOVING__||started)return;
 started=true;
 const user=auth.currentUser;
 try{
  if(!user||user.uid!==uid)throw Error('changed');
  const extra=()=>accountSlots.some(slot=>{
   const saved=savedAccount(slot);
   return saved&&saved.uid!==uid;
  });
  if(extra())throw Error('accounts');
  const devices=await loadDeviceDirectory(user);
  const here=devices.filter(d=>d.current);
  if(here.length!==1||auth.currentUser!==user)throw Error('changed');
  const device=here[0];
  if(device.primary)throw Error('primary');
  if(confirm('「'+device.label+'」の端末登録を解除しますか？\n'+(user.email??'現在のアカウント')+' の Windows 版の保存データと暗号鍵も削除します。この操作は取り消せません。')){
   if(extra()||auth.currentUser!==user)throw Error('changed');
   const result=await nextAction('stopDevice',{old:device.id},undefined,uid);
   if(result?.ok!==true)throw Error('changed');
   await host.window('remove-confirmed');
   return;
  }
 }catch(error){
  const code=error instanceof Error?error.message:'';
  alert(code==='primary'?'承認用のメイン端末は解除できません。先に別の端末へ移行してください。':
   code==='accounts'?'複数のアカウントがあります。他のアカウントの端末登録を設定から解除してから、もう一度お試しください。':
   '端末の解除を確認できませんでした。通信状況と端末一覧を確認してください。');
 }
 await host.window('remove-cancel').catch(()=>{});
}
