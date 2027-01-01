import {audit} from './authority.mjs';

const fields={avatar:'avatarUrl',banner:'bannerUrl'};
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const picture=" LIKE 'data:image/%;base64,%'";

export async function storageAction(db,actor,version,flags,data){
 if(!flags.readStorage||!['open','delete'].includes(data?.op))throw Error('access');
 const {op,reference,reason,requestId}=data;
 if(typeof reference!=='string'||reference.length>400)throw Error('invalid');
 const parts=JSON.parse(reference);
 if(!Array.isArray(parts)||parts.length!==4)throw Error('invalid');
 const [kind,key,sub,expected]=parts;
 if(typeof key!=='string'||!key||key.length>128||typeof sub!=='string'||sub.length>128)throw Error('invalid');

 const q=(sql,...args)=>db.prepare(sql).bind(...args);
 let find,remove,notify;
 if((Object.hasOwn(fields,kind)||kind==='serverIcon')&&(!Number.isSafeInteger(expected)||sub!==''))throw Error('invalid');
 if(Object.hasOwn(fields,kind)){
  const field="$."+fields[kind];
  const image=`json_extract(profile,'${field}')`;
  const where=`WHERE uid=? AND version=? AND ${image}${picture}`;
  find=()=>q(`SELECT ${image} image FROM next_profiles ${where}`,key,expected);
  remove=()=>q(`UPDATE next_profiles SET profile=json_remove(profile,'${field}'),version=version+1 ${where}`,key,expected);
  notify=async()=>[[key,null],...(await q('SELECT CASE WHEN sender=? THEN recipient ELSE sender END uid FROM friends WHERE welcome IS NOT NULL AND (recipient=? OR sender=?)',key,key,key).all()).results.map(({uid})=>[uid,null])];
 }else if(kind==='serverIcon'){
  const where="WHERE id=? AND rev=? AND icon"+picture+" AND EXISTS(SELECT 1 FROM servers WHERE id=guilds.id AND closed=0)";
  find=()=>q('SELECT icon image FROM guilds '+where,key,expected);
  remove=()=>q("UPDATE guilds SET icon='',rev=rev+1 "+where,key,expected);
 }else if(kind==='emoji'||kind==='sticker'){
  if(!new RegExp(kind==='emoji'?'^e(?:[0-9]|[1-4][0-9])$':'^s(?:[0-9]|[1-4][0-9])$').test(sub)||typeof expected!=='string'||!/^[a-f0-9]{32}$/.test(expected))throw Error('invalid');
  const where='WHERE room=? AND slot=? AND id=?';
  find=()=>q("SELECT 'data:'||mime||';base64,'||art image FROM server_art "+where,key,sub,expected);
  remove=()=>q('DELETE FROM server_art '+where,key,sub,expected);
 }else if(kind==='attachment'){
  if(op==='open'||!flags.deleteMessages)throw Error('access');
  if(!/^(dm\/multi|srv|chn)\//.test(key)||!uuid.test(sub)||!Number.isSafeInteger(expected))throw Error('invalid');
  const present='EXISTS(SELECT 1 FROM channel_parts WHERE room=? AND post=? AND slot=0 AND ready=1 AND expires=?)';
  const check=[key,sub,expected===0?Number.MAX_SAFE_INTEGER:expected/1000];
  if(key.startsWith('dm/')){
   remove=()=>q(`INSERT INTO events(room,seq,raw_id,actor,epoch,kind,target,wire)
     SELECT r.id,h.head+1,?, ?,r.epoch,'remove',e.id,'' FROM rooms r JOIN room_head h ON h.room=r.id
     JOIN events e ON e.room=r.id AND e.id=? AND e.grouped=0 AND e.kind='post' AND e.wire<>''
     WHERE r.id=? AND r.server IS NULL AND ${present}`,crypto.randomUUID(),actor,sub,key,...check);
  }else{
   remove=()=>q(`UPDATE channel_posts SET reply='',body='',boxes='{}',sig='',pinned=0,posted=0
     WHERE room=? AND id=? AND body<>'' AND ${present}`,key,sub,...check);
  }
  notify=()=>roomNotices(db,key,key.startsWith('dm/')?key:'edit/'+key);
 }else throw Error('invalid');

 if(op==='open'){
  if(!flags.openStorage||!find)throw Error('access');
  const row=await find().first();
  const picture=/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(row?.image??'');
  if(!picture||picture[2].length>90000)throw Error('changed');
  return {mime:picture[1],base64:picture[2]};
 }
 if(!flags.deleteStorage)throw Error('access');
 if(typeof requestId!=='string'||!uuid.test(requestId)||typeof reason!=='string'||!reason.trim()||reason.length>200)throw Error('invalid');
 const subject=JSON.stringify(['storage',reference,reason]);
 const existing=await q('SELECT subject FROM next_actions WHERE actor=? AND request=?',actor,requestId).first();
 if(existing&&existing.subject!==subject)throw Error('changed');
 let cleanupTags;
 if(!existing){
  const statements=[
   q('INSERT INTO policy(id,rev) SELECT 1,0 WHERE (SELECT revision FROM next_grants WHERE uid=?) IS NOT ?',actor,version??null),
   q('INSERT INTO next_actions VALUES(?,?,?)',actor,requestId,subject),
   remove(),
   q('INSERT INTO policy(id,rev) SELECT 1,0 WHERE changes()<>1'),
  ];
  if(kind==='attachment')statements.push(
   q('INSERT OR IGNORE INTO team_cleanup SELECT tag,expires FROM channel_parts WHERE room=? AND post=?',key,sub),
   q('DELETE FROM channel_parts WHERE room=? AND post=? RETURNING tag',key,sub));
  statements.push(audit(db,actor,key,'platformStorageDeleted',{kind,reason,...(sub?{file:sub}:{})}));
  try{
   const results=await db.batch(statements);
   if(kind==='attachment')cleanupTags=results.at(-2).results.map(({tag})=>tag);
  }catch(error){
   if(!String(error.message).includes('UNIQUE constraint failed'))throw error;
   // The selected version changed, the permission was revoked, or this request already committed.
   if((await q('SELECT subject FROM next_actions WHERE actor=? AND request=?',actor,requestId).first())?.subject!==subject)throw Error('changed');
  }
 }
 const notices=notify?await notify():await roomNotices(db,key,'guild');
 return {ok:true,notices,clean:kind==='attachment',cleanupTags};
}

async function roomNotices(db,room,event){
 const {results}=await db.prepare("SELECT uid FROM members WHERE room=? AND role NOT IN ('ban','out')").bind(room).all();
 return results.map(({uid})=>[uid,event]);
}
