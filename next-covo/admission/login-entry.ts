import {authSession,beginStartup,finishStartup,reuseAccount,startupError} from './auth-session';
import {clearLogin,showLogin,waitForLoginStyle} from './login-ui';

try{
 const {auth}=await authSession();
 await auth.authStateReady();
 let loading=false;
 const open=async()=>{
  if(!auth.currentUser||loading)return;
  loading=true;
  beginStartup();
  stop();
  let redirecting=false;
  try{redirecting=await reuseAccount(auth);if(!redirecting)await import('./start')}
  catch{clearLogin();startupError()}
  finally{if(!redirecting)finishStartup()}
 };
 const stop=auth.onAuthStateChanged(()=>void open());
 if(auth.currentUser)await open();
 else{showLogin(null,open);await waitForLoginStyle();if(!loading)finishStartup()}
}catch{
 clearLogin();
 startupError();
}
