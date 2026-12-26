import {watchReports} from '../../src/security/autoDiagnostics';
import {startDiagnostics,clearDiagnostics} from '../../src/security/diagnostics';
import type {DiagnosticSubmission} from '../../src/security/diagnosticSchema';
let send:((op:string,data:object,signal?:AbortSignal)=>Promise<any>)|undefined;
let stop:(()=>void)|undefined;
export function bindNext(action:typeof send,uid?:string){
 stop?.();stop=undefined;send=action;
 clearDiagnostics();
 if(action&&uid){startDiagnostics();stop=watchReports(uid,submitNextReport)}
 return ()=>{if(action===send)bindNext(undefined)};
}
export async function submitNextReport(data:DiagnosticSubmission,signal:AbortSignal){
 signal.throwIfAborted();
 if(!send)throw Error('login');
 const result=await send('diagnostic',data,signal);
 signal.throwIfAborted();
 if(result?.ok!==true||!Number.isFinite(result.expires)||result.expires<=Date.now())throw Error('diagnostic response');
 return result.expires;
}

export async function sendPush(data:object){
 if(!send)throw Error('login');
 return send('push',data);
}

export async function nextAction(op:string,data:object){
 if(!send)throw Error('login');
 return send(op,data);
}

export async function joinServerViaInvite(_uid:string,code:string){
 const result=await nextAction('joinInvite',{code});
 if(!result.room)throw Error('invite');
 return result.room as string;
}

export async function fetchInvitePreview(code:string){
 const result=await nextAction('previewSharedInvite',{code});
 if(!result.preview)return null;
 const p=result.preview;
 return {...p,code,serverShortName:Array.from(String(p.serverName)).slice(0,2).join(''),createdBy:'',usedCount:0};
}
export async function fetchGuildAudit(room:string){
 const result=await nextAction('guildAudit',{room});
 if(!Array.isArray(result.rows))throw Error('audit');
 return result.rows;
}
