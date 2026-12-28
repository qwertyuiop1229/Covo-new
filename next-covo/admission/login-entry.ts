import {advanceSplash} from './splash';
import {authSession,beginStartup,finishStartup,reuseAccount,startupError} from './auth-session';
import {confirmReleaseNavigation,readRelease,reloadRelease} from '../../src/utils/appRelease';
import {clearLogin,showLogin,waitForLoginStyle} from './login-ui';

try{
 if(!confirmReleaseNavigation()){
  const route=new URL(location.href);
  if(route.searchParams.has('covo-update-retry'))throw Error('stale-release');
  route.searchParams.set('covo-update-retry','1');
  history.replaceState(history.state,'',route);
  const release=await readRelease(AbortSignal.timeout(10000));
  reloadRelease(release.revision);
 }else{
  advanceSplash(6);
  const {auth}=await authSession();
  advanceSplash(12);
  await auth.authStateReady();
  let loading=false;
  const open=async()=>{
   if(!auth.currentUser||loading)return;
   loading=true;
   beginStartup();
   advanceSplash(18);
   stop();
   let redirecting=false;
   try{redirecting=await reuseAccount(auth);if(!redirecting)await import('./start')}
   catch{clearLogin();startupError()}
   finally{if(!redirecting)finishStartup()}
  };
  const stop=auth.onAuthStateChanged(()=>void open());
  if(auth.currentUser)await open();
  else{showLogin(null,open);await waitForLoginStyle();if(!loading)finishStartup()}
 }
}catch{
 clearLogin();
 startupError();
}
