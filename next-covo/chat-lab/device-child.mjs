import WebSocket from 'ws';
import {journal} from './journal.mjs';
let socket,log,ready=false,stop='',pending,ended=false;
const report=(state)=>process.send({state});
function deny(){
 if(ended)return;
 ended=true;ready=false;log.purge();report('blocked');
}
function summary(){
 if(!ready||ended)return;
 process.send({state:'ready',after:log.cursor(),posts:log.list('post').map(v=>v.id),seen:log.list('seen'),out:log.list('out').map(v=>v.id)});
}
process.on('message',msg=>{
 if(msg.connect){
  const {file,key,session,url,room,token}=msg.connect;
  const dest=new URL(url);
  if(dest.hostname!=='127.0.0.1'||dest.protocol!=='ws:')throw Error('local only');
  log=journal(file,Buffer.from(key,'base64'),session,room);
  dest.searchParams.set('after',log.cursor());
  socket=new WebSocket(dest,{headers:{Authorization:token},perMessageDeflate:false});
  socket.on('unexpected-response',(req,res)=>{
   res.resume();req.destroy();
   if(res.statusCode===403)deny();else report('offline');
  });
  socket.on('error',()=>{ready=false});
  socket.on('close',code=>{ready=false;if(code===1008)deny();else if(!ended)report('offline')});
  socket.on('message',raw=>{
   if(ended)return;
   const msg=JSON.parse(raw);
   if(msg.accessLost){deny();socket.terminate();return}
   if(pending)return;
   if(msg.error)return report(msg.error);
   if(!msg.events)return;
   if(msg.events.length&&stop==='before'){pending=true;report('before');return}
   const interrupt=msg.events.length&&stop==='during';
   log.apply(msg.events,interrupt);
   if(interrupt){pending=true;report('during');return}
   if(msg.events.length&&stop==='after'){pending=true;report('after');return}
   if(msg.more)return socket.send('next');
   if(!ready){
    ready=true;
    // A live session can retry receipts. Text needs explicit confirmation.
    for(const e of log.list('out'))if(e.kind==='read')socket.send(JSON.stringify(e));
   }
   summary();
  });
  return;
 }
 if(!ready||ended)return;
 if(msg.retry){
  const event=log.list('out').find(e=>e.id===msg.retry);
  if(event)socket.send(JSON.stringify(event));
  return;
 }
 if(msg.stop){stop=msg.stop;report('armed');return}
 if(msg.event){
  log.queue(msg.event);
  if(msg.hold)return report('held');
  socket.send(JSON.stringify(msg.event));
 }
});
