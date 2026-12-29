import {readFileSync,writeFileSync,renameSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {verifiedPeers} from '../../../src/crypto/verifiedPeers';

// Only accept the operator's local clipboard after a live in-person check.
// This entry is not signed. Never import one forwarded by another user.
export function stage(source:string,raw:string,now:number){
  const entry=JSON.parse(raw);
  const hash=(s:unknown)=>typeof s==='string' && /^[0-9a-f]{64}$/.test(s);
  if(!entry || Object.keys(entry).sort().join(',')!=='binding,id,issued' ||
    !hash(entry.id) || !hash(entry.binding) || !Number.isSafeInteger(entry.issued) ||
    entry.issued>now+60000 || now-entry.issued>=300000) throw Error('Invalid or stale check');
  const start=source.indexOf('[]=');
  if(start<0 || !source.trimEnd().endsWith(';'))throw Error('Unexpected registry');
  const list=JSON.parse(source.slice(start+3,source.lastIndexOf(';')));
  if(JSON.stringify(list)!==JSON.stringify(verifiedPeers))throw Error('Registry changed');
  if(verifiedPeers.some(v=>v.id===entry.id))throw Error('Review existing binding manually');
  return source.slice(0,start+3)+JSON.stringify([...verifiedPeers,entry],null,2)+';\n';
}
if(process.argv[1]?.endsWith('stage-contact.ts')){
  try{
    const file=fileURLToPath(new URL('../../../src/crypto/verifiedPeers.ts',import.meta.url));
    const source=readFileSync(file,'utf8');
    const result=stage(source,readFileSync(0,'utf8').replace(/^\uFEFF/,''),Date.now());
    const temp=file+'.pending';
    writeFileSync(temp,result,{flag:'wx'});
    if(readFileSync(file,'utf8')!==source)throw Error('Concurrent update');
    renameSync(temp,file);
    console.log('次回ビルド用に1件追加しました。未公開です。');
  }catch{console.error('追加を停止しました。照合時刻、重複、登録ファイルを確認してください。');process.exitCode=1;}
}
