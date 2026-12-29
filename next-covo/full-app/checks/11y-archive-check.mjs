import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createLegacyArchiveTrial} from '../legacy-archive-trial.mjs';
import {matchLegacyAccounts} from '../legacy-identity.mjs';
import {convertLegacyInvite} from '../legacy-invite.mjs';

export async function check11y({store,room,channel,legacyInvite,call,accounts,now,posts,attachmentBytes}){
 const account=(localId,rawId,disabled=false)=>({localId,disabled,email:'same@example.invalid',emailVerified:true,
  providerUserInfo:rawId?[{providerId:'google.com',rawId}]:[]});
 const old=[account('old-owner','google-1'),account('old-staff','google-2'),account('old-timeout','google-3'),account('old-banned')];
 const current=[account('owner','google-1'),account('staff','google-2'),account('timeout','google-3'),account('impostor','google-4')];
 assert.deepEqual([...matchLegacyAccounts(old,current)],[['old-owner','owner'],['old-staff','staff'],['old-timeout','timeout']]);
 assert.ok(!matchLegacyAccounts(old,[...current,account('duplicate','google-1')]).has('old-owner'));
 assert.ok(!matchLegacyAccounts(old,[account('owner','google-1',true)]).size);
 const destination='http://127.0.0.1:48080';
 for(const route of ['/?invite=','/invite/']){
  const converted=convertLegacyInvite('https://covo-talk.pages.dev'+route+legacyInvite,destination);
  assert.equal(converted,destination+'/?invite='+legacyInvite+'#talk');
  assert.equal((await call('guest2','sharePreview',{code:new URL(converted).searchParams.get('invite')})).preview.serverId,room);
 }
 assert.equal(convertLegacyInvite('https://example.invalid/?invite='+legacyInvite,destination),null);
 assert.equal(convertLegacyInvite('https://covo-talk.pages.dev/?invite=a',destination),null);

 const key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
 const archive=await createLegacyArchiveTrial({target:'test',store,key});
 const session=uid=>({uid,at:100,parent:uid,device:uid,pub:'test',parentPub:'test'});
 const owner=session('owner'),staff=session('staff'),timeout=session('timeout'),banned=session('banned'),guest=session('guest2');
 assert.deepEqual([...attachmentBytes],[67,79,86,79,0,255]);
 const bytes=attachmentBytes;
 const stash=posts.map(post=>post.id==='a'?{...post,readers:['old-owner','old-staff'],files:[
  {id:'available',name:'sample.bin',mime:'application/octet-stream',expires:now+60000,bytes},
  {id:'expired',name:'old.bin',mime:'application/octet-stream',expires:now-1,bytes},
  {id:'missing',name:'lost.bin',mime:'application/octet-stream',expires:now+60000}
 ]}:post.id==='b'?{...post,readers:['old-owner']}:{...post,ciphertext:post.wire});
 const spec={room,channel,accounts,now,posts:stash};
 await assert.rejects(archive.stage({...spec,posts:[stash[0],{...stash[1],readers:['unmapped']}]}));
 assert.deepEqual(await archive.history(owner,room,channel),[]);
 assert.deepEqual(await archive.stage(spec),{messages:2,encryptedWithoutExport:1,files:1,expired:1,missing:1});
 await assert.rejects(archive.stage(spec));
 const rows=await archive.history(owner,room,channel);
 assert.equal(rows.length,2);
 assert.equal(rows[0].content,'旧履歴のテスト');
 assert.equal(rows[0].author,'staff');
 assert.equal(rows[1].replyTo,'a');
 assert.deepEqual(rows[0].files.map(file=>file.status),['ready','expired','missing']);
 assert.equal((await archive.history(staff,room,channel)).length,1);
 assert.deepEqual(await archive.history(timeout,room,channel),[]);
 assert.deepEqual(await archive.history(banned,room,channel),[]);
 assert.deepEqual(await archive.history(guest,room,channel),[]);
 const digest=data=>createHash('sha256').update(data).digest('hex');
 assert.equal(digest(await archive.download(staff,room,channel,'a','available',now)),digest(bytes));
 for(const who of [timeout,banned,guest,{...staff,parentPub:'invalid'}]){
  assert.equal(await archive.download(who,room,channel,'a','available',now),null);
 }
 assert.equal(await archive.download(staff,room,channel,'a','available',now+60000),null);
 assert.equal(await archive.download(staff,room,channel,'a','expired',now),null);
 assert.equal(await archive.download(staff,room,channel,'a','missing',now),null);
 const view=await call('owner','show');
 const grant={rev:view.rev,id:view.roles[0].id,target:'staff',on:false};
 assert.ok(!(await call('owner','grant',grant)).error);
 assert.deepEqual(await archive.history(staff,room,channel),[]);
 assert.equal(await archive.download(staff,room,channel,'a','available',now),null);
 const after=await call('owner','show');
 assert.ok(!(await call('owner','grant',{...grant,rev:after.rev,on:true})).error);
 assert.equal((await archive.history(staff,room,channel)).length,1);
 const last=await call('staff','show');
 assert.ok(!(await call('staff','leave',{rev:last.rev,target:'staff'})).error);
 assert.deepEqual(await archive.history(staff,room,channel),[]);
 assert.equal(await archive.download(staff,room,channel,'a','available',now),null);
 await store.run("UPDATE members SET role='member' WHERE room=? AND uid='staff'",room);
 await store.run('INSERT OR IGNORE INTO team_grants VALUES(?,?,?)',room,'staff',grant.id);
 await store.run('UPDATE guilds SET rev=rev+1 WHERE id=?',room);
 console.log('11Y: provider identity, legacy URLs, sealed history and attachment bytes, audience and role revocation passed');
}
