// Local host adapter. Only the signed-in page owns the signing key.
import './browser-store.mjs';
import {signedBytes} from './store.mjs';
import {encode} from '../../src/crypto/deviceKeys.ts';
import {prove} from '../admission/device-proof.ts';
export async function enter(user,keys,key,box,live){
 const token=await user.getIdToken();
 const session=await window.enterLab(token,await prove(key,token),keys.deviceId);
 if(!live())return;
 const panel=document.createElement('div');
 panel.innerHTML='<div style="display:flex;gap:6px"><button>個チャ</button><button>サーバー</button></div><div role="log" style="text-align:left;max-height:28vh;overflow:auto"></div><form><input aria-label="メッセージ" maxlength="2000" placeholder="メッセージ"><button class="primary">送信</button></form>';
 box.append(panel);
 const [dm,server,send]=panel.querySelectorAll('button'),input=panel.querySelector('input'),log=panel.querySelector('[role=log]');
 const picker=document.createElement('input');
 picker.type='file';picker.multiple=true;picker.accept='image/jpeg,image/png,image/webp';
 picker.setAttribute('aria-label','画像を選択');picker.style.maxWidth='100%';
 panel.querySelector('form').before(picker);
 picker.onchange=()=>{
  const files=Array.from(picker.files);picker.value='';
  if(files.length)void show(server.getAttribute('aria-pressed')==='true'?server:dm,null,null,null,files);
 };
 let active,busy=false;
 const valid=()=>panel.isConnected&&live()&&!document.hidden;
 window.labWrite=async(scope,p)=>{
  if(!valid()||scope!==active)throw Error('closed');
  const e={...p,room:JSON.parse(scope)[2],kind:'post',target:'',epoch:p.epoch??1};
  e.sig=encode(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},key,signedBytes(session,e)));
  if(!valid())throw Error('closed');
  await window.commitLab(scope,e);
 };
 const transport=scope=>{
  const bytes=p=>p?[...new Uint8Array(p)]:null;
  return {
   progress:(_,r,id,i)=>window.mediaLab(scope,'progress',id,i),
   upload:(_,r,id,i,p,t)=>window.mediaLab(scope,'upload',id,i,bytes(p),bytes(t)),
   putPart:(_,r,id,i,n,p,d,t)=>window.mediaLab(scope,'part',id,i,bytes(p),bytes(t),n,d)
  };
 };
 async function show(button,text,confirmId,albumId,files){
  if(busy||!valid())return;
  busy=true;picker.disabled=dm.disabled=server.disabled=send.disabled=true;
  try{
   const room=session.rooms[button===dm?0:1];
   active=JSON.stringify([session.uid,session.device,room]);
   log.replaceChildren();
   for(const el of [dm,server])el.setAttribute('aria-pressed',String(el===button));
   const pending=await window.lab.joinApproved(active);
   if(files)await window.lab.queueAlbum(active,await window.lab.prepareAlbum(room,files,false));
   if(confirmId&&pending?.id===confirmId)await window.lab.confirmSend(active,confirmId);
   if(albumId)await window.lab.finishAlbum(active,albumId,transport(active));
   if(text){await window.lab.send(active,text);if(input.value===text)input.value=''}
   const r=await window.lab.sync(active);
   if(!valid())return;
   log.replaceChildren();
   for(const line of r.texts){const p=document.createElement('p');p.textContent=line;log.append(p)}
   panel.dataset.room=room;
   if(pending&&!confirmId){
    const retry=document.createElement('button');
    retry.textContent='確認して再送';retry.type='button';
    retry.onclick=()=>show(button,null,pending.id);
    log.append('送信待ち　'+pending.text,retry);
   }
   for(const job of await window.lab.pendingUploads(active)){
    const retry=document.createElement('button');
    retry.textContent=(files?'画像を送信（':'添付を確認して再送（')+job.count+'枚）';retry.type='button';
    retry.onclick=()=>show(button,null,null,job.id);
    log.append(retry);
   }
   log.scrollTop=log.scrollHeight;
  }catch(err){console.warn('verification',String(err).slice(0,90));log.textContent=albumId?'画像の送信が中断しました。会話を開き直して続きから再送できます。':files?'画像はJPEG、PNG、WebPで各48MiBまで、最大5枚です。送信待ちがある場合は先に再送してください。':'会話を開けません。接続と利用許可を確認してください。'}
  finally{busy=false;picker.disabled=dm.disabled=server.disabled=send.disabled=false}
 }
 dm.onclick=()=>show(dm);server.onclick=()=>show(server);
 panel.querySelector('form').onsubmit=e=>{e.preventDefault();if(input.value.trim())void show(active===JSON.stringify([session.uid,session.device,session.rooms[1]])?server:dm,input.value)};
 const visible=()=>{if(!panel.isConnected){document.removeEventListener('visibilitychange',visible);return}
  log.replaceChildren();if(valid())void show(server.getAttribute('aria-pressed')==='true'?server:dm)};
 document.addEventListener('visibilitychange',visible);
 await show(dm);
}
