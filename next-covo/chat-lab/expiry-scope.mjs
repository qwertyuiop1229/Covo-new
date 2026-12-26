// Opt-in only, separate from earlier wire formats.
export const expiring=room=>['expiry/','dm/multi/expiry/','dm/expiry/'].some(p=>room.startsWith(p)&&room.length>p.length);
