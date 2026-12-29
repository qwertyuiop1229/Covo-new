export async function artwork(run,p,me){
 const {uid,device,pub,room,epoch}=me;
 const denied={error:'membership'};
 if(p.epoch!==epoch)return denied;
 const args=[room,uid,device,pub,epoch];
 const member='SELECT 1 FROM channel_roster WHERE room=? AND uid=? AND device=? AND pub=? AND epoch=?';
 // A limited channel's message moderator has no server artwork privileges.
 const child=room.startsWith('chn/');
 const scope=child?'(SELECT server FROM team_channels WHERE id=?)':'?';
 const manage=member+" AND EXISTS(SELECT 1 FROM art_rights r WHERE r.uid=channel_roster.uid AND r.room=coalesce((SELECT server FROM team_channels WHERE id=channel_roster.room),channel_roster.room) AND (r.rights & "+(p.action==='create'?1:2)+")<>0)";
 const fields='slot,id,name,author,description,emoji';
 if(p.action==='list')return {items:await run('SELECT '+fields+' FROM server_art WHERE room='+scope+' AND EXISTS('+member+')',room,...args)};
 const valid=x=>x&&/^[es]([0-9]|[1-4][0-9])$/.test(x.slot)&&/^[a-f0-9]{32}$/.test(x.id)&&typeof x.slot==='string'&&typeof x.id==='string';
 if(p.action==='get'&&valid(p)){
  const [item]=await run('SELECT mime,art FROM server_art WHERE room='+scope+' AND slot=? AND id=? AND EXISTS('+member+')',room,p.slot,p.id,...args);
  return {item};
 }

 const details=x=>valid(x)&&typeof x.name==='string'&&typeof x.description==='string'&&typeof x.emoji==='string'&&[...x.description].length<=100&&x.emoji.length<=32&&
  (x.slot[0]==='e'?/^[a-zA-Z0-9_]{2,32}$/.test(x.name):[...x.name].length>=2&&[...x.name].length<=30&&/\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3/u.test(x.emoji));
 if(p.action==='create'){
  const items=p.items;
  if(!Array.isArray(items)||!items.length||items.length>2)return denied;
  for(const x of items){
   if(!details(x)||typeof x.art!=='string'||x.art.length>87384||!['image/webp','image/png'].includes(x.mime))return denied;
   const b=atob(x.art);
   if(b.length>(x.slot[0]==='e'?24576:65536)||!(x.mime==='image/webp'?b.startsWith('RIFF')&&b.slice(8,12)==='WEBP':x.slot[0]==='s'&&b.startsWith('\x89PNG\r\n\x1a\n')))return denied;
  }
  const rows=await run(`INSERT INTO server_art SELECT ${scope},value->>'$.slot',value->>'$.id',?,value->>'$.name',value->>'$.emoji',value->>'$.description',value->>'$.mime',value->>'$.art' FROM json_each(?) WHERE EXISTS(${manage}) RETURNING ${fields}`,room,uid,JSON.stringify(items),...args);
  return rows.length===items.length?{items:rows}:denied;
 }
 const x=p.item;
 if(!valid(x))return denied;
 const end=' WHERE room='+scope+' AND slot=? AND id=? AND EXISTS('+manage+') RETURNING id';
 const tail=[room,x.slot,x.id,...args];
 if(p.action==='remove')return (await run('DELETE FROM server_art'+end,...tail)).length?{ok:true}:denied;
 if(p.action==='edit'&&details(x))return (await run('UPDATE server_art SET name=?,emoji=?,description=?'+end,x.name,x.emoji,x.description,...tail)).length?{ok:true}:denied;
 return denied;
}
