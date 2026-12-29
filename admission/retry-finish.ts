// Only idempotent, already confirmed operations. Never replay an approval or a post.
export async function retryFinish<T>(active:()=>boolean,send:()=>Promise<T>){
 const deadline=Date.now()+120000;
 for(const delay of [0,600,1800,4500]){
  if(delay)await new Promise<void>(resolve=>{
   const done=()=>{clearTimeout(timer);window.removeEventListener('online',done);resolve()};
   const timer=setTimeout(done,navigator.onLine?delay:Math.max(1,deadline-Date.now()));
   window.addEventListener('online',done,{once:true});
  });
  if(!active()||Date.now()>=deadline)break;
  try{return await send()}catch(error:any){
   if(!['TypeError','TimeoutError'].includes(error?.name)&&error?.message!=='temporary'&&error?.code!=='auth/network-request-failed')throw error;
  }
 }
 throw Error('timeout');
}
