// A provider subject identifies the same Google account across Firebase projects.
const googleSubject=user=>user?.disabled===true?undefined:user?.providerUserInfo?.find(row=>row.providerId==='google.com')?.rawId;
export function matchLegacyAccounts(legacy,current){
 const candidates=new Map(),counts=new Map(),matches=new Map();
 for(const user of current){
  const subject=googleSubject(user);
  if(!subject||!user.localId)continue;
  const group=candidates.get(subject)??[];
  group.push(user.localId);candidates.set(subject,group);
 }
 for(const user of legacy){
  const subject=googleSubject(user);
  if(subject)counts.set(subject,(counts.get(subject)??0)+1);
 }
 for(const user of legacy){
  const subject=googleSubject(user),targets=candidates.get(subject);
  if(user.localId&&counts.get(subject)===1&&targets?.length===1)matches.set(user.localId,targets[0]);
 }
 return matches;
}
