import {VerifyEmailPage} from '../../../../src/components/VerifyEmailPage';
import {PublicContactCard} from '../../../../src/components/PublicContactCard';
import {LoginMethods} from '../../../../src/components/LoginMethods';
import { UserSettingsModal } from '../../../../src/components/UserSettingsModal';
import '../../../../src/internal.css';
import '../../../../src/workspace.css';
import { attachTouchMenus } from '../../../../src/utils/touchMenus';
import { ServerSettingsModal } from '../../../../src/components/ServerSettingsModal';
import { covoReducer, INITIAL_STATE } from '../../../../src/state/covoReducer';
import { useLastChat } from '../../../../src/hooks/useLastChat';
import { adminCommands } from './groupFixture';
import { AccountDeletionPanel } from '../../../../src/components/AccountDeletionPanel';
import { RegistrationGate } from '../../../../src/components/RegistrationGate';
import { ServiceStatusPanel } from '../../../../src/components/ServiceStatus';
import { defaultServiceStatus } from '../../../../src/types/serviceOperations';
import { PlatformConsole } from '../../../../src/components/PlatformConsole';
import { DiagnosticPreview } from '../../../../src/components/DiagnosticPreview';
import { sendDiagnostic } from '../../../../src/services/diagnosticsClient';
import { startDiagnostics } from '../../../../src/security/diagnostics';
import { auth } from './groupFixture';
import { ChatLockPanel } from '../../../../src/components/ChatLockPanel';
import { useChatLock } from '../../../../src/security/chatLock';
import { useChatAutoLock } from '../../../../src/security/chatAutoLock';
import { useEffect, useReducer, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { User } from 'firebase/auth';
import { SecureGroupChat } from '../../../../src/components/SecureGroupChat';
import { SecureMessageControls } from '../../../../src/components/SecureMessageControls';
import { HistoryTransfer } from '../../../../src/components/HistoryTransfer';
import { openHistoryBackup, sealHistoryBackup } from '../../../../src/crypto/historyBackup';
import { canRestoreDmBackup } from '../../../../src/crypto/historyBackup';
import { SecureDm } from '../../../../src/components/SecureDm';
import { dmInboxQa, dmUser } from './dmInboxFixture';
import { driver, groupUser, initialServer, setup } from './groupFixture';
import { DmAttachmentDraft } from '../../../../src/components/DmAttachmentDraft';
import { DmAttachmentCard } from '../../../../src/components/DmAttachmentCard';
import type { DmAttachment } from '../../../../src/crypto/dmAttachment';
import { parseAttachment } from '../../../../src/crypto/dmAttachment';
import { useAttachmentPreviewCache } from '../../../../src/hooks/useAttachmentPreviewCache';
import { AttachmentUnavailable } from '../../../../src/services/dmAttachmentClient';
import '../../../../src/index.css';

export function hasGroupPreview(message: string) {
  const attachment = parseAttachment(message);
  if (!attachment) throw new Error('Expected a test attachment');
  return new Promise<boolean>(resolve => {
    const root = createRoot(document.createElement('div'));
    function CacheProbe() {
      const cache = useAttachmentPreviewCache(groupUser, 'server/test-server/general', true);
      useEffect(() => {
        resolve(Boolean(cache?.get(attachment!)));
        queueMicrotask(() => root.unmount());
      }, [cache]);
      return null;
    }
    root.render(<CacheProbe />);
  });
}

function SettingsFixture() {
  const [visible, setVisible] = useState(false);
  return <><button type="button" onClick={() => setVisible(true)}>設定を開く</button>
    {visible && <UserSettingsModal state={{...INITIAL_STATE,appMode:'firebase'}} initialTab="account"
      firebaseUser={auth.currentUser as unknown as User}
      dispatch={action => { if (action.type === 'SET_MODAL' && !action.modal) setVisible(false); }} />}
  </>;
}

function LastChatFixture() {
  const query = new URLSearchParams(location.search);
  const uid = query.get('account') ?? 'test-user';
  const withComposer = query.has('withComposer');
  const [state, dispatch] = useReducer(covoReducer, { ...INITIAL_STATE, currentUserId: uid, servers: [], dmThreads: [], friends: [],
    activeNav: 'dm', dmSubView: 'friends' });
  const [blocksReady, setBlocksReady] = useState(false);
  const { restored, cancelRestore } = useLastChat('fixture', uid, state, dispatch, { dm: true, groups: true, blocksReady });
  const thread = withComposer ? 'local__peer' : 'dm-test';
  return <main className={query.has('sameChatAccount') ? 'flex h-dvh flex-col overflow-hidden' : undefined}>
    <p data-testid="location">{state.activeNav === 'server' ? state.activeServerId + '/' + state.activeChannelId
      : typeof state.dmSubView === 'object' ? state.dmSubView.threadId : 'フレンド'}</p>
    <p data-testid="restored">{String(restored)}</p>
    <button onClick={() => {
      dispatch({ type: 'SET_SERVERS', servers: [{ ...initialServer, channels: [
        { id: 'welcome', serverId: initialServer.id, name: '案内', type: 'text', categoryId: 'default' },
        { id: 'general', serverId: initialServer.id, name: '雑談', type: 'text', categoryId: 'default' },
      ] }] });
      dispatch({ type: 'SET_DM_THREADS', dmThreads: [{ id: thread, userId: 'peer', unreadCount: 2 }] });
    }}>会話一覧を受信</button>
    <button onClick={() => setBlocksReady(true)}>ブロック一覧を受信</button>
    <button onClick={() => {
      dispatch({ type: 'SET_FRIEND_RELATIONS', relations: [{ userId: 'peer', type: 'blocked' }] });
      setBlocksReady(true);
    }}>相手をブロック済み</button>
    <button onClick={() => { cancelRestore(); dispatch({ type: 'SELECT_CHANNEL', serverId: initialServer.id, channelId: 'general' }); }}>雑談を開く</button>
    <button onClick={() => { cancelRestore(); dispatch({ type: 'SELECT_HOME', subView: { threadId: thread } }); }}>DMを開く</button>
    {withComposer && state.activeNav === 'server' && <SecureGroupChat server="test-server" channel="general" serverName="Covo QA"
      name="雑談" serverState={state.servers[0]!} user={groupUser as User} profiles={{}} legacy={[]}
      menu={() => undefined} loadProfiles={async () => undefined} />}
    {withComposer && state.activeNav === 'dm' && typeof state.dmSubView === 'object' && <SecureDm
      user={dmUser as User} name="DM受信テスト" peerId="peer" thread={thread} profiles={{}} legacy={[]}
      blocked={state.friends.some((item) => item.type === 'blocked')} menu={() => undefined} />}
  </main>;
}

function Fixture() {
  const [sendingPaused, setSendingPaused] = useState(false);
  const [chatOpen, setChatOpen] = useState(true);
  const [serverState, setServer] = useState(initialServer);
  useEffect(() => { setup(setServer); return attachTouchMenus(); }, []);
  const bubbles = new URLSearchParams(location.search).has('bubbles');
  return <div className="flex h-dvh" data-bubbles={bubbles || undefined}>
    <button type="button" onClick={() => setChatOpen((open) => !open)}>{chatOpen ? '会話を閉じる' : '会話を開く'}</button>
    <button type="button" onClick={() => setSendingPaused((value) => !value)}>投稿制限切替</button>
    {chatOpen && <SecureGroupChat sendingPaused={sendingPaused} server="test-server" channel="general" serverName={serverState.name} name="雑談"
      enterToSend={!new URLSearchParams(window.location.search).has('multiline')}
      serverState={serverState} user={groupUser as User} profiles={{}} legacy={[]}
      menu={() => undefined} loadProfiles={async () => undefined} />}
  </div>;
}
Object.assign(window, { groupQA: driver });
Object.assign(window, { dmInboxQa });
function AttachmentFixture() {
  const [state, setState] = useState<{ file: File; revision: number }>();
  const [sent, setSent] = useState<File>();
  return <main className="covo-surface covo-composer relative w-full p-4">
    <input type="file" aria-label="確認用ファイル" onChange={(event) => {
      const file = event.currentTarget.files?.[0];
      event.currentTarget.value = '';
      if (file) { setSent(undefined); setState((previous) => ({ file, revision: (previous?.revision ?? 0) + 1 })); }
    }} />
    {state && <DmAttachmentDraft key={state.revision} file={state.file} busy={false} locked={false}
      onSend={(file) => { Object.assign(window, { attachmentFixtureResult: file }); setSent(file); }} onRemove={() => setState(undefined)} />}
    {sent && <output aria-label="送信内容">{sent.name}:{sent.size}:{sent.type}</output>}
  </main>;
}

const previewQA = { reads: 0 };
Object.assign(window, { previewQA });

function sampleWav() {
  const samples = 8_820;
  const bytes = new Uint8Array(44 + samples * 2);
  const view = new DataView(bytes.buffer);
  for (const [offset, tag] of [[0, 'RIFF'], [8, 'WAVEfmt '], [36, 'data']] as const) {
    bytes.set(new TextEncoder().encode(tag), offset);
  }
  view.setUint32(4, bytes.length - 8, true);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 44_100, true);
  view.setUint32(28, 88_200, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  view.setUint32(40, samples * 2, true);
  return String.fromCharCode(...bytes);
}

function AttachmentPreviewFixture() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const png = atob(canvas.toDataURL('image/png').split(',')[1]);
  canvas.width = 420;
  canvas.height = 1500;
  const portrait = atob(canvas.toDataURL('image/png').split(',')[1]);
  const items = [
    { name: 'sample.html', content: '<script>document.body.dataset.attachmentExecuted = 1</script>' },
    { name: 'sample.png', content: png },
    { name: 'portrait.png', content: portrait },
    { name: 'sample.wav', content: sampleWav() },
    { name: 'sample.mp4', external: '/test-video.mp4', content: '' },
    { name: 'broken.mp4', content: 'not a video' },
    { name: 'archive.zip', content: 'download only' },
    { name: 'expired.txt', expiresAt: Date.now() - 1000, content: '' },
    { name: 'legacy.txt', missing: true, content: '' },
  ];
  return <main className="dc-theme-surface relative grid gap-2 p-4">
    {items.map(({ name, expiresAt, content, missing, external }) => (
      <DmAttachmentCard key={name} attachment={{ name, expiresAt, bytes: content.length } as DmAttachment}
        download={async () => {
          previewQA.reads++;
          if (external) return (await fetch(external)).arrayBuffer();
          if (missing) throw new AttachmentUnavailable(404);
          return Uint8Array.from(content, (char) => char.charCodeAt(0)).buffer;
        }} />
    ))}
  </main>;
}

function AdminFixture() {
  const guild = INITIAL_STATE.servers[0];
  return <ServerSettingsModal state={{ ...INITIAL_STATE, appMode: 'firebase' }} server={guild} dispatch={() => undefined} />;
}
Object.assign(window, { adminCommands });
function LockFixture() {
  const user = auth.currentUser as unknown as User;
  const marker = useChatLock(user.uid);
  const failed = useChatAutoLock(user.uid, marker);
  if (failed) return <p role="alert">保存に失敗しました</p>;
  return <>
    <ChatLockPanel key={marker ?? 'unlocked'} user={user} marker={marker} />
    {!marker && <Fixture />}
  </>;
}
import {ChatTimeline} from '../../../../src/components/ChatTimeline';
import {acknowledgeVisible} from '../../../../src/services/pushService';
import {createRef} from 'react';
function PushFixture(){
  const lines=Array.from({length:12},(_,index)=>({
    id:crypto.randomUUID(),index,confirmedAt:Date.now()-(index===10?60000:0)
  }));
  const scroll=createRef<HTMLDivElement>();
  return <div className="covo-history" style={{height:240,overflow:'auto','--covo-message-gap':'0px'} as React.CSSProperties} ref={scroll}>
    <ChatTimeline lines={lines} own={row=>row.index===11} prefix="push" roomKey="push"
      scroll={scroll} handle={createRef()} render={row=><div style={{height:60}}>private {row.index}</div>}
      onVisible={rows=>acknowledgeVisible(auth.currentUser as any,rows.map(r=>r.id),true)}/>
  </div>;
}
const fixtureMode = new URLSearchParams(location.search);
if(fixtureMode.has('both'))Object.assign(auth.currentUser!,{email:'local@example.test',providerData:[{providerId:'password'},{providerId:'google.com'}]});
if(fixtureMode.has('manual'))Object.assign(auth.currentUser!,{emailVerified:false});
if(fixtureMode.has('methods'))Object.assign(auth.currentUser!,{email:'local@example.test',providerData:[{providerId:fixtureMode.has('password')?'password':'google.com'}]});
const fixtureStart = Date.now() + 1000;
if (fixtureMode.has('diagnostics')) startDiagnostics();
if(fixtureMode.has('pushRead')){
  const dialog=document.createElement('dialog');
  document.body.append(dialog);
  dialog.showModal();
}
function HistoryFileFixture() {
  const [fileKey] = useState(()=>crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']));
  const key = () => fileKey;
  const [body,setBody] = useState('');
  const [newer,setNewer] = useState(false);
  const checkpoint = {linked:false,head:'test-head',legacy:null};
  return <>
    <button type="button" onClick={()=>{setBody('');setNewer(true);}}>保存後に取り消す</button>
    <div>{body}</div>
    <HistoryTransfer backup={{
      save:()=>sealHistoryBackup(key,'test-room',checkpoint,[{id:'test-head',author:'test',text:'復元する本文',confirmedAt:Date.now()}]),
      restore:async file=>{
        const recovered = await openHistoryBackup(key,'test-room',file);
        if (!canRestoreDmBackup(recovered.checkpoint,{...checkpoint,head:newer?'later-head':checkpoint.head})) throw Error('history-changed');
        if (body) return 0;
        setBody(recovered.lines[0].text);
        return recovered.lines.length;
      },
    }} />
  </>;
}
createRoot(document.getElementById('root')!).render(fixtureMode.has('historyFile') ? <HistoryFileFixture /> : fixtureMode.has('lastChat') ? <LastChatFixture /> : fixtureMode.has('pushRead') ? <PushFixture/> : fixtureMode.has('lock') ? <LockFixture /> : fixtureMode.has('dmSync') ? <div className="flex h-dvh">
  <SecureDm user={dmUser as User} name="DM受信テスト" peerId="peer" thread="local__peer" profiles={{}} legacy={[]}
    blocked={false} menu={() => {}} />
</div> : fixtureMode.has('preview') ? <AttachmentPreviewFixture />
  : fixtureMode.has('attachments') ? <AttachmentFixture /> : fixtureMode.has('admin') ? <AdminFixture />
  : fixtureMode.has('serviceNotice') ? <ServiceStatusPanel full title="ただいまメンテナンス中です"
    status={{ ...defaultServiceStatus(), tester: true, notice: { audience: 'test', start: fixtureStart, end: fixtureStart + 1000 } }} />
  : fixtureMode.has('verifyEmail') ? <VerifyEmailPage code={fixtureMode.has('invalid')?'invalid':'fixture'}/>
  : fixtureMode.has('accountDeletion') ? <main className="p-3"><AccountDeletionPanel user={auth.currentUser as unknown as User} /></main>
  : fixtureMode.has('methods') ? <LoginMethods user={auth.currentUser as unknown as User}/>
  : fixtureMode.has('registration') ? <RegistrationGate user={auth.currentUser as unknown as User}
    status={{ mode: 'approval', admitted: fixtureMode.has('suspended'), requested: !fixtureMode.has('suspended') && !fixtureMode.has('manual'),
      restrictions: { revision: 0, mode: fixtureMode.has('suspended') ? 'suspended' : 'active', until: fixtureStart, warning: '', limits: {} } }}
    update={async(op,code)=>{
      const response=await fetch('/test-platform/registration',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({op,code})});
      if(!response.ok)throw Error('denied');
    }} />
  : fixtureMode.has('report') ? <main className="p-3"><article className="covo-message">
    <SecureMessageControls pinned={false} busy={false} readOnly onReply={() => {}} onPin={() => {}} onReact={() => {}}
      onReport={() => ({ user: auth.currentUser as unknown as User, room: { kind: 'dm', thread: 'me__peer' },
        target: { id: 'target', author: 'peer', excerpt: '通報対象の本文' },
        context: [{ id: 'selected', author: 'me', excerpt: '選んだ前の文脈' }, { id: 'excluded', author: 'peer', excerpt: '送らない後の文脈' }] })} />
  </article></main>
  : fixtureMode.has('contactCard') ? <ContactFixture/>
  : fixtureMode.has('platformSettings') ? <SettingsFixture />
  : fixtureMode.has('platform') ? <PlatformConsole user={auth.currentUser as unknown as User} />
  : fixtureMode.has('diagnostics') ? <main className="p-3"><DiagnosticPreview onSubmit={fixtureMode.has('send')
    ? (submission, signal) => sendDiagnostic(auth.currentUser as unknown as User, submission, signal) : undefined} /></main> : <Fixture />);

function ContactFixture(){
  const [ready,setReady]=useState(false);
  useEffect(()=>{
    void (async()=>{
      const {createDeviceVault}=await import('../../../../src/crypto/deviceKeys');
      const {openDeviceVaultStore}=await import('../../../../src/crypto/deviceStore');
      auth.currentUser.uid='pending';
      const vault=await createDeviceVault('pending','local browser fixture password');
      await openDeviceVaultStore('demo-covo-ui-(default)').add({...vault,registered:true});
      setReady(true);
    })();
  },[]);
  return ready?<PublicContactCard user={auth.currentUser as unknown as User}/>:null;
}

if(fixtureMode.has('platform'))Object.assign(window,{async prepareTestSigner(register=true){
  const {createDeviceVault}=await import('../../../../src/crypto/deviceKeys');
  const {openDeviceVaultStore}=await import('../../../../src/crypto/deviceStore');
  const {localSigner}=await import('../../../../src/crypto/contactSignerStore');
  const {contactSigners}=await import('../../../../src/crypto/contactSigners');
  const uid=auth.currentUser.uid,namespace='demo-covo-ui-(default)';
  if(!await openDeviceVaultStore(namespace).read(uid)){
    const vault=await createDeviceVault(uid,'local browser admin fixture');
    await openDeviceVaultStore(namespace).add({...vault,registered:true});
  }
  if(!register)return;
  const local=await localSigner(JSON.stringify([location.origin,namespace]),uid,true);
  (contactSigners as any[]).push(local!.signer);
  return local!.signer;
}});
