import {authSession,finishStartup,startupError} from './auth-session';
import {clearLogin,showLogin,waitForLoginStyle} from './login-ui';

try{
 const {auth}=await authSession();
 await auth.authStateReady();
 let loading=false;
 const open=async()=>{
  if(!auth.currentUser||loading)return;
  loading=true;
  stop();
  try{await import('./start')}
  catch{clearLogin();startupError()}
 };
 const stop=auth.onAuthStateChanged(()=>void open());
 if(auth.currentUser)await open();
 else{showLogin(null,open);await waitForLoginStyle()}
}catch{
 clearLogin();
 startupError();
}finally{
 finishStartup();
}
