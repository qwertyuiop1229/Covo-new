import {useCallback,useEffect,useReducer,useRef} from 'react';
import {covoReducer,INITIAL_STATE,type CovoAction,type CovoState} from '../../src/state/covoReducer';
import {loadDeviceDisplayPreferences,saveDeviceDisplayPreferences} from '../../src/utils/deviceDisplayPreferences';
import {hydrate,server,type Connection} from './directory';
const unused=async()=>{throw Error('Unavailable in local comparison')};
type Port={initial:CovoState;connection:Connection};
let port:Port|undefined;
export async function connect(connection:Connection){
 const initial=hydrate(connection.uid,await connection.list());
 port={initial,connection};
}
function reduce(state:CovoState,a:CovoAction|{type:'CREATED';room:string;title:string;accent:string}){
 if(a.type!=='CREATED')return covoReducer(state,a);
 const next=covoReducer(state,{type:'SET_SERVERS',servers:[...state.servers,server(state.currentUserId,{room:a.room,title:a.title,accent:a.accent,role:'owner'})]});
 return covoReducer(covoReducer(next,{type:'SET_MODAL',modal:null}),{type:'SELECT_SERVER',serverId:a.room});
}
export function useCovoSession(){
 const [state,raw]=useReducer(reduce,port?.initial??INITIAL_STATE,s=>({...s,appSettings:loadDeviceDisplayPreferences(s.appSettings)}));
 const sending=useRef(false);
 useEffect(()=>saveDeviceDisplayPreferences(state.appSettings),[state.appSettings]);
 const dispatch=useCallback((a:CovoAction)=>{
  if(!port)return raw(a);
  if(a.type==='ADD_SERVER'){
   if(sending.current)return;
   const current=port,room='srv/'+crypto.randomUUID();
   sending.current=true;
   void current.connection.create(room,a.name,a.accentColor).then(result=>{
    if(port!==current)return;
    if(result.error||result.room!==room){a.onError?.('作成できませんでした。サーバー名と作成上限を確認してください。');return}
    raw({type:'CREATED',room,title:a.name,accent:a.accentColor});
   }).catch(()=>a.onError?.('作成結果を確認できません。再読み込みして一覧を確認してください。')).finally(()=>{sending.current=false});
   return;
  }
  if(['SELECT_SERVER','SELECT_CHANNEL','SELECT_HOME','SET_MODAL','SET_CONTEXT_MENU','SET_FRIENDS_TAB','OPEN_DM_WITH_USER','SET_THEME','SET_DENSITY','SET_FONT_SIZE','UPDATE_APP_SETTINGS','TOGGLE_CATEGORY','SET_SIDEBAR_WIDTH','SHOW_TOAST'].includes(a.type))return raw(a);
  raw({type:'SHOW_TOAST',message:'この機能は移行中です。'});
 },[]);
 return {state,dispatch,authReady:true,demoMode:true,firebaseUser:null,logout:unused,leaveServer:unused,notifyTyping:()=>{},ensureUsersCached:unused};
}
