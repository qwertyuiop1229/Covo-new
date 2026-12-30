import {inspectStorage} from './storage-inspection.mjs';
import {audit} from './authority.mjs';
import {diagnosticTransportReport,parseDiagnosticSubmission,DIAGNOSTIC_MAX_BYTES,DIAGNOSTIC_RETENTION_MS} from '../src/security/diagnosticSchema.ts';
import {summarizeDiagnostics} from '../src/types/platformDiagnostics.ts';
const reportDay=24*60*60*1000;
const reportsPerDay=288;
function visibleReport(value){
 const report=JSON.parse(value);
 return diagnosticTransportReport(report,report.sharedErrors===true);
}
export async function report(db,uid,value){
 const x=parseDiagnosticSubmission(value);
 if(!x)throw Error('invalid');
 if(new TextEncoder().encode(JSON.stringify(x.report)).length>DIAGNOSTIC_MAX_BYTES)throw Error('invalid');
 const data=JSON.stringify(x.includeErrors===true&&!x.automatic
  ?{...diagnosticTransportReport(x.report,true),sharedErrors:true}:diagnosticTransportReport(x.report));
 const q=(sql,...a)=>db.prepare(sql).bind(...a);
 const now=Date.now(),expires=now+DIAGNOSTIC_RETENTION_MS;
 const [,lookup]=await db.batch([
  q('INSERT OR IGNORE INTO next_reports(uid,id,expires,report) SELECT ?,?,?,? WHERE (SELECT COUNT(*) FROM next_reports WHERE uid=? AND expires>?)<?',
   uid,x.id,expires,data,uid,expires-reportDay,reportsPerDay),
  q('SELECT expires FROM next_reports WHERE uid=? AND id=? AND expires>?',uid,x.id,now),
 ]);
 const row=lookup.results[0];
 if(!row)throw Error('diagnostic-limit');
 return {ok:true,expires:row.expires};
}
export async function pruneDiagnostics(db,now=Date.now()){
 for(let batch=0;batch<5;batch++){
  const result=await db.prepare('DELETE FROM next_reports WHERE (uid,id) IN (SELECT uid,id FROM next_reports WHERE expires<=? ORDER BY expires LIMIT 100)').bind(now).run();
  if(result.meta.changes<100)return;
 }
}
// No polling. Only a stopped account needs the expiry check.
export async function revoke(db,s){
 const row=await db.prepare(`UPDATE users SET cutoff=unixepoch() WHERE uid=? AND disabled=0 AND cutoff<?
  AND ? BETWEEN unixepoch()-299 AND unixepoch()+5 AND EXISTS(SELECT 1 FROM devices WHERE uid=? AND id=? AND pub=? AND revoked=0)
  RETURNING cutoff`).bind(s.uid,s.at,s.at,s.uid,s.device,s.pub).first();
 if(!row)throw Error('access');
 return row.cutoff;
}
export async function blocked(db,uid,at=Number.MAX_SAFE_INTEGER,resume){
 const q=(sql,...args)=>db.prepare(sql).bind(...args);
 const row=await q(resume?'SELECT u.disabled,u.cutoff,p.cutoff pending FROM users u LEFT JOIN next_session_pending p USING(uid) WHERE u.uid=? AND (u.disabled<>0 OR u.cutoff>=? OR p.cutoff IS NOT NULL)':'SELECT disabled,cutoff FROM users WHERE uid=? AND (disabled<>0 OR cutoff>=?)',uid,at).first();
 if(!row)return false;
 if(row.pending)resume(row.pending);
 if(!row.disabled&&row.cutoff<at)return false;
 if(row.cutoff>=at||row.disabled!==2)return true;
 const due=await q('SELECT revision FROM next_account_expiry WHERE uid=? AND until<=unixepoch()',uid).first();
 if(!due)return true;
 const guard='uid=? AND revision=?';
 await db.batch([
  q('UPDATE users SET disabled=0 WHERE uid=? AND disabled=2 AND EXISTS(SELECT 1 FROM next_restrictions JOIN next_account_expiry USING(uid,revision) WHERE '+guard+' AND until<=unixepoch())',uid,uid,due.revision),
  q('UPDATE next_restrictions SET revision=revision+1,changed=unixepoch() WHERE '+guard+' AND changes()=1',uid,due.revision),
  q('DELETE FROM next_account_expiry WHERE '+guard+' AND changes()=1',uid,due.revision)
 ]);
 return !!await q('SELECT 1 FROM users WHERE uid=? AND (disabled<>0 OR cutoff>=?)',uid,at).first();
}
export async function control(db,actor,p,disconnect){
 const q=(sql,...a)=>db.prepare(sql).bind(...a);
 const accessLog=()=>audit(db,actor,p.uid,'accountAccessChanged',{operation:'restrict',mode:p.cmd==='limit'?(p.hours?'制限':'解除'):p.banned?(p.hours?'一時停止':'無期限停止'):'利用可能',hours:p.hours??0,feature:p.cmd==='limit'?p.feature:null});
 const guard=()=>q('INSERT INTO policy(id,rev) SELECT 1,0 WHERE (SELECT revision FROM next_grants WHERE uid=?) IS NOT ?',actor,p.version??null);
 if(p.cmd==='storage')return inspectStorage(db,p.data);
 if(p.cmd==='people'){
  const {prefix,scope}=p.data;
  if(typeof prefix!=='string'||!/^@?[a-zA-Z0-9_-]{1,128}$/.test(prefix))throw Error('invalid');
  const handle=prefix.replace(/^@/,'').toLowerCase();
  const {results}=await q(`SELECT uid,name FROM (
    SELECT * FROM (SELECT uid,name FROM handles WHERE name>=? AND name<? ORDER BY name LIMIT 9)
    UNION SELECT * FROM (SELECT uid,name FROM handles WHERE uid>=? AND uid<? ORDER BY uid LIMIT 9)
   ) WHERE uid<>? ORDER BY uid=? DESC,name=? DESC,name LIMIT 8`,
    handle,handle+'~',prefix,prefix.startsWith('@')?prefix:prefix+'~',scope==='accounts'?actor:'',prefix,handle).all();
  return results;
 }
 if(p.cmd==='accounts'){
  const limit=p.boundedPage===true&&Number.isInteger(p.pageSize)?Math.min(30,Math.max(1,p.pageSize)):30;
  const byName=typeof p.uid==='string'&&p.uid.startsWith('@');
  const condition=byName?'h.name=?':p.uid?'h.uid=?':'h.name>?';
  const {results}=await q(`SELECT u.uid,h.name,json_extract(pr.profile,'$.displayName') displayName,
   json_extract(pr.profile,'$.avatarUrl') avatarUrl,u.disabled,coalesce(x.revision,0) revision,
   (SELECT until FROM next_account_expiry WHERE uid=u.uid AND revision=x.revision) until,
   (SELECT json_group_object(feature,until) FROM next_limits WHERE uid=u.uid AND until>unixepoch()) limits
   FROM handles h JOIN users u ON u.uid=h.uid LEFT JOIN next_profiles pr ON pr.uid=h.uid
   LEFT JOIN next_restrictions x ON x.uid=u.uid WHERE u.uid<>? AND ${condition} ORDER BY h.name LIMIT ?`,
   actor,byName?p.uid.slice(1).toLowerCase():p.uid||p.after||'',limit+1).all();
  // Avatars are inline base64. Keep the name cursor on the last delivered row.
  if(!p.uid&&p.boundedPage===true){
   let bytes=2;
   const encoder=new TextEncoder();
   for(let i=0;i<results.length;i++){
    const size=encoder.encode(JSON.stringify(results[i])).length+1;
    if(i===limit||(i>0&&bytes+size>256*1024-48)){
     results.length=i;
     results[i-1].hasNext=true;
     results[i-1].nextSize=Math.min(30,Math.max(i,Math.floor(256*1024*i/bytes)));
     break;
    }
    bytes+=size;
   }
  }else if(results.length===31){results.pop();results[29].hasNext=true}
  return results;
 }
 if(p.cmd==='limit'){
  const {uid,feature,hours,revision}=p;
  if(uid===actor||!Number.isInteger(hours)||hours<0||hours>720||!Number.isSafeInteger(revision)||!['friend','invite','send','attachment'].includes(feature))throw Error('invalid');
  await db.batch([guard(),accessLog(),
   q("INSERT INTO policy(id,rev) SELECT 1,0 WHERE NOT EXISTS(SELECT 1 FROM handles h LEFT JOIN next_restrictions x ON x.uid=h.uid WHERE h.uid=? AND coalesce(x.revision,0)=?)",uid,revision),
   q("INSERT OR REPLACE INTO next_restrictions VALUES(?,?,?,unixepoch())",uid,revision+1,actor),
   q("UPDATE next_account_expiry SET revision=? WHERE uid=? AND revision=?",revision+1,uid,revision),
   hours?q("INSERT OR REPLACE INTO next_limits VALUES(?,?,unixepoch()+?)",uid,feature,hours*3600):q("DELETE FROM next_limits WHERE uid=? AND feature=?",uid,feature)
  ]);
  return {ok:true};
 }
 if(p.cmd==='restrict'&&p.uid!==actor&&Number.isSafeInteger(p.revision)&&typeof p.banned==='boolean'){
  const hours=p.hours??0;
  if(!Number.isInteger(hours)||hours<0||hours>720||hours&&!p.banned)throw Error('invalid');
  await db.batch([guard(),accessLog(),q('UPDATE users SET disabled=? WHERE uid=? AND disabled IN (0,2) AND coalesce((SELECT revision FROM next_restrictions WHERE uid=?),0)=?',p.banned?2:0,p.uid,p.uid,p.revision),
   q('INSERT INTO policy(id,rev) SELECT 1,0 WHERE changes()<>1'),
   q('INSERT OR REPLACE INTO next_restrictions VALUES(?,?,?,unixepoch())',p.uid,p.revision+1,actor),
   hours?q("INSERT OR REPLACE INTO next_account_expiry VALUES(?,?,unixepoch()+?)",p.uid,p.revision+1,hours*3600):q("DELETE FROM next_account_expiry WHERE uid=?",p.uid)]);
  if(p.banned)await disconnect(p.uid);
  return {ok:true};
 }
 if(p.cmd!=='diagnostics')throw Error('access');
 const {op,filters={},after,target,expected,status}=p.data;
 const asOf=Date.now();
 if((op==='delete'||op==='status')&&p.data.targets){
  const {targets}=p.data;
  if(!Array.isArray(targets)||!targets.length||targets.length>30||!targets.every(t=>t&&typeof t.uid==='string'&&t.uid.length<=128&&typeof t.id==='string'&&t.id.length<=64&&Number.isSafeInteger(t.expiresAt)&&['new','reviewed'].includes(t.expected))||op==='status'&&status!=='reviewed')throw Error('invalid');
  const remove=op==='delete';
  const {results}=await q(`UPDATE next_reports SET status=?,report=CASE WHEN ? THEN '{}' ELSE report END
   WHERE (uid,id,expires,status) IN (SELECT value->>'$.uid',value->>'$.id',value->>'$.expiresAt',value->>'$.expected' FROM json_each(?))
   AND expires>? AND status IN ('new','reviewed') AND (SELECT revision FROM next_grants WHERE uid=?) IS ? RETURNING id`,
   remove?'deleted':'reviewed',remove?1:0,JSON.stringify(targets),asOf,actor,p.version??null).all();
  return {changed:results.length};
 }
 if(op==='delete'){
  if(!target||typeof target.uid!=='string'||typeof target.id!=='string'||!Number.isSafeInteger(target.expiresAt))throw Error('invalid');
  const row=await q("UPDATE next_reports SET status='deleted',report='{}' WHERE uid=? AND id=? AND expires=? AND expires>? AND status IN ('new','reviewed') AND (SELECT revision FROM next_grants WHERE uid=?) IS ? RETURNING id",
   target.uid,target.id,target.expiresAt,asOf,actor,p.version??null).first();
  if(!row)throw Error('diagnostic-changed');
  return {ok:true};
 }
 if(op==='status'&&['new','reviewed'].includes(status)){
  const row=await q('UPDATE next_reports SET status=? WHERE uid=? AND id=? AND expires=? AND expires>? AND status=? AND (SELECT revision FROM next_grants WHERE uid=?) IS ? RETURNING id',status,target.uid,target.id,target.expiresAt,asOf,expected,actor,p.version??null).first();
  if(!row)throw Error('diagnostic-changed');
  return {ok:true};
 }
 if(op==='export'){
  const targets=p.data.targets;
  if(!Array.isArray(targets)||!targets.length||targets.length>30)throw Error('invalid');
  const {results}=await q(`SELECT uid,expires expiresAt,status,report FROM next_reports
   WHERE expires>? AND status IN ('new','reviewed') AND (uid,id,expires) IN (SELECT value->>'$.uid',value->>'$.id',value->>'$.expiresAt' FROM json_each(?))`,asOf,JSON.stringify(targets)).all();
  return {asOf,entries:results.map(x=>({...x,report:visibleReport(x.report)}))};
 }
 if(op==='versions'){
  const {results}=await q("SELECT DISTINCT json_extract(report,'$.appVersion') version FROM next_reports WHERE expires>? AND status IN ('new','reviewed') ORDER BY version DESC LIMIT 100",asOf).all();
  return results.map(r=>r.version);
 }
 if(op!=='list')throw Error('access');
 const args=[asOf],where=['expires>?',"status IN ('new','reviewed')"];
 if(after){where.push('(expires,uid,id)<(?,?,?)');args.push(after.expiresAt,after.uid,after.id)}
 for(const [key,column] of Object.entries({uid:'uid',status:'status',version:"json_extract(report,'$.appVersion')"})){
  if(filters[key]){where.push(column+'=?');args.push(filters[key])}
 }
 if(filters.source||filters.code){
  const parts=[];
  for(const k of ['source','code'])if(filters[k]){parts.push("value->>'$."+k+"'=?");args.push(filters[k])}
  where.push("EXISTS(SELECT 1 FROM json_each(report,'$.errors') WHERE "+parts.join(' AND ')+")");
 }
 const {results}=await q('SELECT uid,id,expires expiresAt,report,status FROM next_reports WHERE '+where.join(' AND ')+' ORDER BY expires DESC,uid DESC,id DESC LIMIT 31',...args).all();
 const entries=results.slice(0,30).map(r=>({...r,report:visibleReport(r.report)}));
 const last=entries.at(-1);
 return {entries,asOf,versions:summarizeDiagnostics(entries,filters.source),next:results.length>30?{uid:last.uid,id:last.id,expiresAt:last.expiresAt}:null};
}
