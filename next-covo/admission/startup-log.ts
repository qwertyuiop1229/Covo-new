import {createDiagnosticReport,describeDiagnostic} from '../../src/security/diagnostics';

const stages={
  token:'ログイン情報を確認',
  proof:'登録済み端末を確認',
  request:'起動データを要求',
  fallback:'予備の方法で起動データを要求',
  response:'起動データを受信',
  transport:'通信モジュールを読み込み',
  interface:'画面モジュールを読み込み',
  workspace:'チャットを初期化',
} as const;

export function startupLog(){
  const start=performance.now();
  const rows:string[]=[];
  const note=(stage:keyof typeof stages,status:'開始'|'完了'|'失敗'|'再試行',detail='')=>{
    rows.push(Math.round(performance.now()-start)+'ms '+stages[stage]+' · '+status+(detail?' · '+detail:''));
  };
  const errorText=(error:unknown)=>{
    const info=describeDiagnostic(error);
    return [info?.failure,info?.module&&[info.module,info.line,info.column].filter(Boolean).join(':')]
      .filter(Boolean).join(' · ')||'詳細を取得できませんでした';
  };
  async function run<T>(stage:keyof typeof stages,operation:()=>Promise<T>){
    note(stage,'開始');
    try{
      const result=await operation();
      note(stage,'完了');
      return result;
    }catch(error){
      note(stage,'失敗',errorText(error));
      throw error;
    }
  }
  function panel(error:unknown,connectionCheck?:URL){
    const report=createDiagnosticReport();
    const environment=report.environment;
    const safariVersion=navigator.userAgent.match(/Version\/([0-9]{1,3}(?:\.[0-9]{1,3}){0,2})\b/)?.[1];
    const text=[
      'Covo 起動ログ · '+new Date().toISOString(),
      '環境 '+environment.os+' / '+environment.browser+(safariVersion?' '+safariVersion:'')+' / '+environment.network,
      'IndexedDB: '+(environment.indexedDbAvailable?'あり':'なし')+' · Web Locks: '+(typeof navigator.locks?.request==='function'?'あり':'なし'),
      ...rows,
      '起動エラー · '+errorText(error),
    ].join('\n');
    const details=document.createElement('details');
    details.className='admission-startup-log';
    const summary=document.createElement('summary');
    summary.textContent='起動ログを表示';
    const output=document.createElement('textarea');
    output.value=text;
    output.readOnly=true;
    output.rows=8;
    output.spellcheck=false;
    output.setAttribute('aria-label','Covo 起動ログ');
    const copy=document.createElement('button');
    copy.type='button';
    copy.textContent='起動ログをコピー';
    const feedback=document.createElement('p');
    feedback.setAttribute('role','status');
    copy.onclick=async()=>{
      try{
        await navigator.clipboard.writeText(output.value);
        feedback.textContent='起動ログをコピーしました。';
      }catch{
        output.focus();
        output.select();
        feedback.textContent='選択したログを長押ししてコピーしてください。';
      }
    };
    details.append(summary,output);
    if(connectionCheck){
      const check=document.createElement('button');
      check.type='button';
      check.textContent='接続先を確認';
      check.onclick=async()=>{
        check.disabled=true;
        feedback.textContent='接続状況を確認しています…';
        let result:string;
        try{
          const response=await fetch(connectionCheck,{credentials:'omit',redirect:'error',
            signal:AbortSignal.timeout(4000)});
          result='HTTP '+response.status;
        }catch(error){
          result=error instanceof DOMException&&error.name==='TimeoutError'?'時間切れ':'応答なし';
        }
        output.value=text+'\n接続先の確認 · '+result;
        feedback.textContent='確認結果を起動ログに追加しました。';
        check.disabled=false;
      };
      details.append(check);
    }
    details.append(copy,feedback);
    return details;
  }
  return {note,run,panel};
}
