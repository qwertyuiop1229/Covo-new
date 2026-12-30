export function noticeContent(host: HTMLElement, notice: {title:string;text:string}) {
 const title=document.createElement('h2'), body=document.createElement('p'), feedback=document.createElement('span');
 title.textContent=notice.title;
 feedback.setAttribute('role','status');
 function copy(value:string,label:string){
  const button=document.createElement('button');
  button.type='button'; button.textContent=label;
  button.className='covo-secondary';
  button.onclick=async()=>{
   try{await navigator.clipboard.writeText(value);feedback.textContent='コピーしました'}
   catch{feedback.textContent='本文を選択してコピーしてください'}
  };
  return button;
 }
 let cursor=0;
 for(const match of notice.text.matchAll(/https?:\/\/[^\s<>"「」『』、。]+/gi)){
  const url=match[0].replace(/[.,!?）)]+$/,'');
  try{new URL(url)}catch{continue}
  const link=document.createElement('a');
  link.href=url;link.textContent=url;link.target='_blank';link.rel='noopener noreferrer';link.style.textDecoration='underline';
  body.append(notice.text.slice(cursor,match.index),link,copy(url,'URLをコピー'));
  cursor=match.index!+url.length;
 }
 body.append(notice.text.slice(cursor));
 host.replaceChildren(title,body,copy(notice.title+'\n'+notice.text,'全体をコピー'),feedback);
}