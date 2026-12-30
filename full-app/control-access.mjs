// Treat commands outside the explicit read cases as sensitive.
/** @param {{cmd:string,data?:{op?:string,mode?:string}}} request */
export function requiresRecentControl({cmd,data}){
 switch(cmd){
  case 'storage':
   return data?.op==='delete';
  case 'people': case 'rights': case 'accounts': case 'audit': case 'servers':
   return false;
  case 'diagnostics':
   return data!=null&&data.op!=='list'&&data.op!=='versions'&&!(data.op==='export'&&data.mode==='copy');
  case 'reports':
   return data?.op!=='list';
  case 'operations':
   return data?.op!=='read'&&data?.op!=='tester';
  case 'grants': case 'serverAdmin': case 'serverDelete':
   return data!=null;
  default:
   return true;
 }
}
