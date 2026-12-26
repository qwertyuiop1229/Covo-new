import { useEffect, useRef, useState } from 'react';
import { Minus, Plus, RotateCcw, Check } from 'lucide-react';
import type { CropBox } from '../services/serverExpressions';

export function ExpressionCrop({ file, apply, cancel, busy }: {
  file: File; apply: (box: CropBox) => void; cancel: () => void; busy: boolean;
}) {
  const [image,setImage] = useState<HTMLImageElement>();
  const [failed,setFailed] = useState(false);
  const [view,setView] = useState({ x:0, y:0, zoom:1 });
  const points = useRef(new Map<number,{x:number;y:number}>());
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(()=>{
    let live=true;
    const url=URL.createObjectURL(file);
    const photo=new Image();
    photo.src=url;
    void photo.decode().then(()=>{if(live)setImage(photo)},()=>{if(live)setFailed(true)});
    return ()=>{live=false;URL.revokeObjectURL(url)};
  },[file]);
  const w=image?.naturalWidth ?? 1, h=image?.naturalHeight ?? 1;
  const side=Math.min(w,h)/view.zoom;
  const x=(w-side)/2-view.x*side, y=(h-side)/2-view.y*side;
  useEffect(()=>{
    const ctx=canvas.current?.getContext('2d');
    if (!image || !ctx) return;
    ctx.clearRect(0,0,480,480);
    ctx.imageSmoothingQuality='high';
    ctx.drawImage(image,x,y,side,side,0,0,480,480);
  },[image,x,y,side]);
  function adjust(dx:number,dy:number,factor=1) {
    setView(v=>{
      const zoom=Math.max(1,Math.min(6,v.zoom*factor));
      const clamp=(pos:number,edge:number)=>{
        const bound=(edge*zoom/Math.min(w,h)-1)/2;
        return Math.min(bound,Math.max(-bound,pos));
      };
      return {x:clamp(v.x*zoom/v.zoom+dx,w),y:clamp(v.y*zoom/v.zoom+dy,h),zoom};
    });
  }
  return <div className="crop-panel expression-crop" role="group" aria-label="正方形に切り抜く">
    <strong>正方形に切り抜く</strong>
    {failed ? <p role="alert">画像を開けませんでした。別の画像を選んでください。</p> :
    <><canvas ref={canvas} width={480} height={480} tabIndex={0} aria-label="ドラッグまたは矢印キーで位置を調整"
      onKeyDown={e=>{
        const d:Record<string,number[]>={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]};
        if(d[e.key]){e.preventDefault();adjust(d[e.key][0]/50,d[e.key][1]/50)}
      }}
      onPointerDown={e=>{
        if(busy || e.button!==0 || points.current.size>=2)return;
        e.currentTarget.setPointerCapture(e.pointerId);
        points.current.set(e.pointerId,{x:e.clientX,y:e.clientY});
      }}
      onLostPointerCapture={e=>points.current.delete(e.pointerId)}
      onPointerMove={e=>{
        const p=points.current.get(e.pointerId);
        if(!p || busy)return;
        const other=[...points.current.values()].find(a=>a!==p);
        const unit=e.currentTarget.getBoundingClientRect().width*(other?2:1);
        const distance=other?Math.hypot(other.x-p.x,other.y-p.y):0;
        adjust((e.clientX-p.x)/unit,(e.clientY-p.y)/unit,
          other && distance>2?Math.hypot(other.x-e.clientX,other.y-e.clientY)/distance:1);
        p.x=e.clientX;p.y=e.clientY;
      }}/>
      <span className="text-xs text-[var(--dc-text-secondary)]">ドラッグで移動 · ピンチで拡大</span>
      <div className="crop-tools">
        <button type="button" aria-label="縮小" onClick={()=>adjust(0,0,1/1.2)}><Minus size={16}/></button>
        <input aria-label="拡大率" type="range" min={1} max={6} step={.01} value={view.zoom} onChange={e=>adjust(0,0,Number(e.target.value)/view.zoom)}/>
        <button type="button" aria-label="拡大" onClick={()=>adjust(0,0,1.2)}><Plus size={16}/></button>
        <button type="button" aria-label="位置をリセット" onClick={()=>setView({x:0,y:0,zoom:1})}><RotateCcw size={15}/></button>
      </div></>}
    <div className="flex flex-wrap justify-center gap-3">
      <button type="button" disabled={busy} onClick={cancel}>キャンセル</button>
      <button type="button" disabled={busy||!image} className="covo-primary inline-flex items-center gap-1" onClick={()=>apply({x,y,side})}>
        <Check size={16}/>{busy?'最適化中…':'切り抜く'}
      </button>
    </div>
  </div>
}
