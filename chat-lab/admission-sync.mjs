// Retry only on an authorized operations read/save. Late acknowledgements cannot clear a newer toggle.
export async function syncAdmission(db,service,pending){
 if(pending===undefined)pending=await db.prepare('SELECT a.revision,a.paused,o.config FROM next_admission a JOIN next_ops o USING(id) WHERE a.id=1').first();
 if(!pending)return;
 if(!service)throw Error('offline');
 const {revision,paused,config}=pending;
 const policy=config?JSON.parse(config):null;
 const scope=paused&&['only','except'].includes(policy?.maintenanceAudience)?{audience:policy.maintenanceAudience,accounts:policy.maintenanceUsers??policy.testers}:undefined;
 const r=await service.fetch('https://auth.internal/admission',{method:'POST',body:JSON.stringify({revision,paused:!!paused,until:paused>1?paused:null,scope}),signal:AbortSignal.timeout(5500)})
  .catch(()=>{throw Error('offline')});
 if(!r.ok)throw Error('offline');
 await db.prepare('DELETE FROM next_admission WHERE id=1 AND revision=?').bind(revision).run();
}
