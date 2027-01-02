import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const source=f=>readFileSync(new URL(f,import.meta.url),'utf8').replaceAll('\r\n','\n');
function between(s,start,end){
 const i=s.indexOf(start),j=s.indexOf(end,i+start.length);
 assert.ok(i>=0&&j>i,'Review original markup: '+start);
 return s.slice(i,j);
}
const original=kind=>source('../src/components/Secure'+kind+'.tsx');
function composer(s){
 const form=between(s,'<form className="relative covo-composer','</button>')+'</button></form>';
 return form.replaceAll('expressionScope={{ server, uid: user.uid }}','expressionScope={scope}')
 .replace(/className=\{input \+ '[^']*covo-message-input[^']*'\}/,'className="covo-field covo-message-input min-w-0 flex-1"')
 .replace('setValue={setDraft}','setValue={editDraft}')
 .replace('onChange={event => setDraft(event.target.value)}','onChange={event => editDraft(event.target.value)}')
 .replace('onSticker={submitAction}','onSticker={chooseSticker} selectedSticker={sticker??null}')
 .replace('onSticker={(value) => submitMessage(value, false, true)}','onSticker={chooseSticker} selectedSticker={sticker??null}')
 .replace('submitOnComposerEnter(event, enterToSend)','submitOnComposerEnter(event, enterToSend || !!sticker)')
 .replace('<AttachmentBatchDraft','{stickerDraft()}{waitingAttachmentDraft()}<AttachmentBatchDraft')
 .replace('!fileDraft.files.length &&','!m.waiting && !sticker && !fileDraft.files.length &&')
 .replace(/<(ChatEmojiPicker|AttachmentBatchPicker)([^>]*?)disabled=\{/g,'<$1$2disabled={m.waiting || ')
 .replace('disabled={!!fileDraft.processing}', 'disabled={busy || !!fileDraft.processing}');
}
function header(s){
 return between(s,'<header className="covo-chat-header','        <span className="covo-chip"');
}
export function adapted(includeArchive=true){
 const dm=original('Dm'),group=original('GroupChat');
 const thread=source('../admission/thread.tsx');
 const src=includeArchive?thread:thread.replace(/^import .*legacy-history-view';\n/m,'').replace('archive?:LegacyHistorySource,','').replace(/^   \{m\.archive.*\n/m,'');
 const old=between(src,'  {m.send&&<form','  </form>}')+'  </form>}';
 const head=between(src,'  <header className="covo-chat-header','   {m.decryptFailed');
 const parts=between(src,'   {m.decryptFailed','  </header>');
 const pre=`
 const messageInput=input,enterToSend=prefs.appSettings.enterToSend;
 const name=m.title||'一般',serverName=m.title;
 const menu=()=>m.nav?.('フレンドに戻る');
 const send=(e:React.FormEvent)=>{e.preventDefault();void submit()};
 const fileDraft=batch,replyId=reply,setReplyId=answer,replyTextLimit=1900;
 const attachmentUploadEnabled=true,attachmentRestricted=false,mayAttach=!m.waiting,maySend=!!m.send;
 const rosterRefreshing=false,savingText=false,view={canSend:maySend};
 const displayName=(n:string)=>n;
 function compose(){
  const busy=disabled,reply=target&&{sender:target.name,author:target.name};
  const name=m.direct?(m.peer?.profile?.displayName?.trim()||m.title||m.peer?.name):serverName||'一般';
  return m.direct?(${composer(dm)}):(${composer(group)});
 }
 `;
 const tools=parts;
 const result=src.replace(' const profiles=',pre+' const profiles=')
 .replace(head+parts+'  </header>',` {m.direct?(${header(dm)}${tools}</header>):(${header(group)}${tools}</header>)}`)
 .replace(old,'  {m.send&&compose()}');
 for(const literal of ['{m.send&&compose()}','data-reply-id=','暗号化して送信','グループメッセージを送信','aria-label="一覧に戻る"'])assert.ok(result.includes(literal),literal);
 return "import {auth as nextAuth} from './auth-bridge';\n"+result
 .replace("prev.batch===row.batch","prev.actor===row.actor&&prev.batch===row.batch")
 .replaceAll('(m.send||r.remove||r.open)&&<SecureMessageControls','(m.send||r.remove||r.open||!r.mine)&&<SecureMessageControls onReport={!r.mine&&r.seq&&r.actor&&nextAuth?.currentUser?()=>{const i=m.rows.findIndex(x=>x.id===r.id);return {user:nextAuth.currentUser!,room:m.direct?{kind:"dm",thread:m.room}:{kind:"mls",server:m.room,channel:m.room},target:{id:r.id,author:r.actor!,excerpt:r.open?"添付付きの投稿（本文の抜粋なし）":r.body.slice(0,2000)},context:[m.rows[i-1],m.rows[i+1]].flatMap(x=>x&&x.actor&&x.seq&&(!x.open||r.open&&r.batch&&x.batch===r.batch&&x.actor===r.actor)?[{id:x.id,author:x.actor,excerpt:x.open?(x===m.rows[i-1]?"アルバムの前の画像":"アルバムの次の画像"):x.body.slice(0,2000)}]:[])}}:undefined}');
}
