// DM and edit hints fetch the latest room state. Other events may carry deltas
// or change the directory, so they keep their position in the work queue.
export function queueWatchRefresh(enqueue, refresh){
 let waiting;
 return rooms=>{
  if([...rooms].every(room=>typeof room==='string'&&(room.startsWith('dm/')||room.startsWith('edit/')))){
   if(waiting){
    for(const room of rooms)waiting.add(room);
    return;
   }
   waiting=rooms;
  }else waiting=undefined;

  enqueue(()=>{
   if(waiting===rooms)waiting=undefined;
   return refresh(rooms);
  });
 };
}
