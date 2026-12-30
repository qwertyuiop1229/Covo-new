import { LoadingStatus } from './LoadingStatus';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { User } from 'firebase/auth';
import { confirmPlatformUser, PlatformControlError, platformReauthentication, requestPlatformWithTimeout as requestPlatform } from '../services/platformControlClient';
import { maintenanceAudienceLabels, maintenanceLabels, releaseLabels, rolloutLabels, type ServiceOperations } from '../types/serviceOperations';

const localTime = (at: number) => {
  const time = new Date(at);
  return new Date(at - time.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};

const groups = {
 'サービス全体':['all','registration'],
 'チャット':['send','dmSend','channelSend','dmReaction','reaction','dmPins','pins','typing','readServer'],
 '既読・履歴':['dmSeen','channelSeen','dmRemove','channelRemove','pinList','activity','visibility'],
 '通知・端末':['pushSave','pushUpdate','pushTest','backup'],
 'サーバー素材':['art','artRead'],
 'ファイル・通知':['attachment','fileGet','inbox','mute'],
 'プロフィール':['profile','profileNote','profileDetails','nickname','rename'],
 'フレンド・安全':['friendRequests','friendAccept','decline','friendRemove','reports','diagnostics'],
 'サーバー管理':['serverCreate','invitations','joining','channels','roles','events','overview','folders','audit','memberAdmin','invitePreview','inviteDecline','leave','destroy']
} as const;

function Testers({user,ids,change,locked}:{user:User;ids:string[];change:(next:string[])=>void;locked:boolean}){
 const [input,setInput]=useState('');
 const [result,setResult]=useState<{id:string;uid?:string|null;failed?:boolean}>();
 const id=input.trim().startsWith('@')?input.trim().slice(1).toLowerCase():input.trim();
 const valid=/^[A-Za-z0-9_-]{1,128}$/.test(id);
 useEffect(()=>{
  if(!valid||locked||ids.includes(id))return;
  const controller=new AbortController();
  const timer=setTimeout(()=>{
   void requestPlatform<{uid:string|null}>(user,'operations',controller.signal,{op:'tester',id})
    .then(value=>{if(!controller.signal.aborted)setResult({id,uid:value.uid})})
    .catch(()=>{if(!controller.signal.aborted)setResult({id,failed:true})});
  },550);
  return ()=>{clearTimeout(timer);controller.abort()};
 },[id,ids,locked,user,valid]);
 const found=result?.id===id?result:undefined;
 const message=!input?'':!valid?'半角英数字と _ または - で入力してください。':
  ids.includes(id)||found?.uid&&ids.includes(found.uid)?'追加済みです。':!found?'確認中…':found.failed?'確認できません。入力し直してください。':!found.uid?'該当するアカウントがありません。':ids.length>=64?'64件まで登録できます。':'';
 const add=()=>{if(!message&&found?.uid){change([...ids,found.uid]);setInput('');setResult(undefined)}};
 return <div className="grid gap-2 text-sm">
  <input type="hidden" name="testers" value={ids.join(' ')}/>
  <label>テストユーザーのアカウントID
   <input className="covo-field w-full" placeholder="@ユーザーID または アカウントID" value={input} maxLength={129} disabled={locked}
    onChange={e=>setInput(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();add()}}}
    ref={node=>{node?.setCustomValidity(input?'追加するか入力を消してください。':'')}}/>
  </label>
  <span role="status">{message||found?.uid}</span>
  <button className="covo-secondary" type="button" disabled={locked||!!message||!found?.uid} onClick={add}>リストに追加</button>
  <div className="flex flex-wrap gap-2">{ids.map(uid=><button type="button" key={uid} disabled={locked} className="covo-secondary max-w-full break-all" onClick={()=>change(ids.filter(i=>i!==uid))}>{uid}　×</button>)}</div>
 </div>;
}

export function PlatformOperations({ user, notify }: { user: User; notify?: (message: string) => void }) {
  const [current, setCurrent] = useState<ServiceOperations>();
  const [draft, setDraft] = useState<ServiceOperations>();
  const [pending, setPending] = useState<{ id: string; data: ServiceOperations; intent?: 'start' | 'edit' | 'release' }>();
  const [editingMaintenance, editMaintenance] = useState(false);
  const [timed, setTimed] = useState(false);
  const active = !!current && Object.values(current.maintenance).some(Boolean);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [refresh, setRefresh] = useState(0);
  const request = useRef<AbortController | undefined>(undefined);
  const review = useRef<HTMLHeadingElement>(null);
  const provider = platformReauthentication(user);

  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => { if (pending) review.current?.focus(); }, [pending]);
  useEffect(() => {
    if (!current?.maintenanceUntil || !current.serverNow || !active || pending || editingMaintenance) return;
    const remaining = current.maintenanceUntil - current.serverNow;
    if (remaining <= 0 || remaining >= 2_147_483_000) return;
    const timer = window.setTimeout(() => setRefresh(value => value + 1), remaining + 50);
    return () => window.clearTimeout(timer);
  }, [current, active, pending, editingMaintenance]);
  useEffect(() => {
    const controller = new AbortController();
    void requestPlatform<ServiceOperations>(user, 'operations', controller.signal, { op: 'read' }).then((state) => {
      if (controller.signal.aborted) return;
      setError('');
      setCurrent(state);
      setDraft(state);
      editMaintenance(false);
      setTimed(!!state.maintenanceUntil&&Object.values(state.maintenance).some(Boolean));
      setLoading(false);
    }).catch((failure) => {
      if (controller.signal.aborted) return;
      if(failure instanceof PlatformControlError&&[401,403].includes(failure.status)){
        setCurrent(undefined);
        setDraft(undefined);
      }
      setError('運用設定を読み込めませんでした。権限と接続を確認してください。');
      setLoading(false);
    });
    return () => controller.abort();
  }, [user, refresh]);

  function report(message: string) {
    if (notify) notify(message);
    else setNotice(message);
  }

  function reportSaveError(message: string) {
    if (notify) notify(message);
    else setError(message);
  }

  function reload() {
    setError('');
    setNotice('');
    setPending(undefined);
    setLoading(true);
    setRefresh((value) => value + 1);
  }

  function preview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || !current || pending || busy || loading) return;
    const data = new FormData(event.currentTarget);
    const testers = String(data.get('testers') ?? '').trim().split(/\s+/).filter(Boolean);
    if (testers.length > 64 || testers.join(',').length > 3000 || new Set(testers).size !== testers.length || testers.some((uid) => !/^[A-Za-z0-9_-]{1,128}$/.test(uid))) {
      setError('テストユーザーは半角のアカウントIDを1行に1件ずつ、重複なしで64件、合計3,000文字まで入力してください。');
      return;
    }
    const maintenanceUntil = timed && Object.values(draft.maintenance).some(Boolean) ? (active && current.maintenanceUntil && localTime(current.maintenanceUntil) === data.get('maintenanceUntil') ? current.maintenanceUntil : Date.parse(String(data.get('maintenanceUntil') ?? ''))) : null;
    const next = { ...draft, testers, maintenanceUntil: active && !editingMaintenance ? current.maintenanceUntil ?? null : maintenanceUntil };
    if (Object.values(next.maintenance).some(Boolean) && (next.maintenanceAudience ?? 'all') !== 'all' && testers.length === 0) {
      setError('停止対象をリストで指定する場合は、アカウントIDを1件以上入力してください。');
      return;
    }
    if (next.maintenanceUntil !== null && (!Number.isFinite(next.maintenanceUntil) || next.maintenanceUntil <= (current.serverNow ?? Date.now()))) {
      setError('解除予定には現在より後の時刻を指定してください。');
      return;
    }
    if (draft.notice) {
      const readTime = (key: 'start' | 'end') => {
        const value = String(data.get(key));
        return current.notice && localTime(current.notice[key]) === value ? current.notice[key] : Date.parse(value);
      };
      const start = readTime('start');
      const end = readTime('end');
      const title = String(data.get('title')).trim();
      const text = String(data.get('text')).trim();
      if (!title || !text || !(end > start) || end - start > 90 * 86_400_000) {
        setError('お知らせの見出し・本文と、開始から終了までが90日以内の掲載期間を入力してください。');
        return;
      }
      next.notice = { title, text, start, end, audience: data.get('audience') === 'test' ? 'test' : 'all' };
    }
    setError('');
    setNotice('');
    if ((next.maintenanceUntil ?? null) === (current.maintenanceUntil ?? null) && Object.entries(next.maintenance).every(([key, value]) => !!current.maintenance[key as keyof typeof maintenanceLabels] === value)
      && (next.maintenanceAudience ?? 'all') === (current.maintenanceAudience ?? 'all')
      && Object.entries(next.rollout).every(([key, value]) => current.rollout[key as keyof typeof rolloutLabels] === value)
      && testers.length === current.testers.length && testers.every((uid) => current.testers.includes(uid))
      && next.notice?.title === current.notice?.title && next.notice?.text === current.notice?.text
      && next.notice?.start === current.notice?.start && next.notice?.end === current.notice?.end
      && next.notice?.audience === current.notice?.audience) {
      report('設定に変更はありません。');
      return;
    }
    const nextActive = Object.values(next.maintenance).some(Boolean);
    setPending({ id: crypto.randomUUID(), data: next, intent: active ? nextActive ? 'edit' : 'release' : nextActive ? 'start' : undefined });
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!pending || !provider || request.current) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const reason = String(fields.get('reason') ?? '').trim();
    if (!reason) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError('');
    try {
      await confirmPlatformUser(user, String(fields.get('password') ?? ''));
      controller.signal.throwIfAborted();
      const {serverNow, maintenanceUntil, maintenanceAudience, admissionSyncPending: _sync, ...settings} = pending.data;
      const result=await requestPlatform<{admissionSyncPending?:boolean}|undefined>(user, 'operations', controller.signal, {
        op: 'save', requestId: pending.id, reason, settings: serverNow === undefined ? settings : { ...settings, maintenanceUntil, maintenanceAudience },
        ...(serverNow === undefined ? {} : { maintenanceIntent: pending.intent }),
      });
      reload();
      report(result?.admissionSyncPending
        ? '設定は保存されました。新規申請の受付への反映を確認しています。'
        : '運用設定を反映しました。');
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof PlatformControlError && error.status === 409) {
        reload();
        reportSaveError('別の操作で設定が変わりました。最新の設定を確認してください。');
      } else if (error instanceof PlatformControlError && error.code==='operations-invalid') {
        setPending(undefined);
        reportSaveError('運用設定を保存できませんでした。停止範囲と時刻、お知らせの入力内容を確認してください。');
      } else if (error instanceof PlatformControlError && [401, 403].includes(error.status) && error.code !== 'reauthentication-required') {
        setPending(undefined);
        setCurrent(undefined);
        setDraft(undefined);
        reportSaveError('運用設定を変更する権限がありません。');
      } else {
        reportSaveError('変更を確認できませんでした。接続や本人確認を確かめてお試しください。');
      }
    } finally {
      request.current = undefined;
      const field = form.elements.namedItem('password');
      if (field instanceof HTMLInputElement) field.value = '';
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const previewMaintenance = pending && Object.entries(maintenanceLabels).filter(([key]) => pending.data.maintenance[key as keyof ServiceOperations['maintenance']]);
  const [clock,setClock]=useState(0);
  useEffect(()=>{
    const start=performance.now();
    let timer:number;
    function update(){
      const time=(current?.serverNow??Date.now())+(current?.serverNow?performance.now()-start:0);
      setClock(time);
      if(!current?.notice)return;
      const next=current.notice.start>time?current.notice.start:current.notice.end;
      if(next>time)timer=window.setTimeout(update,Math.min(2147483647,next-time+20));
    }
    update();return ()=>clearTimeout(timer);
  },[current]);
  const now = clock||current?.serverNow||Date.now();
  return <section className="covo-section min-w-0 space-y-4" aria-labelledby="platform-operations">
    <h2 className="font-bold" id="platform-operations">サービス運用</h2>
    {loading && <LoadingStatus>運用設定を確認中…</LoadingStatus>}
    {notice && <p role="status" className="text-sm">{notice}</p>}
    {error && <p role="alert" className="text-sm">{error}</p>}
    {!loading && !draft && <button type="button" className="covo-secondary min-h-11" onClick={reload}>再読み込み</button>}
    {current && <section className="space-y-2 rounded-xl border border-[var(--dc-border-subtle)] p-3" aria-label="施行中の制限">
      <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-semibold">施行中の制限</h3>
        <button type="button" className="covo-secondary" onClick={reload} disabled={loading||busy||!!pending}>更新</button></div>
      {current.admissionSyncPending&&<p className="text-sm text-[var(--dc-text-secondary)]">新規申請の受付は同期待ちです。</p>}
      {active ? <>
        <ul className="flex flex-wrap gap-2">{Object.entries(maintenanceLabels).filter(([key]) => current.maintenance[key as keyof ServiceOperations['maintenance']]).map(([key,label]) => <li key={key} className="covo-chip">{label}を停止中</li>)}</ul>
        <p className="text-sm">{maintenanceAudienceLabels[current.maintenanceAudience ?? 'all']}</p>
        <p className="text-sm">{current.maintenanceUntil ? '解除予定 '+new Date(current.maintenanceUntil).toLocaleString('ja-JP') : '手動で解除するまで有効'}</p>
        {!editingMaintenance && <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className="covo-secondary min-h-11" disabled={loading||busy||!!pending} onClick={() => editMaintenance(true)}>施行内容を変更</button>
          <button type="button" className="covo-secondary min-h-11" disabled={loading||busy||!!pending} onClick={() => setPending({id:crypto.randomUUID(),intent:'release',data:{...current,maintenance:{all:false,registration:false,send:false,attachment:false,serverCreate:false},maintenanceUntil:null}})}>制限を解除</button>
        </div>}
      </> : <p className="text-sm text-[var(--dc-text-secondary)]">施行中のメンテナンス制限はありません。</p>}
      {Object.values(current.rollout).some(value=>value!=='all') && <ul className="space-y-1 text-sm">
        {Object.entries(rolloutLabels).map(([key,label])=>{
          const mode=current.rollout[key as keyof ServiceOperations['rollout']];
          return mode==='all'?null:<li key={key}>{label} · {releaseLabels[mode]}</li>;
        })}
      </ul>}
    </section>}
    {current?.notice&&<section className="operations-live">
      <strong>{current.notice.start>now?'配信予約中':current.notice.end<=now?'配信終了':'配信中'} ・ {current.notice.audience==='test'?'テストユーザー':'全利用者'}</strong>
      <h3>{current.notice.title}</h3><p className="whitespace-pre-wrap">{current.notice.text}</p>
      <small>{new Date(current.notice.start).toLocaleString('ja-JP')} ～ {new Date(current.notice.end).toLocaleString('ja-JP')}</small>
      {current.notice.end>now&&<button type="button" className="covo-secondary" disabled={busy||loading||!!pending} onClick={()=>setPending({id:crypto.randomUUID(),data:{...current,notice:null}})}>配信を停止する</button>}
    </section>}
    {draft && current && <form onChange={() => { setNotice(''); setError(''); }} key={current.revision} onSubmit={preview} className="operations-editor space-y-5">
      {(!active || editingMaintenance) && <fieldset disabled={loading || busy || !!pending} className="space-y-2">
        <legend className="mb-1 font-semibold">メンテナンス</legend>
        {Object.entries(groups).map(([heading,keys])=><section key={heading}>
          <h4>{heading}</h4><div className="grid gap-2 sm:grid-cols-2">{keys.map(key => {
          const label=maintenanceLabels[key];
          const feature = key as keyof ServiceOperations['maintenance'];
          return <label key={key} className="flex min-h-11 items-center gap-2 rounded-lg border border-[var(--dc-border-subtle)] px-3 text-sm">
            <input type="checkbox" checked={!!draft.maintenance[feature]} onChange={(event) =>
              setDraft({ ...draft, maintenance: { ...draft.maintenance, [feature]: event.target.checked } })} />{label}を停止
          </label>;
        })}</div></section>)}
        {current.serverNow !== undefined && Object.values(draft.maintenance).some(Boolean) && <div className="space-y-2 pt-2">
          <label className="grid gap-1 text-sm">停止するアカウント
            <select className="covo-field w-full" value={draft.maintenanceAudience ?? 'all'} onChange={event=>setDraft({...draft,maintenanceAudience:event.target.value as keyof typeof maintenanceAudienceLabels})}>
              {Object.entries(maintenanceAudienceLabels).map(([value,label])=><option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={timed} onChange={event=>setTimed(event.target.checked)}/>解除時刻を設定する</label>
          {timed && <label className="grid max-w-xs gap-1 text-sm">解除予定（この端末のタイムゾーン）
            <input type="datetime-local" name="maintenanceUntil" required defaultValue={localTime(current.maintenanceUntil&&active?current.maintenanceUntil:now+3_600_000)} className="covo-field min-w-0" />
          </label>}
        </div>}
      </fieldset>}
      <fieldset disabled={loading || busy || !!pending} className="space-y-3">
        <legend className="mb-1 font-semibold">機能の公開範囲</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {Object.entries(rolloutLabels).map(([key, label]) => {
            const feature = key as keyof ServiceOperations['rollout'];
            return <label key={key} className="grid gap-1 text-sm">{label}
              <select className="covo-field w-full" value={draft.rollout[feature]} onChange={(event) => setDraft({
                ...draft, rollout: { ...draft.rollout, [feature]: event.target.value as ServiceOperations['rollout'][typeof feature] },
              })}>
                {Object.entries(releaseLabels).filter(([value])=>value!=='except'||current.serverNow!==undefined).map(([value, title]) => <option key={value} value={value}>{title}</option>)}
              </select>
            </label>;
          })}
        </div>
        <Testers user={user} ids={draft.testers} change={testers=>setDraft({...draft,testers})} locked={active&&!editingMaintenance&&(current.maintenanceAudience??'all')!=='all'}/>
        {current.serverNow!==undefined&&<p className="text-sm text-[var(--dc-text-secondary)]">メンテナンスと機能の公開範囲で「リスト内」「リスト外」を選ぶと、この一覧を使います。</p>}
      </fieldset>
      <fieldset disabled={loading || busy || !!pending} className="space-y-3">
        <legend className="mb-1 font-semibold">お知らせ</legend>
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" checked={!!draft.notice} onChange={(event) => setDraft({
            ...draft, notice: event.target.checked ? current.notice ?? { title: '', text: '', start: now, end: now + 86_400_000, audience: 'all' } : null,
          })} />お知らせを掲載する
        </label>
        {draft.notice && <>
          <label className="grid gap-1 text-sm">見出し<input name="title" required maxLength={80} defaultValue={draft.notice.title} className="covo-field w-full" /></label>
          <label className="grid gap-1 text-sm">本文<textarea name="text" required maxLength={600} defaultValue={draft.notice.text} rows={4} className="covo-field w-full" /></label>
          <label className="grid gap-1 text-sm">掲載対象
            <select className="covo-field" name="audience" defaultValue={draft.notice.audience}><option value="all">全利用者</option><option value="test">テストユーザー</option></select>
          </label>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="grid gap-1 text-sm">開始（端末の時刻）<input name="start" type="datetime-local" required defaultValue={localTime(draft.notice.start)} className="covo-field min-w-0" /></label>
            <label className="grid gap-1 text-sm">終了（端末の時刻）<input name="end" type="datetime-local" required defaultValue={localTime(draft.notice.end)} className="covo-field min-w-0" /></label>
          </div>
        </>}
      </fieldset>
      <button type="submit" className="covo-secondary min-h-11" disabled={loading || busy || !!pending}>変更内容を確認</button>
    </form>}
    {pending && <form onSubmit={(event) => void save(event)} className="space-y-3 rounded-xl border border-[var(--dc-border-subtle)] p-3">
      <h3 ref={review} tabIndex={-1} className="font-semibold">運用設定の変更を確認</h3>
      <p className="text-sm">停止対象　{previewMaintenance?.map(([, label]) => label).join('、') || 'なし'}</p>
      {pending.data.maintenanceUntil && <p className="text-sm">解除予定　{new Date(pending.data.maintenanceUntil).toLocaleString('ja-JP')}</p>}
      <ul className="grid gap-1 text-sm sm:grid-cols-2">{Object.entries(rolloutLabels).map(([key, label]) => <li key={key}>
        {label} · {releaseLabels[pending.data.rollout[key as keyof ServiceOperations['rollout']]]}
      </li>)}</ul>
      <p className="text-sm">テスト対象　{pending.data.testers.length}アカウント</p>
      {!!previewMaintenance?.length&&<p className="text-sm">{maintenanceAudienceLabels[pending.data.maintenanceAudience??'all']}</p>}
      {current?.notice&&!pending.data.notice&&<p>お知らせの配信を停止します。</p>}
      {pending.data.notice && <div className="rounded-lg border border-[var(--dc-border-subtle)] p-2 text-sm">
        <p className="text-xs">掲載対象　{pending.data.notice.audience === 'test' ? 'テストユーザーのみ' : '全利用者'}</p>
        <p className="break-words font-semibold">{pending.data.notice.title}</p>
        <p className="whitespace-pre-wrap break-words">{pending.data.notice.text}</p>
        <p className="mt-1 text-xs text-[var(--dc-text-secondary)]">{new Date(pending.data.notice.start).toLocaleString('ja-JP')} 〜 {new Date(pending.data.notice.end).toLocaleString('ja-JP')}</p>
      </div>}
      <label className="grid gap-1 text-sm">変更理由（監査ログに記録）<input name="reason" maxLength={200} required className="covo-field w-full" /></label>
      {provider === 'password' && <label className="grid gap-1 text-sm">現在のパスワード
        <input name="password" required type="password" autoComplete="current-password" className="covo-field w-full" />
      </label>}
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy} className="covo-secondary min-h-11" onClick={() => setPending(undefined)}>戻る</button>
        <button type="submit" disabled={busy || !provider} className="covo-primary min-h-11">本人確認して反映</button>
      </div>
    </form>}
  </section>;
}
