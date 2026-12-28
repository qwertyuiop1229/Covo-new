import { useRef, useState, type PointerEvent } from 'react';
import { Check, Grip, Plus } from 'lucide-react';
import type { ServerRole } from '../types/covo';

type Props = {
  roles: ServerRole[];
  assigned: string[];
  canEdit: (role: ServerRole) => boolean;
  save: (ids: string[], done: (ok: boolean) => void) => void;
};

export function MemberRoleEditor({roles,assigned,canEdit,save}:Props) {
  const [draft,setDraft]=useState<{ ids: string[]; base: string }>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState(false);
  const area=useRef<HTMLDivElement>(null);
  const gesture=useRef<{id:string;pointer:number;x:number;y:number;active:boolean;assigned:boolean;row:HTMLElement;target?:string}|undefined>(undefined);
  const suppress=useRef(false);
  const valid=new Set(roles.map(role=>role.id));
  const saved=assigned.filter(id=>valid.has(id));
  const base=saved.join('\n');
  const order=(draft?.ids??saved).filter(id=>valid.has(id));
  const assignedRoles=order.flatMap(id=>roles.filter(role=>role.id===id));
  const available=roles.filter(role=>!order.includes(role.id)&&canEdit(role));
  const dirty=order.join('\n')!==base;
  const conflicted=dirty&&draft?.base!==base;

  function change(ids:string[]) {
    setError(false);
    setDraft({ids,base:dirty?draft?.base??base:base});
  }
  function move(id:string,before?:string) {
    if(id===before)return;
    const next=order.filter(role=>role!==id);
    const index=before?next.indexOf(before):-1;
    next.splice(index<0?next.length:index,0,id);
    change(next);
  }
  function pointerDown(event:PointerEvent<HTMLButtonElement>,id:string,active:boolean) {
    suppress.current=false;
    if(!event.isPrimary||event.button!==0||busy||conflicted)return;
    gesture.current={id,pointer:event.pointerId,x:event.clientX,y:event.clientY,active:false,assigned:active,row:event.currentTarget};
  }
  function pointerMove(event:PointerEvent<HTMLDivElement>) {
    const drag=gesture.current;
    if(!drag||drag.pointer!==event.pointerId)return;
    const dx=event.clientX-drag.x,dy=event.clientY-drag.y;
    if(!drag.active){
      if(Math.hypot(dx,dy)<7)return;
      drag.active=true;suppress.current=true;
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.row.dataset.roleDragging='';
    }
    const region=area.current?.getBoundingClientRect();
    if(!region)return;
    const zoom=drag.row.currentCSSZoom||1;
    const row=drag.row.getBoundingClientRect();
    const left=drag.assigned?Math.max(region.left,Math.min(region.right-row.width,event.clientX-row.width/2)):event.clientX-row.width/2;
    const top=drag.assigned?Math.max(region.top,Math.min(region.bottom-row.height,event.clientY-row.height/2)):event.clientY-row.height/2;
    drag.row.style.translate='none';
    const resting=drag.row.getBoundingClientRect();
    drag.row.style.translate=(left-resting.left)/zoom+'px '+(top-resting.top)/zoom+'px';
    drag.target=undefined;
    const hit=drag.assigned||event.clientX>=region.left&&event.clientX<=region.right&&event.clientY>=region.top&&event.clientY<=region.bottom;
    if(hit){
      const candidates=[...(area.current?.querySelectorAll<HTMLElement>('[data-role-chip]:not([data-role-dragging])')??[])];
      const at=candidates.find(item=>{
        const rect=item.getBoundingClientRect(),middle=(rect.left+rect.right)/2;
        return top+row.height/2<rect.top||top+row.height/2<=rect.bottom&&event.clientX<middle;
      });
      drag.target=at?.dataset.roleChip??'';
    }
  }
  function finish(event:PointerEvent<HTMLDivElement>,commit:boolean) {
    const drag=gesture.current;
    if(!drag||drag.pointer!==event.pointerId)return;
    gesture.current=undefined;
    const rect=drag.row.getBoundingClientRect();
    drag.row.style.removeProperty('translate');
    delete drag.row.dataset.roleDragging;
    if(!drag.active)return;
    if(commit&&drag.target!==undefined)move(drag.id,drag.target);
    const container=event.currentTarget;
    requestAnimationFrame(()=>{
      if(matchMedia('(prefers-reduced-motion:reduce)').matches)return;
      const item=[...container.querySelectorAll<HTMLElement>('[data-role-chip]')].find(chip=>chip.dataset.roleChip===drag.id);
      if(!item||item.dataset.roleDragging!==undefined)return;
      const end=item.getBoundingClientRect(),zoom=item.currentCSSZoom||1;
      item.animate([{translate:(rect.left-end.left)/zoom+'px '+(rect.top-end.top)/zoom+'px'},{translate:'0 0'}],
        {duration:240,easing:'cubic-bezier(.18,.8,.28,1)'});
    });
  }
  function chip(role:ServerRole,active:boolean) {
    return <button key={role.id} type="button" disabled={busy||conflicted||!canEdit(role)}
      aria-pressed={active} data-role-chip={role.id} onPointerDown={event=>pointerDown(event,role.id,active)}
      onClick={event=>{
        const dragged=suppress.current;
        suppress.current=false;
        if(dragged&&event.detail!==0)return;
        change(active?order.filter(id=>id!==role.id):[...order,role.id]);
      }} className="covo-role-chip covo-member-role-chip">
      <Grip size={13} aria-hidden="true"/><span className="covo-role-dot" style={{backgroundColor:role.color}}/><span>{role.name}</span>
      {active?<Check className="lucide-check" size={12} aria-hidden="true"/>:<Plus size={12} aria-hidden="true"/>}
    </button>;
  }
  return <div className="covo-member-role-editor" onPointerMove={pointerMove} onPointerUp={event=>finish(event,true)}
    onPointerCancel={event=>finish(event,false)} onLostPointerCapture={event=>finish(event,false)}>
    <section><h4>付与済み</h4><div ref={area} className="covo-member-role-chips">
      {assignedRoles.length?assignedRoles.map(role=>chip(role,true)):<span>ロールなし</span>}
    </div></section>
    {available.length>0&&<section><h4>未付与</h4><div className="covo-member-role-chips">{available.map(role=>chip(role,false))}</div></section>}
    {dirty&&<div className="covo-member-role-actions">
      {conflicted?<span role="alert">編集中にロールが更新されました。取り消してからやり直してください。</span>:
        error&&<span role="alert">保存に失敗しました</span>}
      <button type="button" className="covo-secondary" disabled={busy} onClick={()=>{setDraft(undefined);setError(false)}}>取り消す</button>
      <button type="button" className="covo-primary" disabled={busy||conflicted} onClick={()=>{
        setBusy(true);setError(false);
        save(order,ok=>{setBusy(false);if(ok)setDraft(undefined);else setError(true)});
      }}>{busy?'保存中…':'割り当てを保存'}</button>
    </div>}
  </div>;
}
