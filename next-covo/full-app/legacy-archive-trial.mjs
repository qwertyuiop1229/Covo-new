import {dispatch} from '../chat-lab/direct-core.mjs';

export async function createLegacyArchiveTrial({store,key,target}){
 if(target!=='test')throw Error('A test target is required');
 const prepare=(sql,...args)=>store.db.prepare(sql).bind(...args);
 await store.db.batch([
  prepare('CREATE TABLE IF NOT EXISTS legacy_trial_posts(channel TEXT NOT NULL,id TEXT NOT NULL,at INTEGER NOT NULL,sealed TEXT NOT NULL,PRIMARY KEY(channel,id)) WITHOUT ROWID'),
  prepare('CREATE TABLE IF NOT EXISTS legacy_trial_readers(channel TEXT,id TEXT,uid TEXT,PRIMARY KEY(channel,id,uid),FOREIGN KEY(channel,id) REFERENCES legacy_trial_posts(channel,id) ON DELETE CASCADE) WITHOUT ROWID'),
  prepare('CREATE TABLE IF NOT EXISTS legacy_trial_files(channel TEXT,id TEXT,file TEXT,expires INTEGER NOT NULL,sealed TEXT NOT NULL,PRIMARY KEY(channel,id,file),FOREIGN KEY(channel,id) REFERENCES legacy_trial_posts(channel,id) ON DELETE CASCADE) WITHOUT ROWID')
 ]);
 const bytes=new TextEncoder();
 const associated=(channel,id,file='')=>bytes.encode(JSON.stringify([channel,id,file]));
 async function seal(channel,id,file,data){
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const content=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:associated(channel,id,file)},key,data);
  return Buffer.concat([iv,Buffer.from(content)]).toString('base64');
 }
 async function unseal(channel,id,file,data){
  const sealed=Buffer.from(data,'base64');
  return Buffer.from(await crypto.subtle.decrypt({name:'AES-GCM',iv:sealed.subarray(0,12),additionalData:associated(channel,id,file)},key,sealed.subarray(12)));
 }
 async function stage({room,channel,accounts,posts,now=Date.now()}){
  const [destination]=await store.run('SELECT 1 FROM team_channels WHERE id=? AND server=?',channel,room);
  if(!destination)throw Error('Invalid trial destination');
  if(posts.length>100)throw Error('Trial is limited to 100 posts per channel');
  const messages=[],related=[];
  const summary={messages:0,encryptedWithoutExport:0,files:0,expired:0,missing:0};
  for(const post of posts){
   if(post.ciphertext!==undefined){summary.encryptedWithoutExport++;continue}
   if(typeof post.content!=='string'||post.content.length>12000||typeof post.id!=='string'||!post.id||post.id.length>128||!Number.isSafeInteger(post.createdAt)||!Array.isArray(post.readers)||!post.readers.length)throw Error('Invalid legacy post');
   const mapped=post.readers.map(uid=>accounts.get(uid));
   if(mapped.some(uid=>!uid)||new Set(mapped).size!==mapped.length)throw Error('Unresolved legacy audience');
   const legacyAuthor=post.authorId??'';
   const author=accounts.get(legacyAuthor)??null;
   const body={author,room,content:post.content,replyTo:post.replyToId??null,files:[]};
   for(const file of post.files??[]){
    const {id,name,mime,expires}=file;
    if(typeof id!=='string'||!id||id.length>128||typeof name!=='string'||typeof mime!=='string'||!Number.isSafeInteger(expires))throw Error('Invalid attachment');
    const live=expires>now;
    const available=live&&file.bytes instanceof Uint8Array;
    if(available&&file.bytes.byteLength>256*1024)throw Error('Trial attachment exceeds 256 KiB');
    body.files.push({id,name,mime,status:available?'ready':live?'missing':'expired'});
    if(available){
     related.push(prepare('INSERT INTO legacy_trial_files VALUES(?,?,?,?,?)',channel,post.id,id,expires,await seal(channel,post.id,id,file.bytes)));
     summary.files++;
    }else summary[live?'missing':'expired']++;
   }
   messages.push(prepare('INSERT INTO legacy_trial_posts VALUES(?,?,?,?)',channel,post.id,post.createdAt,await seal(channel,post.id,'',bytes.encode(JSON.stringify(body)))));
   for(const uid of mapped)related.push(prepare('INSERT INTO legacy_trial_readers VALUES(?,?,?)',channel,post.id,uid));
   summary.messages++;
  }
  if(messages.length)await store.db.batch([...messages,...related]);
  return summary;
 }
 async function authorize(session,room,channel){
  const view=await dispatch(store,()=>{},session,{op:'guild',cmd:'show',room}).catch(()=>null);
  return !!view?.channels?.some(item=>item.id===channel&&['owner','mod','member','reader'].includes(item.role));
 }
 // Check current channel membership in the same query as the read.
 const access="AND EXISTS(SELECT 1 FROM guild_active a JOIN team_channels c ON c.server=a.room JOIN members m ON m.room=c.id AND m.uid=a.uid WHERE a.room=? AND c.id=p.channel AND a.uid=? AND m.role NOT IN ('out','ban'))";
 async function history(session,room,channel){
  if(!await authorize(session,room,channel))return [];
  const posts=await store.run('SELECT p.id,p.at,p.sealed FROM legacy_trial_posts p JOIN legacy_trial_readers r USING(channel,id) WHERE p.channel=? AND r.uid=? '+access+' ORDER BY p.at,p.id',channel,session.uid,room,session.uid);
  return Promise.all(posts.map(async p=>({id:p.id,at:p.at,...JSON.parse(await unseal(channel,p.id,'',p.sealed))})));
 }
 async function download(session,room,channel,id,file,now=Date.now()){
  if(!await authorize(session,room,channel))return null;
  const [item]=await store.run('SELECT f.sealed FROM legacy_trial_files f JOIN legacy_trial_posts p USING(channel,id) JOIN legacy_trial_readers r USING(channel,id) WHERE p.channel=? AND p.id=? AND f.file=? AND r.uid=? AND f.expires>? '+access,channel,id,file,session.uid,now,room,session.uid);
  return item?unseal(channel,id,file,item.sealed):null;
 }
 return {stage,history,download};
}
