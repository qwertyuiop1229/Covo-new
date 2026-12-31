import {doc,FieldPath,getDocFromServer,getFirestore,runTransaction} from 'firebase/firestore';
import type {User} from 'firebase/auth';
import {openDeviceVaultStore} from '../src/crypto/deviceStore';
import {auth} from '../admission/auth-bridge';
import {cleanDeviceName,deviceLabel,sameDeviceName} from '../admission/device-name';
import type {Entry} from '../admission/approval';

type Directory=Entry&{retired?:string[];swap?:Entry;extras?:Record<string,Entry>};
type DeviceRow={id:string;name:string;created:number;current:boolean;primary:boolean};

export function labelDeviceRows(rows:DeviceRow[]){
 const names=rows.map(row=>({keys:{deviceId:row.id},deviceName:row.name}));
 return rows.map((row,index)=>({...row,label:deviceLabel(names[index],names)}));
}

function entries(primary?:Entry,linked?:Directory){
 return [primary,...(linked?.status==='approved'?[linked,...Object.values(linked.extras??{})].filter(row=>!linked.retired?.includes(row.keys.deviceId)):[])].filter((row):row is Entry=>row?.status==='approved');
}

export async function loadDeviceDirectory(user:User){
 const app=auth.app,db=getFirestore(app);
 const [vault,first,second]=await Promise.all([
  openDeviceVaultStore(app.options.projectId+'-(default)').read(user.uid),
  getDocFromServer(doc(db,'applications',user.uid)),
  getDocFromServer(doc(db,'secondDevice',user.uid)),
 ]);
 if(auth.currentUser!==user)throw Error('changed');
 const primary=first.data() as Entry|undefined,linked=second.data() as Directory|undefined;
 return labelDeviceRows(entries(primary,linked).map(row=>({
  id:row.keys.deviceId,name:cleanDeviceName(row.deviceName),created:row.created.toMillis(),
  current:row.keys.deviceId===vault?.publicKeys.deviceId,primary:row.keys.deviceId===primary?.keys.deviceId,
 })));
}

export function deviceNameForSave(id:string,draft:string){
 return cleanDeviceName(draft)||deviceLabel({keys:{deviceId:id}});
}

export async function saveDeviceName(user:User,id:string,draft:string){
 const name=deviceNameForSave(id,draft);
 const db=getFirestore(auth.app);
 const first=doc(db,'applications',user.uid),second=doc(db,'secondDevice',user.uid);
 await runTransaction(db,async tx=>{
  const primary=(await tx.get(first)).data() as Entry|undefined;
  const linked=(await tx.get(second)).data() as Directory|undefined;
  const all=entries(primary,linked);
  if(auth.currentUser!==user||!all.some(row=>row.keys.deviceId===id))throw Error('changed');
  const pending=linked?.status==='approved'?linked.swap:linked;
  const reserved=pending?.status==='pending'&&Date.now()-pending.created.toMillis()<600000
   ?[...all,pending]:all;
  if(reserved.some(row=>row.keys.deviceId!==id&&sameDeviceName(deviceLabel(row),name)))throw Error('duplicate');
  if(primary?.keys.deviceId===id)tx.update(first,{deviceName:name});
  else if(linked?.keys.deviceId===id)tx.update(second,{deviceName:name});
  else{
   const slot=Object.keys(linked?.extras??{}).find(key=>linked?.extras?.[key].keys.deviceId===id);
   if(!slot)throw Error('changed');
   tx.update(second,new FieldPath('extras',slot,'deviceName'),name);
  }
 });
 return name;
}
