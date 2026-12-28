// Keep small rooms responsive. A very busy room already has frequent
// authenticated requests; carry the typing indication on those instead.
export function busy(s,now){
 return s?.roster?.length>=60&&s.burst>=3&&now-s.lastArrival<3000;
}
export function arrival(s,now){
 s.burst=now-s.lastArrival<3000?s.burst+1:1;
 s.lastArrival=now;
}
export function receiptInterval(s,now){
 return busy(s,now)?120000:s.roster.length<=4?3500:Math.min(60000,s.roster.length*1000);
}
export function draftSignal(s,room,now){
 if(!s||room!==s.room||!busy(s,now))return false;
 s.typingUntil=now+3500;
 return true;
}
export function carry(s,fields,now){
 if(!s||!s.typingUntil||s.room!==fields.room)return fields;
 if(fields.cmd==='publish'){s.typingUntil=0;return fields}
 if(!['history','seen','like'].includes(fields.cmd)||s.typingUntil<=now)return fields;
 s.typingUntil=0;
 return {...fields,typing:true};
}

export function typingFallback(s,room,until){
 return !!s&&s.room===room&&s.typingUntil===until;
}

// Reserve the second visible name for in-flight or piggybacked signals.
// During a burst avoid a standalone request if a peer is already typing.
// Only account IDs from the server signal are used, never draft text.
export function observeTyping(s,room,uid,now){
 if(!s||room!==s.room||!uid||s.roster?.length<60)return;
 s.typists??=new Map();
 for(const [id,end] of s.typists)if(end<=now)s.typists.delete(id);
 s.typists.set(uid,now+6000);
}
export function fullIndicator(s,now){
 if(!busy(s,now)||!s.typists)return false;
 for(const end of s.typists.values())if(end>now)return true;
 return false;
}

export function receiptOffset(s,rank,previous,size,secondary,now){
 if(previous>=0&&rank>=0&&s.roster.length>=60){
  const offset=(rank-previous-1+size)%size;
  return offset*(busy(s,now)?1600:400);
 }
 return secondary?500+Math.max(0,rank)*350:0;
}
