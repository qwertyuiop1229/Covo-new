// DM and edit hints fetch the latest room state. Other events may carry deltas
// or change the directory, so they keep their position in the work queue.
function plainResync(event){
 return !!event&&event.resync===true&&typeof event.room==='string'&&event.after===undefined&&!event.row&&!event.change;
}
export function queueWatchRefresh(enqueue, refresh){
 let waiting;
 return rooms=>{
  const hints=[...rooms];
  const resyncRoom=hints.length&&hints.every(event=>plainResync(event)&&event.room===hints[0].room)?hints[0].room:undefined;
  if(resyncRoom!==undefined){
   if(waiting?.resyncRoom===resyncRoom)return;
   rooms=new Set([hints[0]]);
   waiting={rooms,resyncRoom};
  }else if(hints.every(room=>typeof room==='string'&&(room.startsWith('dm/')||room.startsWith('edit/')))){
   if(waiting&&waiting.resyncRoom===undefined){
    for(const room of rooms)waiting.rooms.add(room);
    return;
   }
   waiting={rooms};
  }else waiting=undefined;

  enqueue(()=>{
   if(waiting?.rooms===rooms)waiting=undefined;
   return refresh(rooms);
  });
 };
}
