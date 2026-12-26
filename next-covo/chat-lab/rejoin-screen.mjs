// Delivery is handled by an authenticated host. A displayed number is not a credential.
function card(root){
 const box=document.createElement('section');
 box.innerHTML=`<style>
 .again{color-scheme:light dark;font:15px/1.65 system-ui;background:light-dark(#f1f4fc,#17191f);color:light-dark(#20232d,#f2f4fa);min-height:96svh;display:grid;place-items:center;padding:12px;box-sizing:border-box}
 .again article{box-sizing:border-box;padding:clamp(18px,5vw,32px);background:light-dark(white,#252832);width:min(410px,100%);box-shadow:0 12px 50px #0001;border-radius:22px}
 .again svg{width:64px;height:48px;stroke:light-dark(#4b56cb,#afb8ff);display:block;margin:12px 0 18px}
 .again small{font-weight:700;letter-spacing:.04em;color:light-dark(#424bc5,#aab3ff)}
 .again h2{font-size:21px;line-height:1.45;margin:10px 0;outline:none}
 .again p{margin:0 0 16px;white-space:pre-line}
 .again output:not(:empty){display:block;border-radius:12px;background:light-dark(#eef1ff,#363c57);text-align:center;font:700 30px/2 system-ui;letter-spacing:.14em;margin-bottom:14px}
 .again button{width:100%;min-height:46px;border:0;border-radius:11px;font:inherit;font-weight:600;cursor:pointer;color:inherit;background:transparent}
 .again button:first-of-type{color:white;background:#505ad6}
 .again button:disabled{opacity:.65}
 @media(prefers-reduced-motion:no-preference){.again article{animation:arrive .16s ease-out}@keyframes arrive{from{opacity:0;transform:translateY(5px)}}}
 </style><article><small>Covo</small><svg aria-hidden="true" viewBox="0 0 64 48" fill="none" stroke-width="2.5" stroke-linejoin="round"><rect x="2" y="4" width="44" height="29" rx="4"/><path d="M22 33v7m-10 0h20M13 18l6 6 12-13"/><rect x="41" y="14" width="20" height="31" rx="4" fill="Canvas"/><path d="M48 40h6"/></svg><div aria-live="polite"><h2 tabindex="-1"></h2><p></p><output></output></div><button></button><button></button></article>`;
 box.className='again';root.replaceChildren(box);
 const [primary,secondary]=box.querySelectorAll('button');
 function draw(step,title,body,number,main,other){
  box.querySelector('small').textContent='Covo  /  '+step;
  box.querySelector('h2').textContent=title;
  box.querySelector('p').textContent=body;
  box.querySelector('output').textContent=number?.replace(/^(...)/,'$1 ')??'';
  for(const [b,a] of [[primary,main],[secondary,other]]){
   b.hidden=!a;b.textContent=a?.[0]??'';b.disabled=!a?.[1];b.onclick=a?.[1]??null;
  }
  box.querySelector('h2').focus();
 }
 return {draw,box};
}
export function showRejoin(root,{request,open,cancel,mode='replace'}){
 const {draw,box}=card(root);
 let version=0,active;
 const stop=()=>{version++;active?.cancel?.();active=null;box.remove();cancel?.()};
 const later=['あとで',stop];
 async function send(){
  const v=++version;
  draw('この端末','確認を送っています','もう一方の端末でCovoを開いてください。','',null,later);
  try{
   const ticket=await request();
   if(v!==version){ticket.cancel?.();return}
   active=ticket;
   draw('この端末','番号を見比べてください','普段使っている端末でCovoを開き、同じ番号が出たら「許可する」を押してください。\nこの画面は自動で切り替わります。',ticket.code,null,['取り消す',stop]);
   const result=await ticket.ready;
   if(v!==version)return;
   if(!result?.rejoined)throw Error('rejected');
   draw('確認完了','この端末で使えます','これから届くメッセージを読めます。','',['チャットを開く',()=>open(result)]);
  }catch{
   if(v!==version)return;
   draw('確認が必要です','確認できませんでした','許可されなかったか、時間が切れました。もう一方の端末で同じアカウントを開いてください。','',['もう一度確認する',send],later);
  }
 }
 const replace=mode==='replace';
 draw('この端末',replace?'チャットを再開しましょう':'この端末でも使いますか？',
  (replace?'この端末の古い登録を入れ替えます。再開後の新着から読めます。':'普段の端末もそのまま使えます。')+'\nもう一方の端末で、番号を確認するだけです。','',['別の端末に確認を送る',send],later);
 return stop;
}
export function showApproval(root,{code,replace=true,decide}){
 const {draw,box}=card(root);
 let used=false;
 const finish=async yes=>{
  if(used)return;used=true;
  draw('普段の端末','確認しています','このままお待ちください。');
  try{await decide(yes);draw('普段の端末',yes?'許可しました':'断りました',yes?'もう一方の端末に戻ってください。':'端末は追加されていません。','',['閉じる',()=>box.remove()])}
  catch{draw('普段の端末','手続きが終わりました','もう一方の端末で結果を確認してください。','',['閉じる',()=>box.remove()])}
 };
 draw('普段の端末',replace?'古い登録を入れ替えますか？':'端末を追加しますか？','この端末は引き続き使えます。自分が操作した画面と番号が同じ場合だけ許可してください。',code,['許可する',()=>finish(true)],['心当たりがない・断る',()=>finish(false)]);
 return ()=>{used=true;box.remove()};
}
