import {createContext,useEffect,useState,type ReactNode} from 'react';
import {listChatDraftRooms,nextChatDraftNamespace,observeChatDrafts} from '../utils/localChatState';

export const ChatDraftRooms = createContext<ReadonlySet<string> | undefined>(undefined);

export function ChatDraftRoomsProvider({uid,children}:{uid:string;children:ReactNode}) {
 const [rooms,setRooms]=useState<ReadonlySet<string>>();
 useEffect(()=>{
  let version=0,active=true;
  const refresh=()=>{
   const ticket=++version;
   void listChatDraftRooms(nextChatDraftNamespace,uid).then(next=>{
    if(active&&ticket===version)setRooms(next);
   }).catch(()=>{if(active&&ticket===version)setRooms(undefined)});
  };
  const stop=observeChatDrafts(nextChatDraftNamespace,uid,refresh);
  refresh();
  return ()=>{active=false;stop()};
 },[uid]);
 return <ChatDraftRooms.Provider value={rooms}>{children}</ChatDraftRooms.Provider>;
}
