const kinds=['avatar','banner','serverIcon','emoji','sticker','attachment'];
const pageSize=30;
const imageMeta=sql=>`SELECT a,b,version, length(payload)*3/4-(substr(payload,-1)='=')-(substr(payload,-2,1)='=') bytes FROM (${sql})`;

export async function inspectStorage(db,{op,kind='all',cursor}={},flags={}){
 if(op!=='list')throw Error('access');
 const categories=kind==='all'?kinds:kinds.filter(value=>value===kind);
 if(!categories.length)throw Error('invalid');

 let start=cursor===undefined?[categories[0],'','',-1]:JSON.parse(cursor);
 if(Array.isArray(start)&&start.length===3&&kind==='all')start=['attachment',...start];
 if(!Array.isArray(start)||start.length!==4||!categories.includes(start[0])||
    !start.slice(1,3).every(value=>typeof value==='string'&&value.length<=128)||!Number.isSafeInteger(start[3]))throw Error('invalid');

 const query=(sql,args)=>db.prepare(sql).bind(...args).all();
 const rows=[];
 for(const category of categories.slice(categories.indexOf(start[0]))){
  const limit=pageSize+1-rows.length;
  const [a,b,slot]=category===start[0]?start.slice(1):['','',-1];
  let page;
  if(category==='attachment'){
   page=await query(`SELECT room a,post b,slot,NULLIF(MIN(expires),${Number.MAX_SAFE_INTEGER})*1000 expiresAt,
    CASE WHEN MIN(bytes)>0 THEN sum(bytes) ELSE NULL END bytes
    FROM channel_parts WHERE (room,post,slot)>(?,?,?) AND expires>unixepoch()
    GROUP BY room,post,slot HAVING min(ready)=1 ORDER BY room,post,slot LIMIT ?`,[a,b,slot,limit]);
  }else if(category==='avatar'||category==='banner'){
   const image="json_extract(profile,'$."+category+"Url')";
   page=await query(imageMeta(`SELECT uid a,'' b,version,substr(${image},instr(${image},',')+1) payload
    FROM next_profiles WHERE uid>? AND ${image} LIKE 'data:image/%;base64,%' ORDER BY uid LIMIT ?`),[a,limit]);
  }else if(category==='serverIcon'){
   page=await query(imageMeta(`SELECT g.id a,'' b,g.rev version,substr(g.icon,instr(g.icon,',')+1) payload FROM guilds g JOIN servers s ON s.id=g.id
    WHERE g.id>? AND s.closed=0 AND g.icon LIKE 'data:image/%;base64,%' ORDER BY g.id LIMIT ?`),[a,limit]);
  }else{
   page=await query(imageMeta(`SELECT room a,slot b,id version,art payload FROM server_art WHERE (room,slot)>(?,?) AND slot LIKE ?
    ORDER BY room,slot LIMIT ?`),[a,b,category==='emoji'?'e%':'s%',limit]);
  }
  rows.push(...page.results.map(row=>({...row,b:row.b??'',slot:row.slot??-1,kind:category})));
  if(rows.length>pageSize)break;
 }
 const entries=await Promise.all(rows.slice(0,pageSize).map(async ({kind,a,b,slot,bytes,expiresAt,version})=>{
  const id=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([kind,a,b,slot])));
  const open=kind!=='attachment'&&!!flags.openStorage;
  const remove=!!flags.deleteStorage&&(kind!=='attachment'||!!flags.deleteMessages&&slot===0);
  return {id:Array.from(new Uint8Array(id,0,12),value=>value.toString(16).padStart(2,'0')).join(''),kind,
   ...(open||remove?{actions:{reference:JSON.stringify([kind,a,b,version??expiresAt??0]),open,remove}}:{}),
   bytes,
   expiresAt:expiresAt??null,storedAt:null,format:kind==='attachment'?'unknown':'image'};
 }));
 const last=rows[pageSize-1];
 return {entries,next:rows.length>pageSize?JSON.stringify([last.kind,last.a,last.b,last.slot]):null,observedAt:Date.now()};
}
