import assert from 'node:assert/strict';
import {requiresRecentControl} from '../control-access.mjs';
import {reviewerIdentity} from '../../admission/gate.ts';

const allow={active:{booleanValue:true}};
const checks=[
 ['rights',undefined,false],['accounts',undefined,false],['diagnostics',{op:'list'},false],
 ['diagnostics',{op:'export'},true],['diagnostics',{op:'export',mode:'copy'},false],['diagnostics',{op:'status'},true],['restrict',undefined,true],
 ['limit',undefined,true],['grants',undefined,false],['grants',{active:true},true],
 ['reports',{op:'list'},false],['reports',{op:'open'},true],['operations',{op:'save'},true],
 ['operations',{op:'read'},false],['operations',{op:'tester'},false],['serverAdmin',undefined,false],['serverAdmin',{operation:{op:'edit'}},true],
 ['serverDelete',undefined,false],['serverDelete',{},true],['unknown',undefined,true],
];
const authTime=Math.floor(Date.now()/1000);
const token=time=>'fixture.'+Buffer.from(JSON.stringify({sub:'reviewer',auth_time:time})).toString('base64url')+'.fixture';
const transport=globalThis.fetch;
let allowed=true, permissions=true;
globalThis.fetch=async()=>allowed?Response.json({fields:allow}):new Response(null,{status:403});
try{
 for(const [cmd,data,needsRecent] of checks){
  assert.equal(requiresRecentControl({cmd,data}),needsRecent);
  const invoke=(time)=>reviewerIdentity(token(time),cmd,data?.op,async()=>{
   if(!permissions)throw Error('access');
   return {ok:true};
  },needsRecent);
  await invoke(authTime);
  if(needsRecent)await assert.rejects(invoke(authTime-360),/reauth/);
  else await invoke(authTime-360);
  permissions=false;
  await assert.rejects(invoke(authTime),/access/);
  permissions=true;
  allowed=false;
  await assert.rejects(invoke(authTime),/access/);
  allowed=true;
 }
 console.log('Read, mutation, stale authentication and permission gates passed');
}finally{globalThis.fetch=transport}
