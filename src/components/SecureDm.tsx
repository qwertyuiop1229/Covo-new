import {checkFirst,type Proof} from '../crypto/contactProof';
import {PlatformControlError,requestSecurity,requestWithTimeout} from '../services/securityApiClient';
import {ContactQr} from './ContactQr';
import {peerTrust,singleStatus} from '../crypto/peerTrust';
import {hasLoginProof} from '../sessionAdmission';
import { acknowledgeVisible } from '../services/pushService';
import { HistoryTransfer } from './HistoryTransfer';
import type { BackupKey } from '../crypto/historyBackup';
import type { dmHistoryBackup } from '../services/historyBackup';
import { LinkedRosterUpdateRequired, openLinkedStore } from '../crypto/linkedDm';
import { connectLinkedDm } from '../services/linkedDmClient';
import { signalDm } from '../services/pushService';
import { SecureMessageControls, SecurePins, SecureReactions, SecureReplyDraft, SecureReplyLink } from './SecureMessageControls';
import { encodeSecureMessageAction, readSecureMessageActions, replyTextLimit } from '../utils/secureMessageActions';
import { ChatEmojiPicker, ChatEmojiText, EmojiComposer, focusChatComposer, insertChatEmoji } from './ChatEmojiPicker';
import { AttachmentBatchDraft, AttachmentBatchPicker } from './DmAttachmentDraft';
import { DmAttachmentCard } from './DmAttachmentCard';
import { useAttachmentPreviewCache } from '../hooks/useAttachmentPreviewCache';
import { parseAttachments, type DmAttachment } from '../crypto/dmAttachment';
import { useAttachmentComposer } from '../hooks/useAttachmentComposer';
import { attachmentUploadEnabled, dmAttachmentClient } from '../services/dmAttachmentClient';
import { submitOnComposerEnter } from '../utils/chatComposer';
import { ChatTimeline, type TimelineHandle } from './ChatTimeline';
import { SecureMessageSearch } from './SecureMessageSearch';
import { AvatarWithStatus } from './AvatarWithStatus';
import type { User as CovoProfile } from '../types/covo';
import { AtSign, ArrowLeft, SendHorizontal, ShieldCheck, ShieldAlert } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { User } from 'firebase/auth';
import { auth, db, firebaseConfig } from '../firebase';
import { openDeviceVaultStore } from '../crypto/deviceStore';
import { accountKeyFingerprint } from '../crypto/deviceKeys';
import { createOlmConversation, DM_SEND_QUEUE_LIMIT, loadOlm, openOlmStore, type DmLine, type OlmBundle, type OlmStore } from '../crypto/olmDm';
import { clearSessionDeviceKeys, openActiveDmConnection, openSessionDeviceKeys } from '../services/deviceLifecycleClient';
import { createOlmDmDirectory, ensureOlmIdentity, OlmDmAccessError, OlmPeerChangedError } from '../services/firestoreOlmDm';
import { ChatDeviceGate, deviceAccessMessage } from './ChatDeviceGate';
import { rememberedDeviceStore } from '../crypto/rememberedDevice';
import { securityConfigured } from '../services/securityApiClient';
import { readChatLock } from '../security/chatLock';
import { useLocalChatDraft } from '../hooks/useLocalChatDraft';
import { useReadReceipts } from '../hooks/useReadReceipts';
import { ReadReceipt } from './ReadReceipt';

const namespace = `${firebaseConfig.projectId}-${firebaseConfig.firestoreDatabaseId ?? '(default)'}`;
const contactScope=JSON.stringify([location.origin,namespace]);
const button = 'covo-primary';
const input = 'rounded-lg border border-[var(--dc-border-subtle)] bg-[var(--dc-bg-input)] px-3 py-2 text-sm';
const isWaiting = (line: DmLine) => line.delivery === 'queued' || line.delivery === 'pending';
const sessionChecks = new WeakMap<User, Promise<void>>();
const resumeChecks = new WeakMap<User, Promise<void>>();
const recheckAfterAwayMs = 5 * 60_000;

function verifyDmSession(user: User, resume = false) {
  const checks = resume ? resumeChecks : sessionChecks;
  const pending = checks.get(user);
  if (pending) return pending;
  const check = requestWithTimeout<void>(user, resume ? 'session/resume' : 'session', new AbortController().signal).catch(async (error) => {
    if (error instanceof PlatformControlError && error.status === 401 && auth.currentUser === user) {
      await auth.signOut();
    }
    throw error;
  }).finally(() => checks.delete(user));
  checks.set(user, check);
  return check;
}

export function SecureDm({ user, peerId, thread, name, profiles, legacy, blocked, sendRestricted = false, attachmentRestricted = false, reportingAllowed = true, menu, onOpenSecurity, enterToSend = true }: {
  user: User; peerId: string; thread: string; name: string; profiles: Record<string, CovoProfile>; legacy: React.ReactNode; blocked: boolean; menu: () => void; enterToSend?: boolean;
  onOpenSecurity?: () => void;
  sendRestricted?: boolean; attachmentRestricted?: boolean; reportingAllowed?: boolean;
}) {
  const [linked,setLinked]=useState<Awaited<ReturnType<typeof connectLinkedDm>>>();
  const [preparing,setPreparing]=useState<{message:string;retry:()=>Promise<void>}>();
  const release=useRef<()=>void>(undefined);
  const refreshLinked=useRef<(minimum: LinkedRosterUpdateRequired)=>Promise<void>>(undefined);
  const refreshInbox=useRef<()=>void>(undefined);
  const [rosterRefreshing,setRosterRefreshing]=useState(false);
  const storeRef = useRef<OlmStore | null>(null);
  const deliveryLock = JSON.stringify([namespace, user.uid, thread, 'dm-delivery']);
  const mounted = useRef(true);
  const resumeBlocked = useRef(false);
  const retryResume = useRef<() => void>(undefined);
  const [resumeStatus, setResumeStatus] = useState<'ready'|'offline'|'checking'|'failed'>('ready');
  const contactRequest=useRef<AbortController|null>(null);
  function lookupFirst(fingerprint:string){
    return checkFirst(contactScope,peerId,fingerprint,async()=>{
      if(!mounted.current || blocked || sendRestricted || readChatLock(user.uid))throw Error();
      const controller=new AbortController();
      contactRequest.current?.abort();
      contactRequest.current=controller;
      const timer=setTimeout(()=>controller.abort(),3500);
      try{
        const data=await requestSecurity<{proof:Proof}>(user,'platform/access',controller.signal,{op:'peerConfirmation',uid:peerId});
        return data.proof;
      }finally{clearTimeout(timer);}
    });
  }
  const gate = useRef(false);
  const messagePrefix = useId();
  const messageInput = useRef<HTMLTextAreaElement>(null);
  const saving = useRef(false);
  const draining = useRef(false);
  const paused = useRef(false);
  // Restored outbound messages require an explicit retry in this chat session.
  const resumeQueued = useRef(false);
  const queuedVersion = useRef(0);
  const reconnectedDuringSend = useRef(false);
  const [savingText, setSavingText] = useState(false);
  const [queueSending, setQueueSending] = useState(false);
  const lastMessage = useRef<HTMLDivElement>(null);
  const timeline = useRef<TimelineHandle>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const historySignal = useRef<BroadcastChannel | null>(null);
  const [store, setStore] = useState<OlmStore | null>(null);
  const [peer, setPeer] = useState<OlmBundle | null>(null);
  const [fingerprints, setFingerprints] = useState({ own: '', peer: '' });
  const [confirmed, setConfirmed] = useState(false);
  const expectedSignature=useRef<string|null>(null);
  const [peerKeyChanged, setPeerKeyChanged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [inboxStatus, setInboxStatus] = useState<'syncing' | 'ready' | 'failed'>('syncing');
  const [inboxAttempt, retryInbox] = useState(0);
  const [replyId, setReplyId] = useState<string>();
  const [draft, setDraft, draftStorageFailed] = useLocalChatDraft(namespace, user.uid, 'dm/' + thread, confirmed && !blocked);
  const [removing, setRemoving] = useState<string>();
  const [optimisticReaction, setOptimisticReaction] = useState<DmLine>();
  const [lines, setLines] = useState<DmLine[]>([]);
  const backupCredentials = useRef<{deviceId:string;signer:CryptoKey;key:BackupKey}>(undefined);
  const [connection, setConnection] = useState<{ database: typeof db; epoch: number; deviceUser?: User } | null>(null);
  const receipts = useReadReceipts(securityConfigured && confirmed && !blocked && resumeStatus === 'ready' && inboxStatus === 'ready'
    ? connection?.database : undefined, 'dmThreads/' + thread + '/readReceipts', user.uid);
  const attachments = useMemo(() => dmAttachmentClient(user, connection?.deviceUser, thread), [user, connection?.deviceUser, thread]);
  const previewCache = useAttachmentPreviewCache(user, 'dm/' + thread, !!connection && confirmed && !blocked && inboxStatus === 'ready');
  const fileDraft = useAttachmentComposer(attachmentUploadEnabled && !attachmentRestricted && !sendRestricted && confirmed && !blocked, setError);
  const interactions = useMemo(() => readSecureMessageActions(lines, (line) => line.sender,
    removing ? [removing] : undefined, optimisticReaction), [lines, removing, optimisticReaction]);
  useEffect(() => {
    if (!previewCache || !interactions.removed.size) return;
    for (const line of lines) if (interactions.removed.has(line.id)) {
      for (const file of parseAttachments(line.text)) previewCache.evict(file);
    }
  }, [previewCache, interactions.removed, lines]);
  const displayedLines = useMemo(() => (inboxStatus === 'ready' ? interactions.messages : []).map((line) => {
    const files = parseAttachments(line.text);
    return { ...line, files, text: files.length ? files.map(file => file.name).join('、') : line.text };
  }), [inboxStatus, interactions]);
  const displayName = (uid: string) => uid === user.uid ? '自分' : name;
  const confirmedLines = displayedLines.filter((line) => !line.delivery);
  const waiting = lines.filter(isWaiting);
  const sendingId = queueSending ? waiting[0]?.id : undefined;
  const byId = new Map(confirmedLines.map((line) => [line.id, line]));
  const reply = replyId ? byId.get(replyId) : undefined;
  const pins = Array.from(interactions.pins.keys()).reverse().flatMap((id) => {
    const line = byId.get(id);
    return line ? [{ id, label: displayName(line.sender) + ' · ' + line.text }] : [];
  });
  function react(target: string, emoji: string) {
    const on = !interactions.reactions.get(target)?.get(emoji)?.has(user.uid);
    const text = encodeSecureMessageAction({ type: 'reaction', target, emoji, on });
    submitAction(text, { id: crypto.randomUUID(), text, sender: user.uid });
  }
  function pin(target: string) {
    submitAction(encodeSecureMessageAction({ type: 'pin', target, on: !interactions.pins.has(target) }));
  }
  function removeLine(line: DmLine, retract: boolean, files: DmAttachment[] = []) {
    if (!conversation || !confirmed || (retract && (blocked || line.sender !== user.uid))) return;
    if (retract && pendingOperation()) return;
    void run(async () => {
      setRemoving(line.id);
      try {
        if (retract) {
          for (const file of files) {
            await attachments.remove(file, AbortSignal.timeout(25_000));
            previewCache?.evict(file);
          }
          await sendOutsideQueue(encodeSecureMessageAction({ type: 'retract', target: line.id }));
        }
        else await conversation.hide(line.id);
      } finally {
        const next = await conversation.lines().catch(() => undefined);
        if (mounted.current) {
          if (next) updateQueue(next);
          setRemoving(undefined);
        }
      }
    }, retract ? '送信取り消しを確認できませんでした。接続を確認して「送信を再確認」を押してください。' : 'この端末の履歴を更新できませんでした。');
  }
  function jumpToMessage(id: string) {
    timeline.current?.jump(id);
  }
  const directory = useMemo(() => createOlmDmDirectory(connection?.database ?? db, user.uid,
    () => hasLoginProof(user) && auth.currentUser === user && !readChatLock(user.uid)), [connection, user]);
  const transport = useMemo(() => {
    if (linked || !peer || !connection) return null;
    const transport = directory.conversation(thread, peer, connection.epoch);
    const send = transport.send.bind(transport);
    transport.send = async (envelope, first, notify=true) => {
      await send(envelope, first);
      if(notify) signalDm(user, thread, envelope.recipient, envelope.id);
    };
    const device = connection.deviceUser;
    if (device) transport.submitHistory = async ids => {
      const { submitDmHistory } = await import('../services/submitDmHistory');
      await submitDmHistory(user, device, thread, ids);
    };
    return transport;
  },
    [directory, peer, thread, connection, user, linked]);
  const legacyRoom = useMemo(() => store && peer && transport ? createOlmConversation(store, transport, thread, peer) : null,
    [store, peer, transport, thread]);
  const conversation=linked??legacyRoom;
  const sendPermission = useRef<typeof conversation>(null);
  useLayoutEffect(() => {
    sendPermission.current = confirmed && !blocked && !sendRestricted ? conversation : null;
    return () => { sendPermission.current = null; };
  }, [confirmed, blocked, sendRestricted, conversation]);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; contactRequest.current?.abort(); release.current?.(); storeRef.current?.close(); storeRef.current = null; };
  }, []);
  const [proofFailed,setProofFailed]=useState(false);
  useEffect(()=>{
    setProofFailed(false);
    if(!linked || blocked || sendRestricted || peerKeyChanged) return;
    if(confirmed){void linked.publishProof();return;}
    let stop:(()=>void)|undefined;
    const update=()=>{
      if(document.hidden){stop?.();stop=undefined;return;}
      stop??=linked.watchProof(()=>setConfirmed(true),()=>setProofFailed(true));
    };
    update();
    document.addEventListener('visibilitychange',update);
    return ()=>{stop?.();document.removeEventListener('visibilitychange',update);};
  },[linked,confirmed,blocked,sendRestricted,peerKeyChanged]);
  const lastQueued = waiting.at(-1)?.id;
  useLayoutEffect(() => {
    if (lastQueued && inboxStatus === 'ready') {
      if (timeline.current) timeline.current.latest();
      else lastMessage.current?.scrollIntoView({ block: 'nearest' });
    }
  }, [lastQueued, inboxStatus]);

  useEffect(() => {
    if(linked && confirmed){
      let active=true;
      setInboxStatus('syncing');
      let stop:(()=>void)|undefined;
      let refreshing=false;
      let attempting=false;
      const refresh=(reason:LinkedRosterUpdateRequired)=>{
        sendPermission.current=null;
        refreshing=true;
        setRosterRefreshing(true);
        stop?.();stop=undefined;
        const attempt=()=>{
          const reconnect=refreshLinked.current;
          if(!reconnect || attempting)return;
          attempting=true;
          setInboxStatus('syncing');
          void reconnect(reason).catch(error=>{
            if(!active)return;
            if(error instanceof OlmDmAccessError)closeDmAccess();
            else setInboxStatus('failed');
          }).finally(()=>{attempting=false;});
        };
        refreshInbox.current=attempt;
        attempt();
      };
      const resume=()=>{
        if(document.hidden){stop?.();stop=undefined;return;}
        if(stop || refreshing || !active) return;
        stop=linked.subscribe((rows,ready)=>{
          if(!active) return;
          setLines(rows);
          if(ready){
            setInboxStatus('ready');
            if(rows.some(isWaiting) && !paused.current) void drainQueue();
          }
        },reason=>{
          if(!active) return;
          const code=(reason as {code?:string})?.code;
          if(code==='permission-denied'||code==='unauthenticated') closeDmAccess();
          else if(reason instanceof LinkedRosterUpdateRequired && refreshLinked.current) refresh(reason);
          else setInboxStatus('failed');
        });
      };
      document.addEventListener('visibilitychange',resume);
      resume();
      return ()=>{
        active=false;stop?.();refreshInbox.current=undefined;
        document.removeEventListener('visibilitychange',resume);
      };
    }
    const conversation=legacyRoom;
    if (!conversation || !transport || !confirmed) return;
    setInboxStatus('syncing');
    let live = true;
    let disconnected = false;
    let stop: (() => void) | undefined;
    const active = () => live && auth.currentUser === user && !readChatLock(user.uid);
    const local = typeof BroadcastChannel === 'function' ? new BroadcastChannel(JSON.stringify([namespace, user.uid, thread, 'dm-history'])) : null;
    historySignal.current = local;
    // Other tabs already committed these changes. Read the latest local state
    // once on return, leaving the ordered encrypted inbox subscription alone.
    let dirty = false;
    let reading = false;
    const refreshLocal = async () => {
      if (reading || !dirty || document.hidden || !active()) return;
      reading = true;
      try {
        while (dirty && !document.hidden && active()) {
          dirty = false;
          const next = await conversation.lines();
          if (active() && !dirty) setLines(next);
        }
      } catch {
        if (active()) setError('端末に履歴を読み込めませんでした。');
      } finally {
        reading = false;
      }
    };
    if (local) {
      local.onmessage = () => { dirty = true; void refreshLocal(); };
      document.addEventListener('visibilitychange', refreshLocal);
      window.addEventListener('pageshow', refreshLocal);
    }
    function failed(reason: { code: string }) {
      if (!active()) return;
      if (reason.code === 'permission-denied' || reason.code === 'unauthenticated') {
        live = false;
        closeDmAccess();
        return;
      }
      disconnected = reason.code === 'unavailable' || reason.code === 'deadline-exceeded';
      setInboxStatus('failed');
    }
    const reconnect = () => {
      if (!active()) return;
      transport.invalidatePeer();
      if (disconnected) retryInbox((current) => current + 1);
    };
    window.addEventListener('online', reconnect);
    void conversation.inboxStart().then((start) => {
      if (!active()) return;
      stop = transport.subscribe(start, async (records, complete) => {
        if (!complete && active()) setInboxStatus('syncing');
        const next = await conversation.receiveInbox(records, active, complete);
        if (!active()) return;
        setLines(next);
        if (complete) setInboxStatus('ready');
      }, failed);
    }).catch(() => failed({ code: 'inbox-sync' }));
    return () => {
      live = false;
      stop?.();
      local?.close();
      document.removeEventListener('visibilitychange', refreshLocal);
      window.removeEventListener('pageshow', refreshLocal);
      window.removeEventListener('online', reconnect);
      if (historySignal.current === local) historySignal.current = null;
    };
  }, [conversation, linked,legacyRoom, transport, confirmed, user, thread, inboxAttempt]);

  async function run(operation: () => Promise<void>, failure: string) {
    if (gate.current || readChatLock(user.uid)) return;
    gate.current = true;
    setBusy(true);
    setError('');
    try { await operation(); }
    catch (reason) {
      if (mounted.current && !await handleDmFailure(reason)) setError(deviceAccessMessage(reason) ?? failure);
    }
    finally { gate.current = false; if (mounted.current) setBusy(false); }
  }

  function closeDmAccess() {
    resumeQueued.current = false;
    backupCredentials.current = undefined;
    release.current?.(); release.current=undefined; refreshLinked.current=undefined; setLinked(undefined);
    sendPermission.current = null;
    clearSessionDeviceKeys(user);
    fileDraft.clear();
    setConfirmed(false);
    setRosterRefreshing(false);
    setLines([]);
    setReplyId(undefined);
    setPeer(null);
    setConnection(null);
    storeRef.current?.close();
    storeRef.current = null;
    setStore(null);
    setError('この端末から暗号化DMにアクセスできません。');
  }

  async function handleDmFailure(reason: unknown) {
    if (reason instanceof OlmDmAccessError) {
      closeDmAccess();
    } else if (reason instanceof OlmPeerChangedError) {
      sendPermission.current = null;
      setConfirmed(false);
      setPeer(reason.replacement);
      setPeerKeyChanged(Boolean(reason.replacement));
      setFingerprints((current) => ({ ...current, peer: '' }));
      setError('相手の端末鍵が変更されました。相手に確認してから新しい鍵を照合してください。');
      if (reason.replacement) {
        const currentStore = storeRef.current;
        const fingerprint = await accountKeyFingerprint(reason.replacement.device).catch(() => '');
        if (mounted.current && currentStore && storeRef.current === currentStore) {
          setFingerprints((current) => ({ ...current, peer: fingerprint }));
          if (!fingerprint) setError('新しい鍵の指紋を表示できませんでした。DMを開き直して確認してください。');
        }
      }
    } else return false;
    return true;
  }

  async function checkPeer(ownSignature: string, opened: OlmStore, bundle: OlmBundle | null) {
    if (!mounted.current) return;
    setPeer(bundle);
    setConfirmed(false);
    setPeerKeyChanged(false);
    if (bundle) {
      setFingerprints((current) => ({ ...current, peer: '' }));
      const fingerprint = await accountKeyFingerprint(bundle.device);
      const inspect = (proof?:string) => opened.update(async (state) => {
        if (!state || state.bundle.signature !== ownSignature) throw new Error('Local state changed');
        const room=state.rooms[thread];
        expectedSignature.current=room?.peerSignature??null;
        const result=singleStatus(room,state.bundle.device,bundle);
        if(result==='new'){
          if(proof==='conflict')return {state,result:'changed' as const};
          if(proof==='verified' && mounted.current && auth.currentUser===user && !readChatLock(user.uid) && !blocked && !sendRestricted){
            state.rooms[thread]={peerSignature:bundle.signature,trust:peerTrust(state.bundle.device,bundle.device,'release'),sessions:{},lines:[]};
            expectedSignature.current=bundle.signature;
            return {state:{...state},result:'confirmed' as const};
          }
        }
        if(result==='confirmed' && !room.trust) {
          room.trust=peerTrust(state.bundle.device,bundle.device,'legacy-signature');
          return {state:{...state},result};
        }
        return {state,result};
      });
      let status=await inspect();
      if(status==='new'){
        const proof=await lookupFirst(fingerprint);
        if(proof!=='unknown' && mounted.current)status=await inspect(proof);
      }
      if (!mounted.current) return;
      if (status === 'changed') {
        setPeerKeyChanged(true);
        setError('相手の端末鍵が変更されました。相手に確認してから新しい鍵を照合してください。');
      }
      setFingerprints((current) => ({ ...current, peer: fingerprint }));
      setConfirmed(status === 'confirmed');
    }
  }

  function unlock(passphrase: string, remember = false) {
    void run(async () => {
      if (auth.currentUser !== user) throw new Error('Account changed');
      const vault = await openDeviceVaultStore(namespace).read(user.uid);
      if (!vault?.registered) throw new Error('Register the device first');
      const keys = await openSessionDeviceKeys(user, vault, passphrase);
      backupCredentials.current = {deviceId:vault.publicKeys.deviceId,signer:keys.deviceSigningKey,key:async (salt, context) =>
        (await import('../crypto/deviceKeys')).deriveHistoryBackupKey(vault,passphrase,salt,context)};
      await loadOlm();
      const active = await openActiveDmConnection(user, vault.publicKeys.deviceId, keys.deviceSigningKey,false,peerId);
      if (remember && !vault.localUnlock && mounted.current && auth.currentUser === user && !readChatLock(user.uid)) {
        try {await rememberedDeviceStore(namespace, user.uid, vault.publicKeys.deviceId).save(passphrase);}
        catch(error){if('linked' in active) await active.linked?.close();throw error;}
      }
      if('linked' in active && active.linked && active.deviceUser){
        const session=active.linked;
        const abort=new AbortController();
        let encrypted:Awaited<ReturnType<typeof openLinkedStore>>|undefined;
        const cleanup=()=>{abort.abort();encrypted?.close();void session.close().catch(()=>{});};
        if(!mounted.current){cleanup();return;}
        release.current=cleanup;
        try{
          encrypted=await openLinkedStore(namespace+'-'+vault.publicKeys.deviceId,user.uid,passphrase);
          const current=()=>mounted.current && session.current() && auth.currentUser===user && !readChatLock(user.uid);
          if(!current()){cleanup();return;}
          const localStore=encrypted;
          const connect=async(minimum?:LinkedRosterUpdateRequired)=>{
            if(!current())return;
            try{
              const room=await connectLinkedDm(active.deviceUser,active.database,current,abort.signal,
                vault.publicKeys,keys.deviceSigningKey,localStore,peerId,id=>signalDm(user,thread,peerId,id,true),
                async ids=>{
                  const {submitDmHistory}=await import('../services/submitDmHistory');
                  if(current()) await submitDmHistory(user,active.deviceUser,thread,ids);
                },keys.agreementKey,minimum);
              const {legacyDmArchive}=await import('../crypto/olmDm');
              await room.importLocal(()=>legacyDmArchive(namespace+(active.epoch?'-epoch-'+active.epoch:''),user.uid,passphrase,thread,vault.publicKeys.deviceId),
                ()=>createOlmDmDirectory(active.database,user.uid,current).read(peerId));
              const [own,other]=await Promise.all([accountKeyFingerprint(vault.publicKeys),accountKeyFingerprint(room.peer.device)]);
              if(!current()) return;
              const proof=room.confirmed || room.changed ? 'unknown':await lookupFirst(other);
              if(proof==='verified' && !blocked && !sendRestricted && current()) await room.confirm(false,'release');
              if(!current())return;
              setFingerprints({own,peer:other});
              setPeer(room.peer);
              setConfirmed(room.confirmed);
              setPeerKeyChanged(room.changed || proof==='conflict');
              setPreparing(undefined);
              setConnection(active);
              setLinked(room);
              setRosterRefreshing(false);
            }catch(error){
              if(!current()) return;
              if(error instanceof Error && ['Awaiting sibling','Awaiting peer'].includes(error.message)){
                setPreparing({message:error.message==='Awaiting sibling'
                  ? 'もう一台の端末でこのDMを一度開いてください。次回からは片方がオフラインでも送信できます。'
                  : '相手の端末で準備が必要です。相手に、登録した端末でこのDMを一度開いてもらってください。',retry:()=>connect(minimum)});
                if(minimum) {
                  setConfirmed(false);
                  setLinked(undefined);
                }
                return;
              }
              throw error;
            }
          };
          refreshLinked.current=connect;
          await connect();
          return;
        }catch(error){
          cleanup();release.current=undefined;
          throw error;
        }
      }
      const keyDirectory = createOlmDmDirectory(active.database, user.uid,
        () => mounted.current && hasLoginProof(user) && auth.currentUser === user && !readChatLock(user.uid));
      const opened = await openOlmStore(namespace + (active.epoch ? '-epoch-' + active.epoch : ''), user.uid, passphrase);
      let keep = false;
      try {
        const [bundle, peerBundle] = await Promise.all([
          ensureOlmIdentity(keyDirectory, opened, vault.publicKeys, keys.deviceSigningKey, active.epoch),
          keyDirectory.read(peerId),
        ]);
        const ownFingerprint = await accountKeyFingerprint(bundle.device);
        if (!mounted.current) return;
        await checkPeer(bundle.signature, opened, peerBundle);
        if (!mounted.current) return;
        setFingerprints((current) => ({ ...current, own: ownFingerprint }));
        storeRef.current = opened;
        setConnection(active);
        setStore(opened);
        keep = true;
      } finally { if (!keep) opened.close(); }
    }, 'DM の鍵を開けません。端末登録、パスフレーズ、通信状態を確認してください。');
  }


  function confirmContact(source:'qr'|'manual'){
    void run(async () => {
              if(!peer || !mounted.current || auth.currentUser!==user || blocked || sendRestricted ||
                (source==='qr' && peerKeyChanged))throw Error('No active peer');
              const selected=peer;
              if(linked) await linked.confirm(peerKeyChanged,source);
              else {
                if(!legacyRoom) throw new Error('No local DM');
                await legacyRoom.confirm(peerKeyChanged,expectedSignature.current,source);
                expectedSignature.current=selected.signature;
              }
              // confirm() has stopped the old outbox. Only new messages can drain now.
              paused.current = false;
              if (peerKeyChanged) fileDraft.clear();
              setPeerKeyChanged(false);
              setConfirmed(true);
            }, '鍵を確認できませんでした。');
  }

  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const text = String(new FormData(form).get('message') ?? '');
    if (resumeBlocked.current || !conversation || !confirmed || blocked || sendRestricted || gate.current || readChatLock(user.uid)) return;
    if (fileDraft.files.length) {
      if (!attachmentUploadEnabled || attachmentRestricted) { setError('添付を送信できません。ファイルを外すと本文だけ送れます。'); return; }
      if (pendingOperation()) return;
      if (text.trim() && text.length > replyTextLimit) { setError('添付に返信する本文は1900文字までです。'); return; }
      let queued = false;
      void run(async () => {
        if (!await allowQueueStart(conversation)) return;
        queued = await fileDraft.send(text, previewCache?.withImagePreview(attachments.uploadFile) ?? attachments.uploadFile, async (posts) => {
          if (!canSend()) throw new Error('DM send was closed');
          const next = await conversation.enqueueMany(posts);
          if (!mounted.current) return;
          if (text.trim()) setDraft(current => current === text ? '' : current);
          setReplyId(undefined);
          updateQueue(next);
          queuedVersion.current++;
        });
      }, '添付を送信できませんでした。接続と送信待ちの状態を確認して再試行してください。')
        .then(() => { if (queued && !paused.current) void drainQueue(); });
      return;
    }
    if (!text.trim()) return;
    if (replyId && !reply) return;
    if (reply && text.length > replyTextLimit) { setError('返信は1900文字までです。'); return; }
    if (saving.current) return;
    const payload = reply ? encodeSecureMessageAction({ type: 'reply', target: reply.id, text }) : text;
    const id = crypto.randomUUID();
    saving.current = true;
    setSavingText(true);
    void allowQueueStart(conversation).then((allowed) => allowed ? conversation.enqueue(payload, id) : undefined).then((next) => {
      if (!next || !mounted.current) return;
      setDraft(current => current === text ? '' : current);
      setReplyId((current) => current === replyId ? undefined : current);
      updateQueue(next);
      queuedVersion.current++;
      if (!paused.current) void drainQueue();
    }).catch(() => {
      if (mounted.current) setError(`端末に送信内容を保存できませんでした。送信待ちは最大${DM_SEND_QUEUE_LIMIT}件です。下書きは入力欄に残っています。`);
    }).finally(() => {
      saving.current = false;
      if (mounted.current) setSavingText(false);
    });
  }

  async function allowQueueStart(room: NonNullable<typeof conversation>) {
    if (resumeQueued.current) return canSend();
    const previous = await room.lines();
    if (!canSend()) return false;
    if (previous.some(isWaiting)) {
      updateQueue(previous);
      setError('以前の送信待ちがあります。「送信を再確認」から送信を再開できます。');
      return false;
    }
    resumeQueued.current = true;
    return true;
  }

  function submitAction(payload: string, reaction?: DmLine) {
    if (!conversation || !canSend() || !payload.trim() || gate.current || pendingOperation()) return;
    void run(async () => {
      if (reaction) setOptimisticReaction(reaction);
      try { await sendOutsideQueue(payload, reaction?.id); }
      finally {
        const next = await conversation.lines().catch(() => undefined);
        if (mounted.current) {
          if (next) updateQueue(next);
          if (reaction) setOptimisticReaction(undefined);
        }
      }
    }, reaction ? 'リアクションの反映を確認できませんでした。「送信を再確認」から試せます。'
      : '送信を完了できませんでした。暗号文を保存済みの場合は「送信を再確認」で再試行できます。');
  }

  function pendingOperation() {
    if (!waiting.length && !draining.current && !saving.current) return false;
    setError('送信待ちのメッセージがあります。先に送信結果を確認してください。');
    return true;
  }

  function updateQueue(next: DmLine[]) {
    setLines(next);
    historySignal.current?.postMessage('history-changed');
  }

  function canSend() {
    return mounted.current && conversation !== null && sendPermission.current === conversation
      && !resumeBlocked.current && auth.currentUser === user && hasLoginProof(user) && !readChatLock(user.uid);
  }

  function sendOutsideQueue(payload: string, id?: string) {
    return navigator.locks.request(deliveryLock, async () => {
      if (!conversation || !canSend()) throw new Error('DM send was closed');
      await verifyDmSession(user);
      if (!canSend()) throw new Error('DM send was closed');
      await conversation.send(payload, id);
    });
  }

  async function drainQueue(checkedAt?: number) {
    if (!resumeQueued.current || !conversation || !canSend() || draining.current || gate.current || !navigator.onLine) return;
    draining.current = true;
    let observed = queuedVersion.current;
    paused.current = false;
    setQueueSending(true);
    setError('');
    try {
      await navigator.locks.request(deliveryLock, async () => {
        if (!canSend() || !navigator.onLine) return;
        if (checkedAt === undefined || performance.now() - checkedAt > 1000) await verifyDmSession(user);
        while (canSend() && navigator.onLine) {
          observed = queuedVersion.current;
          reconnectedDuringSend.current = false;
          const next = await conversation.deliverNext(() => canSend() && navigator.onLine);
          if (!canSend()) break;
          if (next) {
            updateQueue(next);
          }
          // A queued save that finishes later increments queuedVersion and starts its own drain.
          if (observed === queuedVersion.current && !next?.some(isWaiting)) break;
        }
      });
    } catch (reason) {
      paused.current = true;
      if (canSend() && !await handleDmFailure(reason)) {
        const next = await conversation.lines().catch(() => undefined);
        if (canSend()) {
          if (next) updateQueue(next);
          setError('送信を確認できませんでした。接続を確認して「送信を再確認」を押してください。');
        }
      }
    } finally {
      draining.current = false;
      if (mounted.current) setQueueSending(false);
      const retryAfterReconnect = paused.current && reconnectedDuringSend.current;
      reconnectedDuringSend.current = false;
      if (retryAfterReconnect || (!paused.current && observed !== queuedVersion.current)) void drainQueue();
    }
  }

  const resumeOnline = useRef<(checkedAt?: number) => void>(undefined);
  useLayoutEffect(() => {
    resumeOnline.current = waiting.length ? (checkedAt) => void drainQueue(checkedAt) : undefined;
  });
  useEffect(() => {
    let awaySince = document.hidden || !navigator.onLine ? Date.now() : undefined;
    let pending = false;
    let active = true;
    const wentAway = () => { awaySince ??= Date.now(); };
    const checkReturn = (retry = false) => {
      if (document.hidden || auth.currentUser !== user || pending) return;
      const longAbsence = awaySince !== undefined && Date.now() - awaySince >= recheckAfterAwayMs;
      if (!longAbsence && !(retry && resumeBlocked.current)) {
        if (navigator.onLine) awaySince = undefined;
        return;
      }
      resumeBlocked.current = true;
      if (!navigator.onLine) {
        setResumeStatus('offline');
        return;
      }
      awaySince = undefined;
      pending = true;
      setResumeStatus('checking');
      void verifyDmSession(user, true).then(() => {
        if (!active || auth.currentUser !== user) return;
        resumeBlocked.current = false;
        setResumeStatus('ready');
        resumeOnline.current?.(performance.now());
      }).catch(() => {
        if (active && auth.currentUser === user) setResumeStatus(navigator.onLine ? 'failed' : 'offline');
      }).finally(() => { pending = false; });
    };
    const visibility = () => { if (document.hidden) wentAway(); else checkReturn(); };
    const returned = () => checkReturn();
    const online = () => checkReturn(true);
    const events = new AbortController();
    const options = { signal: events.signal };
    retryResume.current = online;
    document.addEventListener('visibilitychange', visibility, options);
    document.addEventListener('freeze', wentAway, options);
    document.addEventListener('resume', returned, options);
    window.addEventListener('pagehide', wentAway, options);
    window.addEventListener('pageshow', returned, options);
    window.addEventListener('blur', wentAway, options);
    window.addEventListener('focus', returned, options);
    window.addEventListener('online', online, options);
    window.addEventListener('offline', wentAway, options);
    return () => {
      active = false;
      retryResume.current = undefined;
      events.abort();
    };
  }, [user]);

  useEffect(() => {
    const resume = () => {
      if (draining.current) reconnectedDuringSend.current = true;
      else resumeOnline.current?.();
    };
    window.addEventListener('online', resume);
    return () => window.removeEventListener('online', resume);
  }, []);

  const backup = sendRestricted ? undefined : backupCredentials.current;
  const peerKey = peer?.device.accountSigningPublicKey;
  const createBackup = async () => {
    if (!backup || !connection || !conversation || !peerKey || !canSend()) throw Error('history-changed');
    const {dmHistoryBackup} = await import('../services/historyBackup');
    const config: Parameters<typeof dmHistoryBackup>[0] = {
      ...backup, user, namespace, thread, peer:peerId, peerKey, linked:!!linked,
      current:canSend, history:input=>conversation.backupHistory(input), changed:async()=>{
        const next=await conversation.lines();
        if(canSend())updateQueue(next);
      },
    };
    return dmHistoryBackup(config);
  };

  if (resumeStatus !== 'ready') return (
    <main className="covo-surface flex min-w-0 flex-1 flex-col text-[var(--dc-text-primary)]">
      <button type="button" aria-label="一覧に戻る" className="covo-mobile-back" onClick={menu}><ArrowLeft size={21} /></button>
      <div className="m-auto space-y-3 px-4 text-center">
        <p role="status">{resumeStatus === 'checking' ? 'チャットを安全に開いています…'
          : resumeStatus === 'offline' ? '接続が戻るとチャットを開けます。' : 'チャットを開けませんでした。'}</p>
        {resumeStatus === 'failed' && <button type="button" className={button} onClick={() => retryResume.current?.()}>もう一度試す</button>}
      </div>
    </main>
  );

  return (
    <main className="relative covo-surface covo-view flex min-w-0 flex-1 flex-col text-[var(--dc-text-primary)]">
      <header className="covo-chat-header covo-channel-head flex h-12 shrink-0 items-center gap-2 px-3 md:px-4">
        <button type="button" aria-label="一覧に戻る" className="covo-mobile-back" onClick={menu}><ArrowLeft size={21} /></button>
        <AtSign size={19} className="shrink-0 text-[var(--dc-text-muted)]" aria-hidden="true" />
        <h1 className="min-w-0 flex-1 truncate text-[15px] font-bold">{name}</h1>
        <span className="covo-chip">暗号化 DM</span>
        {confirmed && inboxStatus==='ready' && !blocked && (linked?.transfer || backup && peerKey && connection && conversation) &&
          <HistoryTransfer backup={backup && peerKey && connection && conversation ? {
            save:async()=> (await createBackup()).save(),
            restore:async file=> (await createBackup()).restore(file),
          } : undefined} run={linked?.transfer ? async send=>{
          const count=await linked.transfer!(send);
          if(!send && mounted.current && auth.currentUser===user && !readChatLock(user.uid)) setLines(await linked.lines());
          return count;
        } : undefined}/>}
        {confirmed && inboxStatus === 'ready' && <SecureMessageSearch messages={confirmedLines} author={(line) => line.sender === user.uid ? '自分' : name}
          jump={jumpToMessage} />}
        {confirmed && inboxStatus === 'ready' && <SecurePins pins={pins} jump={jumpToMessage} />}
      </header>
      <div className="relative min-h-0 flex-1">
      <div ref={scroll} className="covo-history covo-message-list flex h-full w-full flex-col overflow-y-auto p-4">
        <ChatDeviceGate opened={!!store || !!linked || !!preparing} key={user.uid} namespace={namespace} user={user} busy={busy} unlock={unlock} onOpenSecurity={onOpenSecurity} dm />
        {preparing && <section className="covo-section my-auto w-full max-w-md self-center space-y-3 text-sm">
          <h2 className="text-base font-bold">この端末の準備ができました</h2>
          <p role="status" className="text-[var(--dc-text-secondary)]">{preparing.message}</p>
          <button className="covo-primary min-h-11 w-full" disabled={busy}
            onClick={()=>void run(preparing.retry,'接続を確認し、もう一度お試しください。')}>{busy?'確認中…':'準備ができたら続ける'}</button>
        </section>}
        {store && !peer && (
          <div className="space-y-2">
            <p className="text-sm">相手の鍵を確認できません。相手にもこの DM を開いて鍵を登録してもらってください。</p>
            <button className={button} disabled={busy} onClick={() => void run(async () => {
              const signature = await store.update(async (state) => {
                if (!state) throw new Error('Local identity missing');
                return { state, result: state.bundle.signature };
              });
              await checkPeer(signature, store, await directory.read(peerId));
            }, '相手の鍵を確認できませんでした。')}>相手の鍵を再確認</button>
          </div>
        )}
        {peer && conversation && !confirmed && (
          <section className="covo-section covo-view contact-check contact-dm">
            <header>{peerKeyChanged?<ShieldAlert size={22}/>:<ShieldCheck size={22}/>}
              <div><h2>{peerKeyChanged?'鍵が変わりました':'相手の鍵を確認'}</h2><p className="contact-caption">{name}</p></div>
            </header>
            <p className="contact-caption">{peerKeyChanged ? '以前の確認記録と一致しません。送信を停止しています。本人に変更理由を確認してください。' : '対面ならQR、通話なら指紋で確認できます。'}</p>
            {linked?.transfer && !peerKeyChanged && !blocked && !sendRestricted &&
              <p className="text-sm" role="status">{proofFailed ? '確認記録を受け取れませんでした。接続を確認して開き直すか、手動で照合してください。' : '別の端末でこのDMを開いて確認すると、こちらでも自動で使えるようになります。'}</p>}
            {!peerKeyChanged && <ContactQr key={peer.signature} scope={contactScope} from={user.uid} to={peerId} {...fingerprints}
              disabled={busy || blocked || sendRestricted} accept={()=>confirmContact('qr')}/>}
            {!peerKeyChanged && <div className="contact-divider">通話で確認する場合</div>}
            <p className="contact-caption">「相手」と相手の画面の「自分」を照合してください。</p>
            <dl className="contact-keys">{(['peer','own'] as const).map(id=><div key={id}><dt>{id==='peer'?'相手':'自分'}</dt>
              <dd>{fingerprints[id].split(' ').map((group,i)=><span key={i}>{group}</span>)}</dd></div>)}</dl>
            {peerKeyChanged && <p className="text-sm">切り替えると、以前の鍵で送信待ちのメッセージを停止します。本文はこの端末に残ります。添付を送る場合はファイルを選び直してください。</p>}
            <button className={peerKeyChanged?button:"covo-secondary"} disabled={busy || blocked || sendRestricted || !fingerprints.peer} onClick={() => confirmContact('manual')}>{peerKeyChanged ? '照合した新しい鍵に切り替える' : '照合した鍵を使用'}</button>
          </section>
        )}
        {legacy}
        {confirmed && (
          <>
            <details className="text-xs"><summary>鍵の指紋</summary><p className="break-words font-mono">自分　{fingerprints.own}</p><p className="break-words font-mono">相手　{fingerprints.peer}</p>
              <ContactQr scope={contactScope} from={user.uid} to={peerId} {...fingerprints} disabled={busy || blocked}/></details>
            {inboxStatus === 'syncing' && <p role="status" className="px-1 py-3 text-sm text-[var(--dc-text-secondary)]">暗号化履歴を同期しています…</p>}
            {inboxStatus === 'failed' && <div className="covo-section max-w-md space-y-2">
              <p role="alert" className="text-sm">暗号化履歴の同期が中断されました。接続を確認して再試行してください。</p>
              <button type="button" className="covo-secondary" onClick={() => { if(refreshInbox.current)refreshInbox.current(); else retryInbox((current) => current + 1); }}>履歴の同期を再試行</button>
            </div>}
            {displayedLines.length > 0 && <ChatTimeline onVisible={rows=>acknowledgeVisible(user,rows.map(l=>l.id),!!linked?.transfer)}
              onReadReceipts={rows=>receipts.observe(rows.map(line => ({ ...line, author: line.sender })))} lines={displayedLines} scroll={scroll} handle={timeline} prefix={messagePrefix}
              roomKey={JSON.stringify([user.uid, 'dm', thread])} own={(entry) => entry.sender === user.uid}
              render={(line, index) => {
              const sender = displayName(line.sender);
              const parent = line.replyTo ? byId.get(line.replyTo) : undefined;
              return <article data-mine={line.sender===user.uid} data-dm="" key={line.id} id={messagePrefix + line.id} tabIndex={-1} className="covo-message min-w-0">
                <AvatarWithStatus user={profiles[line.sender]} size={32} showStatus={false} />
                <div className="min-w-0 flex-1">
                  {line.replyTo && <SecureReplyLink
                    removed={interactions.removed.has(line.replyTo)} removing={line.replyTo === removing}
                    label={parent ? displayName(parent.sender) + ' · ' + parent.text : undefined}
                    jump={parent ? () => timeline.current?.jump(parent.id,false,{id:line.id}) : undefined} />}
                  <p className="text-sm font-semibold"><span className="bubble-author"><ChatEmojiText text={sender} inline /></span>
                    {line.delivery && <span role="status" className="ml-1 text-xs font-normal text-[var(--dc-text-muted)]">
                      {sendingId === line.id ? '送信中' : line.delivery === 'queued' ? '送信待ち' : line.delivery === 'pending' ? '送信未確認' : '送信停止・未送信の内容を確認してください'}
                    </span>}
                  </p>
                  <div className="covo-receipted-content">
                  {line.files.length ? <div className={line.files.length > 1 ? 'covo-attachment-album' : undefined}>
                    {line.files.map(file => <DmAttachmentCard key={file.id} attachment={file} download={attachments.download} cache={line.delivery ? undefined : previewCache} />)}</div>
                    : <p className="covo-message-body whitespace-pre-wrap break-words"><ChatEmojiText text={line.text} /></p>}
                  {line.sender === user.uid && !line.delivery && <ReadReceipt readers={receipts.readers?.[line.id]} profiles={profiles} fallbackName={name} />}
                  </div>
                  {!line.delivery && <SecureReactions reactions={interactions.reactions.get(line.id)} uid={user.uid} busy={busy || blocked || sendRestricted} toggle={(emoji) => react(line.id, emoji)} />}
                </div>
                {!line.delivery && <SecureMessageControls busy={busy} pinned={interactions.pins.has(line.id)} direct readOnly={blocked || sendRestricted}
                  onReport={securityConfigured && reportingAllowed && line.sender !== user.uid ? () => ({
                    user, room: { kind: 'dm', thread },
                    target: { id: line.id, author: line.sender, excerpt: line.files.length ? '' : line.text },
                    context: [displayedLines[index - 1], displayedLines[index + 1]].flatMap((entry) =>
                      entry && !entry.delivery && !entry.files.length ? [{ id: entry.id, author: entry.sender, excerpt: entry.text }] : []),
                  }) : undefined}
                  onHide={() => removeLine(line, false)}
                  attachmentRemoval={line.files.length ? line.files.every(file => file.erasable) ? 'storage' : 'expiry' : undefined}
                  onRetract={!blocked && !sendRestricted && line.sender === user.uid ? () => removeLine(line, true, line.files) : undefined}
                  onReply={() => { setReplyId(line.id); focusChatComposer(messageInput.current); }}
                  onPin={() => pin(line.id)} onReact={(emoji) => react(line.id, emoji)} />}
              </article>;
            }} />}
          </>
        )}
        <div ref={lastMessage} />
        </div>
      </div>
      {error && <p role="alert" className="px-4 py-2 text-sm">{error}</p>}
      {draftStorageFailed && <p role="status" className="px-4 text-xs">下書きをこの端末に保存できません。画面を閉じると入力内容が消える場合があります。</p>}
      {(optimisticReaction || removing) && <p role="status" className="sr-only">
        {optimisticReaction ? 'リアクションを確認中…' : '履歴の更新を確認中…'}
      </p>}
      {confirmed && !blocked && !sendRestricted && (
        <form className="relative covo-composer mx-4 my-4 flex flex-wrap items-end gap-1 sm:mx-6" onSubmit={send}>
          {replyId && <SecureReplyDraft name={reply && displayName(reply.sender)} cancel={() => { setReplyId(undefined); messageInput.current?.focus(); }} />}
          <AttachmentBatchDraft draft={fileDraft} disabled={busy || savingText} />
          {attachmentUploadEnabled && !attachmentRestricted &&
            <AttachmentBatchPicker draft={fileDraft} disabled={busy || savingText} />
          }
          <EmojiComposer setValue={setDraft} value={draft} onChange={event => setDraft(event.target.value)} ref={messageInput} rows={1} enterKeyHint={enterToSend ? 'send' : 'enter'} name="message" aria-label="メッセージ" maxLength={reply || fileDraft.files.length ? replyTextLimit : 2000} disabled={busy} readOnly={savingText}
            placeholder={name ? name + ' にメッセージ' : 'メッセージを入力'}
            className={input + ' covo-dm-emoji-editor covo-message-input min-w-0 flex-1'} onKeyDown={(event) => submitOnComposerEnter(event, enterToSend)} />
          <ChatEmojiPicker disabled={busy || savingText} onSticker={submitAction} onEmoji={(value) => {
            const input = messageInput.current;
            return input ? insertChatEmoji(input, value) : false;
          }} />
          <button className="covo-primary covo-send" aria-label="暗号化して送信" disabled={busy || rosterRefreshing || savingText || (!fileDraft.files.length && (!draft.trim() || Boolean(replyId && !reply)))}><SendHorizontal size={19} fill="currentColor" aria-hidden="true" /></button>
          {!queueSending && waiting.length > 0 && <button type="button" className={button} disabled={busy || savingText}
            onClick={() => { resumeQueued.current = true; void drainQueue(); }}>送信を再確認</button>}
        </form>
      )}
    </main>
  );
}
