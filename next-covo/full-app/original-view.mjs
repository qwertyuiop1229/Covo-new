import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const source=f=>readFileSync(new URL(f,import.meta.url),'utf8').replaceAll('\r\n','\n');
function between(s,start,end){
 const i=s.indexOf(start),j=s.indexOf(end,i+start.length);
 assert.ok(i>=0&&j>i,'Review original markup: '+start);
 return s.slice(i,j);
}
const original=kind=>source('../../src/components/Secure'+kind+'.tsx');
function composer(s){
 const form=between(s,'<form className="relative covo-composer','</button>')+'</button></form>';
 return form.replaceAll('expressionScope={{ server, uid: user.uid }}','expressionScope={scope}')
 .replace('className={input +','className={inputClass +')
 .replace('onSticker={submitAction}','onSticker={setSticker}')
 .replace('onSticker={(value) => submitMessage(value, false, true)}','onSticker={setSticker}')
 .replace('<AttachmentBatchDraft','{stickerDraft()}<AttachmentBatchDraft')
 .replace('!fileDraft.files.length &&','!m.waiting && !sticker && !fileDraft.files.length &&')
 .replace(/<(ChatEmojiPicker|AttachmentBatchPicker)([^>]*?)disabled=\{/g,'<$1$2disabled={m.waiting || ')
 .replace('disabled={!!fileDraft.processing}', 'disabled={busy || !!fileDraft.processing}');
}
// Keep the original text row through the receipt. Attachment tiles and commands use D1 IDs.
function textRow(s,direct){
 const key=direct?'line':'item',who=direct?'sender':'author';
 const row=between(s,'<article data-mine={'+key+'.'+who+'===user.uid}', '{'+key+'.files.length ?');
 const start=direct
  ?row.replace(/<p className="text-sm font-semibold"><span className="bubble-author">[^]*?<\/p>/,
    '{r.mine&&<p className="covo-message-author text-sm font-semibold"><ChatEmojiText text={r.name} inline /></p>}')
  :row.replace('<p className="text-sm font-semibold">','<p className="covo-message-author text-sm font-semibold">');
 const body=between(s,'<p className="covo-message-body whitespace-pre-wrap break-words">','</p>')+'</p>';
 const receipt=between(s,'{'+key+'.'+who+' === user.uid && '+(direct?'!line.delivery && ': '')+'<ReadReceipt','</div>');
 return (start+body+receipt+'</div>').replaceAll(key+'.'+who+'===user.uid','r.mine')
  .replaceAll(key+'.'+who+' === user.uid','r.mine')
  .replaceAll('profiles['+key+'.'+who+']',direct?'sender??profile(r.name,r.mine?m.uid:r.name)':'profile(r.name)')
  .replaceAll('displayName('+key+'.'+who+')','r.name')
  .replaceAll('displayName(parent.'+who+')','parent.name').replaceAll('parent.text','parent.body')
  .replaceAll(key+'.replyTo','r.reply').replaceAll(key+'.id','r.id').replaceAll(key+'.text','r.body')
  .replaceAll('messagePrefix','"next-"').replaceAll('jumpToMessage','jump')
  .replace('interactions.removed.has(r.reply)','!parent').replace('r.reply === removing','false')
  .replace('text={sender}','text={r.name}').replace(/\{line.delivery && <span[^]*?<\/span>\}/,'')
  .replace('!line.delivery && ','').replace('receipts.readers?.[r.id]','r.read').replace(' loadProfiles={loadProfiles}','')
  .replace('scope={{ server, uid: user.uid }}','scope={scope!}')
  .replace('<p className="covo-message-body','<p ref={observe} data-seq={r.seq} data-id={r.id} className="covo-message-body')
  .replace('<div className="covo-receipted-content">','{pinMarker}<div className="covo-receipted-content">');
}
function header(s){
 return between(s,'<header className="covo-chat-header','        <span className="covo-chip"');
}
export function adapted(includeArchive=true){
 const dm=original('Dm'),group=original('GroupChat');
 const thread=source('../admission/thread.tsx');
 const src=includeArchive?thread:thread.replace(/^import .*legacy-history-view';\n/m,'').replace('archive?:LegacyHistorySource,','').replace(/^   \{m\.archive.*\n/m,'');
 const tail=between(src,'      <SecureReactions','</article>')+'</article>';
 const normal=`const observe=(el:HTMLParagraphElement|null)=>{if(el&&!r.mine&&r.seq)m.observer.observe(el);return ()=>{if(el)m.observer.unobserve(el)}};
    if(!tile&&!r.open&&(m.direct||scope))return m.direct?(${textRow(dm,true)}${tail}):(${textRow(group,false)}${tail});
    `;
 const old=between(src,'  {m.send&&<form','  </form>}')+'  </form>}';
 const head=between(src,'  <header className="covo-chat-header','   {m.decryptFailed');
 const parts=between(src,'   {m.decryptFailed','  </header>');
 const fields=between(dm,"const input = '","';").split(' = ')[1]+"'";
 const pre=`
 const messageInput=input,inputClass=${fields},enterToSend=prefs.appSettings.enterToSend;
 const name=m.title||'一般',serverName=m.title;
 const menu=()=>m.nav?.('フレンドに戻る');
 const send=(e:React.FormEvent)=>{e.preventDefault();void submit()};
 const fileDraft=batch,replyId=reply,setReplyId=answer,replyTextLimit=1900;
 const attachmentUploadEnabled=true,attachmentRestricted=false,mayAttach=!m.waiting,maySend=!!m.send;
 const rosterRefreshing=false,savingText=false,view={canSend:maySend};
 const displayName=(n:string)=>n;
 function compose(){
  const busy=disabled,reply=target&&{sender:target.name,author:target.name};
  return m.direct?(${composer(dm)}):(${composer(group)});
 }
 `;
 const tools=parts;
 const result=src.replace('return <article data-mine={r.mine}',normal+'return <article data-mine={r.mine}').replace(' const profiles=',pre+' const profiles=')
 .replace(head+parts+'  </header>',` {m.direct?(${header(dm)}${tools}</header>):(${header(group)}${tools}</header>)}`)
 .replace(old,'  {m.send&&compose()}');
 for(const literal of ['{m.send&&compose()}','const observe=(el:','暗号化して送信','グループメッセージを送信','aria-label="一覧に戻る"'])assert.ok(result.includes(literal),literal);
 return "import {auth as nextAuth} from './auth-bridge';\n"+result.replace('type Row={','type Row={actor?:string,')
 .replace("prev.batch===row.batch","prev.actor===row.actor&&prev.batch===row.batch")
 .replaceAll('(m.send||r.remove)&&<SecureMessageControls','(m.send||r.remove||!r.mine)&&<SecureMessageControls onReport={!r.mine&&r.seq&&r.actor&&nextAuth?.currentUser?()=>{const i=m.rows.findIndex(x=>x.id===r.id);return {user:nextAuth.currentUser!,room:m.direct?{kind:"dm",thread:m.room}:{kind:"mls",server:m.room,channel:m.room},target:{id:r.id,author:r.actor!,excerpt:r.open?"添付付きの投稿（本文の抜粋なし）":r.body.slice(0,2000)},context:[m.rows[i-1],m.rows[i+1]].flatMap(x=>x&&x.actor&&x.seq&&(!x.open||r.open&&r.batch&&x.batch===r.batch&&x.actor===r.actor)?[{id:x.id,author:x.actor,excerpt:x.open?(x===m.rows[i-1]?"アルバムの前の画像":"アルバムの次の画像"):x.body.slice(0,2000)}]:[])}}:undefined}');
}
