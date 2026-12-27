import {readRelease,reloadRelease} from '../../src/utils/appRelease';
import {UiReleaseMismatch} from '../full-app/ui-modules';

const retryKey='covo-ui-retry';

export function isUiAssetFailure(error:unknown) {
 return error instanceof UiReleaseMismatch || error instanceof TypeError &&
  /imported module|module script|module specifier|importing a module|module load/i.test(error.message);
}

export async function recoverUiAsset(error:unknown,live:()=>boolean) {
 const route=new URL(location.href);
 if(!isUiAssetFailure(error)||route.searchParams.has(retryKey)||!navigator.onLine)return false;
 try{
  const release=await readRelease(AbortSignal.timeout(3500));
  if(!live())return false;
  route.searchParams.set(retryKey,'1');
  history.replaceState(history.state,'',route);
  reloadRelease(release.revision);
  return true;
 }catch{return false}
}

export function finishUiRecovery(){
 const route=new URL(location.href);
 if(!route.searchParams.has(retryKey))return;
 route.searchParams.delete(retryKey);
 history.replaceState(history.state,'',route);
}

export async function retryUiAsset(){
 const release=await readRelease(AbortSignal.timeout(3500)).catch(()=>null);
 if(release)reloadRelease(release.revision);
 else location.reload();
}
