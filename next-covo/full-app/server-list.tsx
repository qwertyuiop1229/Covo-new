import {confirmPlatformUser,platformReauthentication} from './control';
import type {FormEvent} from 'react';
import {PlatformServerAdministration} from '../../src/components/PlatformServerAdministration';
import {PlatformServerDeletion} from '../../src/components/PlatformServerDeletion';
import {useEffect,useState} from 'react';
import {ChevronRight} from 'lucide-react';
import type {User} from 'firebase/auth';
import {requestPlatform} from './control';
import {PlatformServerEditor} from '../../src/components/PlatformManagement';
import type {PlatformCapabilities,PlatformServerState} from '../../src/types/platformControl';
interface ServerPage {
  servers: { id: string; name: string; ownerId: string | null; memberCount: number | null; deleting: boolean;
    suspended?: boolean; management?: PlatformServerState }[];
  next: string | null;
  canModerate: boolean;
  capabilities?: PlatformCapabilities;
  canManageServers?: boolean;
  canSuspendServers?: boolean;
  canAdministerServers?: boolean;
  canDeleteServers?: boolean;
}
export function ServerList({user}:{user:User}){
 const [administration,setAdministration]=useState<string>(),[deletion,setDeletion]=useState<string>();
 const [page,show]=useState<ServerPage>(),[cursor,go]=useState(''),[reload,setReload]=useState(0),[notice,setNotice]=useState<string>();
 const [serverEditor,setServerEditor]=useState<{id:string,mode:'overview'|'suspension'}>();
 const editedServer=page?.servers.find(s=>s.id===serverEditor?.id);
 const [selected,setSelected]=useState<string>(),[busy,setBusy]=useState(false),[failure,setFailure]=useState<string>();
 const provider=platformReauthentication(user);
  async function remove(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!page?.canModerate || !selected || busy) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const operation = {
      op: 'platformModerateMessage' as const, channel: String(data.get('channel') ?? '').trim(),
      target: String(data.get('target') ?? '').trim(), reason: String(data.get('reason') ?? '').trim(),
    };
    setNotice(undefined);
    setFailure(undefined);
    setBusy(true);
    try {
      await confirmPlatformUser(user, String(data.get('password') ?? ''));
      await requestPlatform(user,'messageDelete/'+selected,AbortSignal.timeout(12000),{...operation,requestId:crypto.randomUUID()});
      form.reset();
      setSelected(undefined);
      setNotice('対応端末でメッセージを非表示にする更新を記録しました。');
    } catch {
      setFailure('削除を確定できませんでした。本人確認、運営権限、対象IDを確認してください。');
    } finally {
      const field = form.elements.namedItem('password');
      if (field instanceof HTMLInputElement) field.value = '';
      setBusy(false);
    }
  }
 function navigate(c:string){go(c);setAdministration(undefined);setDeletion(undefined);setServerEditor(undefined);show(undefined)}
 useEffect(()=>{
  const c=new AbortController();
  void requestPlatform(user,'servers?control=1&after='+encodeURIComponent(cursor),c.signal).then(r=>{if(!c.signal.aborted)show(r)}).catch(()=>{if(!c.signal.aborted)setNotice('サーバー一覧を取得できませんでした。')});
  return ()=>c.abort();
 },[user,cursor,reload]);
 return <>{failure&&<p role="alert">{failure}</p>}{notice&&<p role="status">{notice}</p>}
      {page && <section className="covo-section space-y-3" aria-labelledby="platform-servers">
        <div className="flex items-center justify-between gap-2">
          <div><h2 id="platform-servers" className="font-bold">サーバー一覧</h2>
            <p className="control-help">サーバーを選び、チャンネル・ロール・利用状態を管理できます。</p></div>
          {!selected && !serverEditor && !administration && !deletion && <button type="button" className="covo-secondary min-h-11"
            onClick={() => { navigate(cursor); setReload((count) => count + 1); }}>一覧を更新</button>}
        </div>
        {page.servers.length === 0 && <p className="next-control-empty text-sm">表示できるサーバーはありません。</p>}
        <ul className="divide-y divide-[var(--dc-border-subtle)]">
          {page.servers.map((server) => <li key={server.id} className="control-server-row">
            <div className="min-w-0">
              <p className="break-words font-semibold">{server.name}</p>
              {(server.deleting || server.suspended) && <span className="control-tag" data-tone="warning">{server.deleting ? '削除処理中' : '利用停止中'}</span>}
              <p className="break-all text-xs text-[var(--dc-text-secondary)]">
                ID {server.id}{server.memberCount !== null && ' · メンバー ' + server.memberCount + '人'}
              </p>
              {server.ownerId && <p className="break-all text-xs text-[var(--dc-text-secondary)]">オーナーID {server.ownerId}</p>}
            </div>
                    {!selected && !serverEditor && !administration && !deletion && <div className="flex flex-wrap gap-2">
              {page.canModerate && <button type="button" className="covo-secondary min-h-11"
                disabled={busy} onClick={() => { setSelected(server.id); setFailure(undefined); setNotice(undefined); }}>メッセージ削除</button>}
              {!server.suspended&&server.management && page.canManageServers && <button type="button" className="covo-secondary min-h-11"
                onClick={() => setServerEditor({ id: server.id, mode: 'overview' })}>サーバー情報を編集</button>}
              {server.management && page.canSuspendServers && <button type="button" className="covo-secondary min-h-11"
                onClick={() => setServerEditor({ id: server.id, mode: 'suspension' })}>{server.suspended ? '利用停止を解除' : '利用停止'}</button>}
              {page.canAdministerServers && !server.suspended && <button type="button" className="covo-secondary min-h-11"
                onClick={() => setAdministration(server.id)}>チャンネル・ロール管理</button>}
              {page.canDeleteServers && <button type="button" className="covo-secondary min-h-11"
                onClick={() => setDeletion(server.id)}>{server.deleting ? '削除状況' : 'サーバー削除'}</button>}
            </div>}
          </li>)}
        </ul>
        {selected && <form key={selected} className="grid gap-3 rounded-xl border border-[var(--dc-border-subtle)] p-4" onSubmit={remove}>
          <h3 className="break-all font-semibold">メッセージ削除 · {selected}</h3>
          <p className="text-sm text-[var(--dc-text-secondary)]">投稿IDを指定し、理由を記録します。理由に会話本文を含めないでください。</p>
          <label className="grid gap-1 text-sm">チャンネルID<input className="covo-field w-full" name="channel" maxLength={128} required disabled={busy} /></label>
          <label className="grid gap-1 text-sm">メッセージID<input className="covo-field w-full" name="target" maxLength={36} required disabled={busy} /></label>
          <label className="grid gap-1 text-sm">削除理由<input className="covo-field w-full" name="reason" maxLength={200} required disabled={busy} /></label>
          {provider === 'password' && <label className="grid gap-1 text-sm">ログインパスワード<input className="covo-field w-full"
            name="password" type="password" autoComplete="current-password" required disabled={busy} /></label>}
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" className="covo-secondary min-h-11" disabled={busy} onClick={() => setSelected(undefined)}>キャンセル</button>
            <button type="submit" className="covo-primary min-h-11" disabled={busy}>本人確認して削除</button>
          </div>
        </form>}
        {serverEditor && editedServer?.management && <PlatformServerEditor
          key={serverEditor.id + ':' + serverEditor.mode} user={user} id={editedServer.id} state={editedServer.management}
          mode={serverEditor.mode} onClose={() => setServerEditor(undefined)} onRefresh={(message) => {
            setNotice(message || undefined);
            navigate(cursor);
            setReload((count) => count + 1);
          }} />}
{administration && <PlatformServerAdministration user={user} key={administration} server={administration}
          onClose={(refresh) => {
            if (!refresh) { setAdministration(undefined); return; }
            navigate(cursor); setReload((count) => count + 1);
          }} />}
        {deletion && <PlatformServerDeletion user={user} key={deletion} server={deletion}
          onClose={(refresh) => {
            if (!refresh) { setDeletion(undefined); return; }
            navigate(cursor); setReload((count) => count + 1);
          }} />}
        {!selected && !serverEditor && !administration && !deletion && <div className="flex flex-wrap gap-2">
          {cursor && <button type="button" className="covo-secondary min-h-11" onClick={() => navigate('')}>先頭に戻る</button>}
          {page.next && <button type="button" className="covo-secondary inline-flex min-h-11 items-center gap-2"
            onClick={() => navigate(page.next ?? '')}>次の25件<ChevronRight size={17} /></button>}
        </div>}
 </section>}
 </>
}
