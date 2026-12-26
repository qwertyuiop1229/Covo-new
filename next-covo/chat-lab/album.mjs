import {albumText,encodeFile} from './media-file.mjs';
export async function prepareAlbum(room,files,compress=true){
 if(files.length<1||files.length>5)throw Error('1〜5枚を選択してください');
 const result=[];
 for(const [i,file] of Array.from(files).entries()){
  if(!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size>48*1024*1024)throw Error('JPEG、PNG、WebPを48MiB以内で選択してください');
  let image=file,thumbnail;
  const bitmap=await createImageBitmap(file);
  try{
   const small=document.createElement('canvas');
   const scale=Math.min(1,288/Math.max(bitmap.width,bitmap.height));
   small.width=Math.max(1,Math.round(bitmap.width*scale));
   small.height=Math.max(1,Math.round(bitmap.height*scale));
   small.getContext('2d').drawImage(bitmap,0,0,small.width,small.height);
   thumbnail=await new Promise(resolve=>small.toBlob(resolve,'image/webp',0.54));
   if(compress){
    const ratio=Math.min(1,1920/Math.max(bitmap.width,bitmap.height));
    const canvas=document.createElement('canvas');
    canvas.width=Math.max(1,Math.round(bitmap.width*ratio));
    canvas.height=Math.max(1,Math.round(bitmap.height*ratio));
    canvas.getContext('2d').drawImage(bitmap,0,0,canvas.width,canvas.height);
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/webp',0.78));
    if(blob?.type==='image/webp'&&blob.size<file.size)image=new File([blob],file.name.replace(/\.[^.]+$/,'')+'.webp',{type:blob.type});
   }
  }finally{bitmap.close()}
  result.push(await encodeFile(room,i,image,thumbnail));
 }
 return {text:albumText(result.map(f=>f.text)),slots:result.map(f=>f.parts),previews:result.map(f=>f.preview)};
}
export function renderAlbum(root,count,load){
 const grid=document.createElement('div');
 grid.style.cssText='display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4px;max-width:460px;margin:8px auto;border-radius:14px;overflow:hidden';
 root.append(grid);
 const buttons=Array.from({length:count},(_,i)=>{
  const button=document.createElement('button');
  button.style.cssText='aspect-ratio:1;overflow:hidden;padding:0;border:0;cursor:zoom-in;background:#83899a24;color:inherit';
  if(!i&&count%2){button.style.gridColumn='1/-1';button.style.aspectRatio='2'}
  button.setAttribute('aria-label','写真 '+(i+1)+' を拡大');
  grid.append(button);return button;
 });
 async function display(button,i){
  button.disabled=true;button.textContent='読み込み中…';
  try{
   const img=new Image();img.src=await load(i,true);await img.decode();
   if(!button.isConnected)return;
   img.style.cssText='width:100%;height:100%;object-fit:cover;display:block';
   button.replaceChildren(img);
   button.onclick=async()=>{
    const dialog=document.createElement('dialog');
    dialog.style.cssText='background:transparent;border:0;padding:0;cursor:zoom-out';
    const full=new Image();
    try{full.src=await load(i,false)}catch{button.title='取得できませんでした。もう一度押してください';return}
    if(!button.isConnected)return;
    full.style.cssText='max-width:92vw;max-height:90dvh;object-fit:contain;display:block';
    dialog.append(full);grid.append(dialog);dialog.onclose=()=>dialog.remove();
    dialog.onclick=()=>dialog.close();dialog.showModal();
   };
  }catch{button.textContent='再読み込み';button.onclick=()=>display(button,i)}
  finally{button.disabled=false}
 }
 return Promise.all([0,1].map(async start=>{
  for(let i=start;i<count&&grid.isConnected;i+=2)await display(buttons[i],i);
 }));
}
