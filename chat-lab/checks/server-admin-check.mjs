import {isolated} from '../fixture.mjs';
import {readFileSync} from 'node:fs';
import {administer} from '../server-admin.mjs';
import {moderate} from '../moderator.mjs';
import assert from 'node:assert/strict';
await isolated(async store=>{
 const src=n=>readFileSync(n+'.sql','utf8').replace(/^--.*$/gm,'');
 const sql=src('direct').slice(src('direct').indexOf('CREATE TABLE handles'))+'\n'+['guild','channel','channel-retention','channel-replies','channel-activity','reaction-mask','channel-mls','channel-files'].map(src).join('\n');
 for(const stmt of sql.split(/;\s*(?=ALTER |CREATE |$)/).filter(x=>x.trim()))await store.run(stmt);
 const run=(...args)=>store.run(...args);
 for(const stmt of [
 "INSERT INTO users(uid) VALUES('a'),('b')",
 "INSERT INTO devices(id,uid,pub) VALUES('aa','a','x'),('bb','b','y')",
 "INSERT INTO handles VALUES('a','alice','aa'),('b','bob','bb')",
 "INSERT INTO servers VALUES('srv/aaaaaaaa-1111-1111-1111-aaaaaaaaaaaa','a',0)",
 "INSERT INTO guilds(id,title) VALUES('srv/aaaaaaaa-1111-1111-1111-aaaaaaaaaaaa','qa')",
 "INSERT INTO rooms(id,server,epoch) VALUES('srv/aaaaaaaa-1111-1111-1111-aaaaaaaaaaaa','srv/aaaaaaaa-1111-1111-1111-aaaaaaaaaaaa',1)",
 "INSERT INTO members VALUES('srv/aaaaaaaa-1111-1111-1111-aaaaaaaaaaaa','a','owner',1),('srv/aaaaaaaa-1111-1111-1111-aaaaaaaaaaaa','b','member',1)"])await run(stmt);
 const rights={listServers:true,manageRoles:true,manageMembers:true,manageChannels:true,deleteServers:true,suspendServers:true};
 const uid='srv/aaaaaaaa-1111-1111-1111-aaaaaaaaaaaa',notices=[];
 const call=(data,member,cmd='serverAdmin',flags=rights)=>administer(store,'admin',{cmd,uid,member,data},flags,(...n)=>notices.push(n));
 const payload=async operation=>({reason:'qa',requestId:crypto.randomUUID(),operation,version:(await call()).revision});
 const create=await payload({op:'createChannel',name:'new',topic:''});
 await assert.rejects(call(create,null,'serverAdmin',{listServers:true,manageRoles:true}));
 await call(create);
 await assert.rejects(call(create));
 const [general,ch]=(await call()).channels;
 assert.equal(ch.name,'new');
 const thread=(parent,op='createThread')=>({op,channel:parent.id,parent:parent.id,expectedName:parent.name,expectedTopic:parent.topic,expectedAccessRoleId:parent.accessRoleId,name:'discussion',topic:''});
 await call(await payload(thread(ch)));
 const child=(await call()).channels.find(c=>c.parentId===ch.id);
 assert.equal(child.name,'discussion');
 await assert.rejects(call(await payload(thread(child))));
 await call(await payload(thread(child,'deleteChannel')));
 assert.equal((await call()).channels.length,2);
 await call(await payload(thread(general)));
 const rootThread=(await call()).channels.find(c=>c.parentId===uid);
 assert.ok(rootThread);
 await assert.rejects(call(await payload(thread(general,'deleteChannel'))));
 await call(await payload(thread(rootThread,'deleteChannel')));
 const post=crypto.randomUUID();
 await run("INSERT INTO channel_keys VALUES('bb','b',1,'y','k',0)");
 await run("INSERT INTO channel_posts(room,seq,id,epoch,device,body,boxes,sig) VALUES(?,1,?,1,'bb','ciphertext','{}','s')",ch.id,post);
 await run("INSERT INTO channel_parts VALUES(?,?,0,0,'media',unixepoch()+60,1,9)",ch.id,post);
 const wipe=(server=uid,deleteMessages=true,version=null)=>moderate(store.db,'admin',{cmd:'messageDelete',uid:server,version,data:{target:post,channel:ch.id,reason:'abuse',requestId:crypto.randomUUID()}},{listServers:true,deleteMessages});
 await assert.rejects(wipe('srv/different'));
 await assert.rejects(wipe(uid,false));await assert.rejects(wipe(uid,true,5));
 assert.equal((await run('SELECT body FROM channel_posts'))[0].body,'ciphertext');
 await wipe();await assert.rejects(wipe());
 assert.equal((await run('SELECT body FROM channel_posts'))[0].body,'');
 assert.equal((await run('SELECT tag FROM team_cleanup'))[0].tag,'media');
 await run("DELETE FROM team_cleanup WHERE tag='media'");
 await run("DELETE FROM channel_posts WHERE room=?",ch.id);
 const list=async()=>(await moderate(store.db,'admin',{cmd:'servers'},rights)).servers[0].management;
 const toggle=async on=>moderate(store.db,'admin',{cmd:'serverEdit',uid,data:{requestId:crypto.randomUUID(),reason:'test',expected:await list(),change:{type:'suspension',suspended:on}}},rights);
 await toggle(true);
 assert.equal((await run('SELECT * FROM guild_active')).length,0);
 await assert.rejects(call());
 await toggle(false);
 assert.equal((await run('SELECT * FROM guild_active')).length,4);
 const role={id:crypto.randomUUID(),revision:0,name:'testrole',color:'#123456',position:2,hoist:true,permissions:{sendMessages:true}};
 await call(await payload({op:'saveRole',role}));
 assert.equal((await call()).roles[0].name,role.name);
 const m=await call(undefined,'b');
 const member={target:'b',expectedJoinedAt:m.joinedAt,expectedTimeoutUntil:0,expectedRoleIds:[],expectedBanAt:null};
 await call(await payload({op:'assignRoles',...member,roleIds:[role.id]}));
 assert.deepEqual((await call(undefined,'b')).roleIds,[role.id]);
 await call(await payload({op:'ban',...member,expectedRoleIds:[role.id]}));
 assert.ok((await call(undefined,'b')).banAt);
 await run("INSERT INTO channel_parts VALUES(?,'post',0,0,'attachment',unixepoch()+60,1,9)",ch.id);
 const job=await call(undefined,null,'serverDelete');
 await call({action:'start',version:job.revision,confirmation:uid,reason:'qa'},null,'serverDelete');
 assert.equal((await run('SELECT * FROM guilds')).length,0);
 assert.equal((await run('SELECT * FROM channel_parts')).length,0);
 assert.equal((await run("SELECT tag FROM team_cleanup"))[0].tag,'attachment');
 assert.ok(notices.length);
 console.log('server administration, stale revision, suspension, roles, ban, deletion and KV queue passed');
});
