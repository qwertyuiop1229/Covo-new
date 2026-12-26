// A single trailing fetch, only when at least one change arrived.
// Leave capacity for authorization, reconnects and moderation.
export function channelWindow(devices){
 return devices<=4?0:Math.min(750,Math.ceil(devices*750/60));
}
export function changes(run,fetch,clock=()=>performance.now()){
 let timer=null,until=0,generation=0;
 function reset(){
  generation++;clearTimeout(timer);timer=null;until=0;
 }
 function marked(devices){
  reset();until=clock()+channelWindow(devices);
 }
 function changed(){
  if(timer!==null)return;
  const wait=until-clock();
  if(wait<=0)return fetch();
  const ticket=generation;
  timer=setTimeout(()=>{timer=null;void run(()=>ticket===generation?fetch():undefined)},wait);
 }
 return {changed,marked,reset};
}
