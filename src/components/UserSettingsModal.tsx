import {ThemeStudio,HistorySync} from './ThemeStudio';
import {MaintenanceSummary} from './ServiceStatus';
import {useThreadPolicy} from '../../admission/useThreadPolicy';
import {DisplayStudio} from '../../admission/DisplayStudio';
import {getMessageGroupSpacing} from '../data/defaultAppSettings';
import {NotificationHistory} from './AppNotifications';
import {PublicContactCard} from './PublicContactCard';
import {LoginMethods} from './LoginMethods';
import {hasLoginProof} from '../sessionAdmission';
import { AvatarEditor, ProfileImageButton } from './AvatarEditor';
import { renameUser } from '../services/covoService';
import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  X,
  ArrowLeft,
  ChevronRight,
  User as UserIcon,
  Paintbrush,
  Bell,
  LogOut,
  Check,
  Sparkles,
  Shield,
  Accessibility,
  Keyboard,
  MessageSquare,
  Search,
  Eye,
  EyeOff,
  Lock,
  AlertTriangle,
  Info,
  Stethoscope,
  RefreshCw,
  Palette,
} from 'lucide-react';
import type { CovoAction, CovoState } from '../state/covoReducer';
import type {
  AvatarDecorationId,
  SettingsTabId,
  ThemeId,
  UiDensity,
  User,
} from '../types/covo';
import type { User as FirebaseUser } from 'firebase/auth';
import { ProfileBannerPhoto, ProfilePhoto } from './ProfilePhoto';
import { AvatarWithStatus } from './AvatarWithStatus';
import { getStatusLabelJa } from '../utils/covoLogic';
import { AnimatedPresence, useAnimatedValue } from './AnimatedPresence';
import { ColorPaletteButton } from './RoleColorPalette';
import { BadgePill } from './ModalsAndPopovers';
import { DeviceLifecyclePanel } from './DeviceLifecyclePanel';
import { lifecycleConfigured } from '../services/deviceLifecycleClient';
import { version } from '../../package.json';
import {desktopHost} from './DesktopBar';
import { hasNewRelease, readRelease, releaseAvailableEvent } from '../utils/appRelease';
import { requestPlatform } from '../services/platformControlClient';
import { DeviceSecurityPanel } from './DeviceSecurityPanel';
import { TrustedDevicePanel } from './TrustedDevicePanel';
import { SessionRevocationPanel } from './SessionRevocationPanel';
import { AccountDeletionPanel } from './AccountDeletionPanel';
import { ChatLockPanel } from './ChatLockPanel';
import { DiagnosticPreview } from './DiagnosticPreview';
import { sendDiagnostic } from '../services/diagnosticsClient';
import { useChatLock } from '../security/chatLock';
import { auth, db, firebaseConfig } from '../firebase';
import { createDeviceEnrollment } from '../crypto/deviceEnrollment';
import { openDeviceVaultStore } from '../crypto/deviceStore';
import { createFirestoreDeviceDirectory } from '../services/firestoreDeviceDirectory';
import {
  isPushSupported, savedPush, registeredPush, enablePush, updatePush, testPush,
  unsubscribeFromWebPush,
} from '../services/pushService';
import {
  sendPasswordResetForCurrentUser,
  updatePasswordForCurrentUser,
} from '../services/covoService';

const PREVIEW_YUKI_USER: User = {
  id: 'preview_yuki',
  username: 'yuki_ux',
  displayName: 'ユキ',
  avatarColor: '#43A25A',
  bannerColor: '#2E6F6D',
  status: 'online',
  bio: '',
  joinedAt: '',
};

interface UserSettingsModalProps {
  state: CovoState;
  dispatch: React.Dispatch<CovoAction>;
  initialTab: SettingsTabId;
  firebaseUser?: FirebaseUser | null;
  onLogout?: () => Promise<void> | void;
  isExiting?: boolean;
}

const NAV_ITEMS: Array<{
  id: SettingsTabId;
  label: string;
  section: 'user' | 'app';
  icon: React.ReactNode;
}> = [
  { id: 'account', label: 'マイアカウント', section: 'user', icon: <UserIcon className="w-4 h-4" /> },
  { id: 'profile', label: 'プロフィール', section: 'user', icon: <Sparkles className="w-4 h-4" /> },
  { id: 'security', label: 'セキュリティセンター', section: 'user', icon: <Lock className="w-4 h-4" /> },
  { id: 'privacy', label: 'プライバシー・安全', section: 'user', icon: <Shield className="w-4 h-4" /> },
  { id: 'appearance', label: '外観', section: 'app', icon: <Paintbrush className="w-4 h-4" /> },
  { id: 'accessibility', label: 'アクセシビリティ', section: 'app', icon: <Accessibility className="w-4 h-4" /> },
  { id: 'text_images', label: 'メッセージ', section: 'app', icon: <MessageSquare className="w-4 h-4" /> },
  { id: 'notifications', label: '通知', section: 'app', icon: <Bell className="w-4 h-4" /> },
  { id: 'keybinds', label: 'キーボード操作', section: 'app', icon: <Keyboard className="w-4 h-4" /> },
  { id: 'about', label: 'アプリ情報', section: 'app', icon: <Info className="w-4 h-4" /> },
  { id: 'diagnostics', label: '診断情報', section: 'app', icon: <Stethoscope className="w-4 h-4" /> },
];

const THEMES: Array<{
  id: ThemeId;
  label: string;
  desc: string;
  frameBg: string;
  sidebarBg: string;
  canvasBg: string;
  textBg: string;
}> = [
  {
    id: 'ash',
    label: 'アッシュ',
    desc: '標準のクールグレー',
    frameBg: '#1b1c20',
    sidebarBg: '#26282d',
    canvasBg: '#2f3136',
    textBg: '#f2f3f5',
  },
  {
    id: 'dark',
    label: 'ダーク',
    desc: '深みのあるニュートラル',
    frameBg: '#121214',
    sidebarBg: '#1a1a1e',
    canvasBg: '#222327',
    textBg: '#f2f3f5',
  },
  {
    id: 'midnight',
    label: 'ミッドナイト',
    desc: '青みを帯びた深い夜の色',
    frameBg: '#0d1020',
    sidebarBg: '#14182a',
    canvasBg: '#101326',
    textBg: '#eef1ff',
  },
  {
    id: 'onyx',
    label: 'オニキス',
    desc: 'OLED向けの漆黒ブラック',
    frameBg: '#070709',
    sidebarBg: '#101114',
    canvasBg: '#000000',
    textBg: '#f5f6f8',
  },
  {
    id: 'light',
    label: 'ライト',
    desc: '明るいクリーンテーマ',
    frameBg: '#e3e5e8',
    sidebarBg: '#f2f3f5',
    canvasBg: '#ffffff',
    textBg: '#4e5058',
  },
];

const DENSITIES: Array<{ id: UiDensity; label: string; desc: string }> = [
  { id: 'compact', label: 'コンパクト', desc: '情報量を増やし行間を詰める' },
  { id: 'default', label: 'デフォルト', desc: '標準のバランス' },
  { id: 'spacious', label: 'ゆったり', desc: '余白を広くとって見やすく' },
];

const BANNER_SWATCHES = [
  '#3B429F', '#5865F2', '#365A91', '#5485CE', '#317C99', '#6AA6BE',
  '#2E6F6D', '#438579', '#43A25A', '#659B87', '#66489B', '#A481D2',
  '#7A2859', '#BF6495', '#AB6075', '#B25157', '#4D566C', '#1F2329',
];
const PROFILE_THEME_PRESETS: Array<{ label: string; colors: [string, string] }> = [
  { label: 'トワイライト', colors: ['#292E49', '#536976'] },
  { label: 'インディゴ', colors: ['#3B429F', '#7289DA'] },
  { label: 'サクラ', colors: ['#7A2859', '#EB459E'] },
  { label: 'フォレスト', colors: ['#1D4E3B', '#43A25A'] },
  { label: 'サンセット', colors: ['#8E3B2E', '#F0B232'] },
  { label: 'ミッドナイト', colors: ['#25364F', '#6287C7'] },
  { label: 'ミスト', colors: ['#37566D', '#83AFBA'] },
  { label: 'ラベンダー', colors: ['#473765', '#A68BDD'] },
  { label: 'ローズ', colors: ['#58344C', '#BA7798'] },
  { label: 'ティール', colors: ['#215250', '#59AB98'] },
  { label: 'スレート', colors: ['#353C52', '#8798B8'] },
];

declare const __COVO_NEXT_PROFILE__: boolean;
const extendedProfile = typeof __COVO_NEXT_PROFILE__ !== 'undefined' && __COVO_NEXT_PROFILE__;
const AVATAR_DECORATIONS: Array<{ id: AvatarDecorationId; label: string; color: string }> = [
  { id: 'none', label: 'なし', color: 'transparent' },
  { id: 'neon', label: 'ネオン', color: '#00A8FC' },
  { id: 'sakura', label: '桜', color: '#F47FFF' },
  { id: 'aurora', label: 'オーロラ', color: '#43A25A' },
  { id: 'gold', label: 'ゴールド', color: '#F0B232' },
  ...(extendedProfile ? ([
    { id: 'frost', label: 'フロスト', color: '#B8ECFF' },
    { id: 'orbit', label: 'オービット', color: '#B7CBFD' },
    { id: 'tide', label: 'タイド', color: '#85E1CC' },
    { id: 'prism', label: 'プリズム', color: '#D0ACFF' },
  ] as const) : []),
];

const ToggleSwitch: React.FC<{
  checked: boolean;
  onChange: (next: boolean) => void;
  ariaLabel: string;
}> = ({ checked, onChange, ariaLabel }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={ariaLabel}
    onClick={() => onChange(!checked)}
    className="covo-settings-switch relative shrink-0 cursor-pointer after:absolute after:-inset-2.5 after:content-['']"
  >
    <svg aria-hidden="true" width="40" height="24" viewBox="0 0 40 24">
      <rect width="40" height="24" rx="12"/>
      <circle cx="12" cy="12" r="8"/>
    </svg>
  </button>
);

function usesWindowsNotices(){
  const host=(window as Window & {__COVO_DESKTOP__?:{version:number;notify?:unknown}}).__COVO_DESKTOP__;
  return host?.version===1&&typeof host.notify==='function';
}

function WindowsNoticeSettings({uid}:{uid:string}){
  const key='covo.desktop.notices.1/'+uid;
  const [prefs,setPrefs]=useState(()=>{
    let saved:Record<string,unknown>={};
    try{saved=JSON.parse(localStorage.getItem(key)??'{}')??{}}catch{}
    return {dm:saved.dm!==false,group:saved.group!==false,notifyOther:saved.notifyOther===true,newTab:saved.newTab!==false,
      preview:saved.preview==='hidden'||saved.preview==='sender'?saved.preview:'detail'};
  });
  const [failed,setFailed]=useState(false);
  function update(patch:Partial<typeof prefs>){
    const next={...prefs,...patch};
    try{
      localStorage.setItem(key,JSON.stringify(next));
      setPrefs(next);
      setFailed(false);
    }catch{setFailed(true)}
  }
  return <section className="covo-section space-y-4" aria-label="Windows 通知">
    <h3 className="font-semibold flex items-center gap-2"><Bell size={18}/>Windows 通知</h3>
    <p className="text-sm text-[var(--dc-text-secondary)]">トレイに格納している間も通知します。Covo を終了すると通知は止まります。</p>
    <button type="button" className="text-sm hover:underline" onClick={()=>{
      const host=(window as Window & {__COVO_DESKTOP__?:{window:(op:string)=>Promise<boolean>}}).__COVO_DESKTOP__;
      void host?.window('update').catch(()=>setFailed(true));
    }}>Windows 版の更新方法を選択・更新を確認</button>
    <SettingsSwitchRow label="ダイレクトメッセージ" description="個人宛の新着をお知らせします。" checked={prefs.dm} onChange={dm=>update({dm})}/>
    <SettingsSwitchRow label="サーバー" description="ミュート中のサーバーやチャンネルは除きます。" checked={prefs.group} onChange={group=>update({group})}/>
    <SettingsSwitchRow label="操作中も別の会話を通知" description="オフの場合、Covo の操作中はアプリ内だけでお知らせします。" checked={prefs.notifyOther} onChange={notifyOther=>update({notifyOther})}/>
    <SettingsSwitchRow label="通知を新しいタブで開く" description="すでに開いている会話はそのタブに移動します。オフの場合、未表示の会話は現在のタブで開きます。" checked={prefs.newTab} onChange={newTab=>update({newTab})}/>
    <label className="grid gap-2 text-sm">通知に表示する内容
      <select className="covo-notice-preview w-full" value={prefs.preview} onChange={e=>update({preview:e.target.value})}>
        <option value="detail">詳細（送信者・会話名・本文）</option>
        <option value="sender">送信者のみ（送信者・会話名）</option>
        <option value="hidden">非表示（新着のお知らせのみ）</option>
      </select>
    </label>
    <p className="text-xs text-[var(--dc-text-secondary)]">PC のロック中に届いた新着は、送信者・会話名・本文を表示しません。</p>
    {failed&&<p role="alert">保存できませんでした。設定は変更されていません。</p>}
  </section>;
}

function SettingsSwitchRow({ label, description, checked, onChange }: {
  label: string; description: string; checked: boolean; onChange: (value: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4 rounded-xl border border-[var(--dc-border-subtle)] bg-[var(--dc-bg-elevated)] p-4">
      <div className="min-w-0">
        <h3 className="text-sm font-semibold text-[var(--dc-text-primary)]">{label}</h3>
        <p className="mt-1 text-xs leading-relaxed text-[var(--dc-text-secondary)]">{description}</p>
      </div>
      <ToggleSwitch checked={checked} onChange={onChange} ariaLabel={label} />
    </div>
  );
}

const consoleAccess = new WeakMap<FirebaseUser, Promise<boolean>>();
function canOpenConsole(user: FirebaseUser) {
  const cached = consoleAccess.get(user);
  if (cached) return cached;
  const request = requestPlatform<{ allowed: false } | undefined>(
    user, 'servers?control=1&access=1', AbortSignal.timeout(8_000),
  ).then(result => result === undefined).catch(error => {
    consoleAccess.delete(user);
    throw error;
  });
  consoleAccess.set(user, request);
  return request;
}

export const UserSettingsModal: React.FC<UserSettingsModalProps> = ({
  state,
  dispatch,
  initialTab,
  firebaseUser,
  onLogout,
  isExiting = false,
}) => {
  const me = state.users[state.currentUserId];
  const [tab, setTab] = useState<SettingsTabId>(initialTab);
  const [, refreshMethods] = useState(0);
  const [sidebarSearch, setSidebarSearch] = useState('');
  const [mobileSection, setMobileSection] = useState(initialTab !== 'account');
  const settingsContent = useRef<HTMLDivElement>(null);
  const settingsNavigation = useRef<HTMLElement>(null);
  const mobileBack = useRef<HTMLButtonElement>(null);
  const discardProfile = useRef<HTMLDialogElement>(null);
  const licenses = useRef<HTMLDialogElement>(null);
  const closeSettings = useRef<() => void>(() => {});
  const [updateStatus, setUpdateStatus] = useState<'idle' | 'checking' | 'latest' | 'available' | 'failed'>('idle');
  const [updateVersion,setUpdateVersion]=useState<string>();
  const updateRequest = useRef<AbortController | null>(null);
  useEffect(() => () => updateRequest.current?.abort(), []);

  const installedDesktop=desktopHost();
  async function checkForUpdate() {
    if(installedDesktop){
      const handled=!window.dispatchEvent(new Event('covo-desktop-manual',{cancelable:true}));
      setUpdateStatus(handled?'idle':'failed');
      return;
    }
    if (updateRequest.current) return;
    const controller = new AbortController();
    updateRequest.current = controller;
    setUpdateVersion(undefined);
    setUpdateStatus('checking');
    try {
      const release = await readRelease(AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]));
      if (controller.signal.aborted) return;
      const available = hasNewRelease(release, version);
      window.dispatchEvent(new CustomEvent(releaseAvailableEvent, { detail: release }));
      if (available) setUpdateVersion(release.version);
      setUpdateStatus(available ? 'available' : 'latest');
    } catch {
      if (!controller.signal.aborted) setUpdateStatus('failed');
    } finally {
      updateRequest.current = null;
    }
  }

  useEffect(() => {
    settingsContent.current?.scrollTo({ top: 0 });
  }, [tab, mobileSection]);

  function openSection(next: SettingsTabId) {
    setTab(next);
    setMobileSection(true);
    if (window.matchMedia('(width < 48rem)').matches) {
      requestAnimationFrame(() => mobileBack.current?.focus());
    }
  }

  function showSettingsList() {
    setMobileSection(false);
    requestAnimationFrame(() => {
      settingsNavigation.current?.querySelector<HTMLButtonElement>('[aria-current="page"]')?.focus({ preventScroll: true });
    });
  }

  // Account edit states
  const [showEmail, setShowEmail] = useState(false);
  const [editingField, setEditingField] = useState<
    null | 'displayName' | 'username' | 'email' | 'password'
  >(null);
  const { rendered: renderedEditingField, isExiting: editingFieldExiting } = useAnimatedValue(
    editingField,
    145,
  );
  const [fieldDraft, setFieldDraft] = useState('');
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false);
  const [accountActionConfirm, setAccountActionConfirm] = useState<null | 'delete'>(
    null,
  );

  // Profile editor draft states
  const [profileScope, setProfileScope] = useState<'user' | 'server'>('user');
  const [selectedServerId, setSelectedServerId] = useState(state.activeServerId ?? state.servers[0]?.id ?? '');
  const [displayName, setDisplayName] = useState(me?.displayName ?? '');
  const [pronouns, setPronouns] = useState(me?.pronouns ?? '');
  const [bio, setBio] = useState(me?.bio ?? '');
  const [bannerColor, setBannerColor] = useState(me?.bannerColor ?? '#3B429F');
  const [profileSaving, setProfileSaving] = useState(false);
  const [bannerUrl, setBannerUrl] = useState(me?.bannerUrl ?? '');
  const avatarInput = useRef<HTMLInputElement>(null);
  const bannerInput = useRef<HTMLInputElement>(null);
  const [avatarUrl, setAvatarUrl] = useState(me?.avatarUrl ?? '');
  const [handleError, setHandleError] = useState('');
  const [renaming, setRenaming] = useState(false);
  const [avatarColor, setAvatarColor] = useState(me?.avatarColor ?? '#5865F2');
  const [avatarDecoration, setAvatarDecoration] = useState<AvatarDecorationId>(
    me?.avatarDecoration ?? 'none',
  );
  const [profileThemeColors, setProfileThemeColors] = useState<[string, string]>(
    me?.profileThemeColors ?? ['#292E49', '#536976'],
  );
  const [managedDevice, setManagedDevice] = useState(false);
  const chatLock = useChatLock(firebaseUser?.uid);
  const [directoryOwner, setDirectoryOwner] = useState<string>();
  const markDirectoryKnown = useCallback(() => {
    setDirectoryOwner(firebaseUser?.uid);
  }, [firebaseUser?.uid]);
  const deviceEnrollment = useMemo(() => {
    if (!hasLoginProof(firebaseUser)) return null;
    const namespace = `${firebaseConfig.projectId}-${firebaseConfig.firestoreDatabaseId ?? '(default)'}`;
    return createDeviceEnrollment(
      firebaseUser.uid,
      openDeviceVaultStore(namespace),
      createFirestoreDeviceDirectory(db, firebaseUser.uid, () => auth.currentUser === firebaseUser && hasLoginProof(firebaseUser)),
      namespace,
    );
  }, [firebaseUser]);

  const [customStatus, setCustomStatus] = useState(me?.customStatus ?? '');
  const savedServerNickname = me?.serverNicknames?.[selectedServerId] ?? '';
  const [serverNickname, setServerNickname] = useState(savedServerNickname);

  // Web Push status
  const [choices,setChoices] = useState({dm:true,group:true});
  const pushVersion=useRef(0);
  const [checkingPush,setCheckingPush]=useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushSubscribed, setPushSubscribed] = useState(false);
  const [pushStatusNote, setPushStatusNote] = useState<string | null>(null);

  useEffect(() => {
    if (state.servers.length === 0) {
      if (selectedServerId !== '') setSelectedServerId('');
    } else if (!state.servers.some((s) => s.id === selectedServerId)) {
      setSelectedServerId(state.servers[0].id);
    }
  }, [state.servers, selectedServerId]);

  useEffect(() => {
    setServerNickname(savedServerNickname);
  }, [selectedServerId, savedServerNickname]);

  const [pushChanged,setPushChanged]=useState(0);
  useEffect(()=>{
    const refresh=()=>setPushChanged(n=>n+1);
    window.addEventListener('next-push-updated',refresh);
    return ()=>window.removeEventListener('next-push-updated',refresh);
  },[]);
  useEffect(() => {
    if (usesWindowsNotices() || tab !== 'notifications' || !firebaseUser || !isPushSupported()) return;
    if(pushBusy)return;
    const version=++pushVersion.current;
    const permission=Notification.permission;
    const checkPermission=()=>{
      if(Notification.permission!==permission)setPushChanged(n=>n+1);
    };
    window.addEventListener('focus',checkPermission);
    const saved = savedPush(firebaseUser);
    setPushStatusNote(null);
    setCheckingPush(true);
    setPushSubscribed(!!saved);
    if(saved)setChoices({dm:saved.dm,group:saved.group});
    void registeredPush(firebaseUser).then(enabled=>{
      if(version!==pushVersion.current)return;
      setPushSubscribed(enabled);
      const verified=savedPush(firebaseUser);
      if(verified)setChoices({dm:verified.dm,group:verified.group});
    }).catch(()=>{
      if(version===pushVersion.current) setPushStatusNote('通知の登録状態を確認できません。接続を確認して設定を開き直してください。');
    }).finally(()=>{if(version===pushVersion.current)setCheckingPush(false);});
    return ()=>{
      ++pushVersion.current;
      window.removeEventListener('focus',checkPermission);
    };
  }, [tab, firebaseUser, pushChanged]);

  async function changePush(action:'enable'|'disable'|'test'|'update', next=choices) {
    if(action==='update'&&policy?.pushUpdate||action==='enable'&&policy?.pushSave||action==='test'&&policy?.pushTest)return;
    if (!firebaseUser || checkingPush || pushBusy || !isFirebaseMode) return;
    ++pushVersion.current;
    setPushBusy(true);
    setPushStatusNote(null);
    try {
      const prefs={...next,quiet:me?.status==='dnd',muted:[...state.mutedServerIds,...state.mutedChannelIds].sort()};
      if(action==='enable'){
        await enablePush(firebaseUser,prefs);
        window.dispatchEvent(new Event('next-push-enabled'));
      }
      if(action==='disable') await unsubscribeFromWebPush(firebaseUser);
      if(action==='test') await testPush(firebaseUser);
      if(action==='update') await updatePush(firebaseUser,prefs);
      setChoices(next);
      setPushSubscribed(action!=='disable');
      dispatch({type:'SHOW_TOAST',message:action==='test'?'テスト通知を送信しました。':action==='disable'?'通知を解除しました。':'この端末の通知設定を保存しました。'});
    } catch(error) {
      if(error instanceof Error&&error.message==='push-owned-by-other-account'){
        setPushStatusNote('このブラウザーでは別のアカウントの通知が有効です。そのアカウントの通知設定から解除できます。');return;
      }
      if(typeof Notification!=='undefined'&&Notification.permission==='denied'){
        setPushSubscribed(false);
        setPushStatusNote('ブラウザーのサイト設定から通知を許可してください。');
        return;
      }
      if(action==='test'||action==='update'){
        const enabled=await registeredPush(firebaseUser).catch(()=>null);
        if(enabled===false){
          setPushSubscribed(false);
          setPushStatusNote('この端末の通知登録が無効になりました。もう一度有効にしてください。');
          return;
        }
      }
      setPushStatusNote('通知の設定や送信ができませんでした。接続を確認し、少し待ってから再試行してください。');
    } finally { setPushBusy(false); }
  }

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        if (discardProfile.current?.open || licenses.current?.open) return;
        if (editingField) {
          setEditingField(null);
        } else if (accountActionConfirm) {
          setAccountActionConfirm(null);
        } else if (logoutConfirmOpen) {
          setLogoutConfirmOpen(false);
        } else {
          closeSettings.current();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [dispatch, editingField, accountActionConfirm, logoutConfirmOpen]);

  const isFirebaseMode = state.appMode === 'firebase';
  const [consoleUser, setConsoleUser] = useState<FirebaseUser>();
  const [mobileSettings, setMobileSettings] = useState(() => window.matchMedia('(width < 48rem)').matches);
  useEffect(() => {
    const media = window.matchMedia('(width < 48rem)');
    const sync = () => setMobileSettings(media.matches);
    media.addEventListener('change', sync);
    sync();
    return () => media.removeEventListener('change', sync);
  }, []);
  const accountVisible = !isExiting && tab === 'account' && (!mobileSettings || mobileSection);
  useEffect(() => {
    if (!accountVisible || !isFirebaseMode || !lifecycleConfigured || !hasLoginProof(firebaseUser)) return;
    let active = true;
    void canOpenConsole(firebaseUser).then(allowed => {
      if (allowed && active && auth.currentUser === firebaseUser) setConsoleUser(firebaseUser);
    }).catch(() => undefined);
    return () => { active = false; };
  }, [accountVisible, isFirebaseMode, firebaseUser]);

  const policy=useThreadPolicy(me?.id??'');
  if (!me) return null;

  const blockedUsers = state.friends.filter((relation) => relation.type === 'blocked');
  const originalBannerColor = me.defaultBannerColor ?? me.bannerColor;
  const savedThemeColors = me.profileThemeColors ?? ['#292E49', '#536976'];
  const serverProfileDirty = Boolean(selectedServerId && serverNickname.trim() !== savedServerNickname);
  const userProfileDirty = (
    displayName !== me.displayName ||
    pronouns !== (me.pronouns ?? '') ||
    bio !== me.bio ||
    bannerColor !== me.bannerColor ||
    bannerUrl !== (me.bannerUrl ?? '') ||
    avatarUrl !== (me.avatarUrl ?? '') ||
    avatarColor !== me.avatarColor ||
    avatarDecoration !== (me.avatarDecoration ?? 'none') ||
    profileThemeColors[0] !== savedThemeColors[0] ||
    profileThemeColors[1] !== savedThemeColors[1] ||
    customStatus !== (me.customStatus ?? ''));
  const hasProfileChanges = profileScope === 'server' ? serverProfileDirty : userProfileDirty;
  closeSettings.current = () => {
    if (profileSaving) return;
    if (serverProfileDirty || userProfileDirty) {
      if (!discardProfile.current?.open) discardProfile.current?.showModal();
      return;
    }
    dispatch({ type: 'SET_MODAL', modal: null });
  };

  const resetProfileDraft = () => {
    if (profileScope === 'server') {
      setServerNickname(savedServerNickname);
      return;
    }
    setDisplayName(me.displayName);
    setPronouns(me.pronouns ?? '');
    setBio(me.bio);
    setBannerColor(me.bannerColor);
    setBannerUrl(me.bannerUrl ?? '');
    setAvatarUrl(me.avatarUrl ?? '');
    setAvatarColor(me.avatarColor);
    setAvatarDecoration(me.avatarDecoration ?? 'none');
    setProfileThemeColors(me.profileThemeColors ?? ['#292E49', '#536976']);
    setCustomStatus(me.customStatus ?? '');
    setServerNickname(me.serverNicknames?.[selectedServerId] ?? '');
  };

  const saveProfileDraft = () => {
    if (profileSaving) return;
    if (profileScope === 'server') {
      if (selectedServerId) {
        if (extendedProfile) setProfileSaving(true);
        dispatch({ type: 'SET_SERVER_NICKNAME', serverId: selectedServerId, nickname: serverNickname.trim(),
          ...(extendedProfile ? { done: () => setProfileSaving(false) } : {}) });
      }
      return;
    }
    if (extendedProfile) setProfileSaving(true);
    dispatch({
      type: 'UPDATE_MY_PROFILE_FULL',
      ...(extendedProfile ? { done: () => setProfileSaving(false) } : {}),
      payload: {
        displayName,
        pronouns,
        bio,
        bannerColor,
        avatarUrl,
        ...(extendedProfile ? { bannerUrl } : {}),
        avatarColor,
        avatarDecoration,
        profileThemeColors,
        customStatus,
      },
    });
    if (!isFirebaseMode) dispatch({ type: 'SHOW_TOAST', message: 'プロフィールの変更を保存しました' });
  };

  const effectiveEmail =
    me.email || firebaseUser?.email || (isFirebaseMode ? '' : 'ren.developer@example.jp');
  const maskedEmail = (() => {
    if (!effectiveEmail) return '未設定';
    const [local, domain] = effectiveEmail.split('@');
    if (!domain) return '••••••••';
    return `${local.slice(0, 2)}${'•'.repeat(Math.max(4, local.length - 2))}@${domain}`;
  })();

  const filteredNav = NAV_ITEMS.filter(
    (item) =>
      !sidebarSearch.trim() ||
      item.label.toLowerCase().includes(sidebarSearch.trim().toLowerCase()),
  );
  const groups = [
    { heading: 'アカウント', items: filteredNav.filter((item) => item.section === 'user') },
    { heading: 'アプリ', items: filteredNav.filter((item) => item.section === 'app') },
  ];
  const currentSection = NAV_ITEMS.find((item) => item.id === tab);

  const activeServerForPreview = state.servers.find((s) => s.id === selectedServerId);
  const previewUser = profileScope === 'server' ? {
    ...me, displayName: serverNickname.trim() || me.displayName,
  } : {
    ...me,
    displayName: displayName.trim() || me.displayName,
    pronouns: pronouns.trim(),
    bio,
    bannerColor,
    bannerUrl,
    avatarUrl,
    avatarColor,
    avatarDecoration,
    profileThemeColors,
    customStatus: customStatus.trim() || undefined,
  };

  const previewColors = profileScope === 'server' ? savedThemeColors : profileThemeColors;

  return (
    <div className="settings-shade" onClick={event=>{
      if(event.target===event.currentTarget&&!profileSaving&&!isExiting)closeSettings.current();
    }}>
    <div
      role="dialog"
      aria-modal="true"
      aria-label="ユーザー設定"
      className={`${
        isExiting ? 'animate-dc-settings-out' : 'animate-dc-settings'
      } covo-overlay-pane covo-settings-dialog dc-theme-surface fixed inset-0 z-50 flex flex-col`}
      style={{ backgroundColor: 'var(--dc-bg-canvas)' }}
    >
      <header className="shrink-0 border-b border-[var(--dc-border-subtle)] bg-[var(--dc-bg-sidebar)]">
        <div className="covo-settings-heading flex min-h-14 items-center gap-3 px-4">
          {mobileSection && (
            <div className="shrink-0 md:hidden">
              <button ref={mobileBack} type="button" onClick={showSettingsList} aria-label="設定一覧に戻る"
                className="covo-icon"><ArrowLeft size={21} /></button>
            </div>
          )}
          <h1 className="min-w-0 flex-1 truncate text-base font-semibold text-[var(--dc-text-primary)]">
            <span className={mobileSection ? 'hidden md:inline' : ''}>ユーザー設定</span>
            {mobileSection && <span className="md:hidden">{currentSection?.label}</span>}
          </h1>
          <button type="button" disabled={profileSaving} onClick={() => closeSettings.current()}
            aria-label="設定を閉じる" title="設定を閉じる (Esc)" className="covo-icon shrink-0"><X size={22} /></button>
        </div>
      </header>

      <div className="covo-settings-body flex min-h-0 w-full flex-1">
        <nav ref={settingsNavigation} aria-label="設定項目"
          className={`${mobileSection ? 'hidden md:block' : 'block'} covo-settings-nav dc-scroll w-full shrink-0 overflow-y-auto overscroll-contain`}>
          <div className="covo-settings-nav-inner mx-auto max-w-xl">
            <button type="button" className="profile-shortcut" onClick={() => openSection('profile')}>
              <AvatarWithStatus user={me} size={42} showStatus={false}/>
              <span className="min-w-0"><strong className="block truncate">{me.displayName}</strong><span className="text-xs text-[var(--dc-text-secondary)]">プロフィールを編集</span></span>
            </button>
            <div className="flex h-11 items-center gap-2 rounded-xl border border-[var(--dc-border-subtle)] bg-[var(--dc-bg-input)] px-3 focus-within:border-[var(--dc-brand)]">
              <Search size={16} className="shrink-0 text-[var(--dc-text-muted)]" aria-hidden="true" />
              <input type="text" value={sidebarSearch} onChange={(event) => setSidebarSearch(event.target.value)}
                placeholder="設定を検索" aria-label="設定を検索"
                className="min-w-0 flex-1 bg-transparent text-base text-[var(--dc-text-primary)] outline-none placeholder:text-[var(--dc-text-muted)] md:text-sm" />
              {sidebarSearch && <button type="button" aria-label="検索をクリア" onClick={() => setSidebarSearch('')}
                className="covo-icon -mr-2 shrink-0"><X size={16} /></button>}
            </div>
            {groups.map(({ heading, items }) => items.length > 0 && (
              <section key={heading} aria-label={heading}>
                <h2 className="mb-1.5 px-3 text-xs font-semibold text-[var(--dc-text-muted)]">{heading}</h2>
                <ul>
                  {items.map((item) => (
                    <li key={item.id}>
                      <button type="button" aria-current={tab === item.id ? 'page' : undefined}
                        onClick={() => openSection(item.id)}
                        className={`${tab === item.id
                          ? 'bg-[var(--dc-bg-modifier-selected)] font-semibold text-[var(--dc-text-primary)]'
                          : 'text-[var(--dc-text-secondary)] hover:bg-[var(--dc-bg-modifier-hover)] hover:text-[var(--dc-text-primary)]'
                        } flex min-h-12 w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-2 text-left text-sm transition-colors motion-reduce:transition-none md:min-h-10`}>
                        <span className="shrink-0" aria-hidden="true">{item.icon}</span>
                        <span className="flex-1">{item.label}</span>
                        <ChevronRight size={16} className="shrink-0 opacity-60 md:hidden" aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
            {filteredNav.length === 0 && <p role="status" className="px-3 text-sm text-[var(--dc-text-muted)]">一致する設定がありません。</p>}
            {!sidebarSearch.trim() && (
              <button type="button" onClick={() => setLogoutConfirmOpen(true)}
                className="flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-xl px-3 text-left text-sm font-medium text-[var(--dc-danger-fg,#F23F42)] transition-colors hover:bg-[#F23F42]/15 motion-reduce:transition-none">
                <LogOut size={16} aria-hidden="true" />ログアウト
              </button>
            )}
          </div>
        </nav>

        <div ref={settingsContent}
          className={`${mobileSection ? 'block' : 'hidden md:block'} covo-settings-content dc-scroll relative min-w-0 flex-1 overflow-y-auto overscroll-contain`}>
        <div className="covo-settings-content-inner mx-auto max-w-3xl space-y-7">
          {/* 1. MY ACCOUNT */}
          <MaintenanceSummary uid={state.currentUserId} features={tab==='account'?['rename']:tab==='profile'?['profile','nickname']:tab==='security'?['backup']:tab==='notifications'?['mute','pushSave','pushUpdate','pushTest']:tab==='diagnostics'?['diagnostics']:[]}/>
          {tab === 'account' && (
            <>
              <h2 className="text-xl font-bold text-[var(--dc-text-primary)]">マイアカウント</h2>
              <div
                className="rounded-xl overflow-hidden border"
                style={{
                  backgroundColor: 'var(--dc-bg-elevated)',
                  borderColor: 'var(--dc-border-subtle)',
                }}
              >
                <div className="h-24 covo-profile-banner" style={{ backgroundColor: me.bannerColor }}><ProfileBannerPhoto source={me.bannerUrl} name={me.displayName} /></div>
                <div className="px-5 pb-5">
                  <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2 -mt-10 mb-4">
                    <div className="flex min-w-0 max-w-full items-end gap-3.5">
                      <ProfilePhoto source={me.avatarUrl} label={me.displayName + 'のアイコン'}>
                        <AvatarWithStatus user={me} size={80} statusSize="lg" ringColor="var(--dc-bg-elevated)" />
                      </ProfilePhoto>
                      <div className="min-w-0 break-words pb-1">
                        <div className="text-lg font-bold text-[var(--dc-text-primary)] leading-tight">
                          {me.displayName}
                        </div>
                        <div className="text-xs text-[var(--dc-text-muted)]">@{me.username}</div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => openSection('profile')}
                      className="px-4 py-1.5 rounded-md text-xs font-semibold bg-[var(--dc-brand)] hover:bg-[var(--dc-brand-hover)] text-white transition-colors cursor-pointer"
                    >
                      ユーザープロフィールを編集
                    </button>
                  </div>

                  <div
                    className="rounded-xl p-4 space-y-4 border"
                    style={{
                      backgroundColor: 'var(--dc-bg-sidebar)',
                      borderColor: 'var(--dc-border-subtle)',
                    }}
                  >
                    {/* Display Name Row */}
                    <div className="flex items-center justify-between gap-4">
                      <div>
                        <div className="text-[11px] font-bold text-[var(--dc-text-muted)]">表示名</div>
                        <div className="text-sm font-medium text-[var(--dc-text-primary)]">
                          {me.displayName}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setFieldDraft(me.displayName);
                          setEditingField('displayName');
                        }}
                        className="px-3 py-1.5 rounded-md text-xs font-semibold bg-[var(--dc-bg-elevated)] hover:bg-[var(--dc-bg-modifier-hover)] text-[var(--dc-text-primary)] cursor-pointer"
                      >
                        編集
                      </button>
                    </div>

                    {/* Username Row */}
                    <div className="flex items-center justify-between gap-4">
                      <div>
                        <div className="text-[11px] font-bold text-[var(--dc-text-muted)]">
                          ユーザーID
                        </div>
                        <div className="text-sm font-medium text-[var(--dc-text-primary)]">
                          @{me.username}
                        </div>
                      </div>
                      <button
                          type="button"
                          onClick={() => {
                            setHandleError(''); setFieldDraft(me.username);
                            setEditingField('username');
                          }}
                          className="px-3 py-1.5 rounded-md text-xs font-semibold bg-[var(--dc-bg-elevated)] hover:bg-[var(--dc-bg-modifier-hover)] text-[var(--dc-text-primary)] cursor-pointer"
                        >
                          編集
                        </button>
                    </div>

                    {/* Email Row */}
                    <div className="flex items-center justify-between gap-4">
                      <div>
                        <div className="text-[11px] font-bold text-[var(--dc-text-muted)]">
                          メールアドレス
                        </div>
                        <div className="flex items-center gap-2 text-sm text-[var(--dc-text-primary)]">
                          <span>{showEmail ? effectiveEmail || '未設定' : maskedEmail}</span>
                          {effectiveEmail && (
                            <button
                              type="button"
                              onClick={() => setShowEmail((p) => !p)}
                              className="text-xs text-[var(--dc-text-link)] hover:underline inline-flex items-center gap-1 cursor-pointer"
                            >
                              {showEmail ? (
                                <EyeOff className="w-3.5 h-3.5" />
                              ) : (
                                <Eye className="w-3.5 h-3.5" />
                              )}
                              <span>{showEmail ? '隠す' : '表示'}</span>
                            </button>
                          )}
                        </div>
                      </div>
                      {!isFirebaseMode ? (
                        <button
                          type="button"
                          onClick={() => {
                            setFieldDraft(effectiveEmail);
                            setEditingField('email');
                          }}
                          className="px-3 py-1.5 rounded-md text-xs font-semibold bg-[var(--dc-bg-elevated)] hover:bg-[var(--dc-bg-modifier-hover)] text-[var(--dc-text-primary)] cursor-pointer"
                        >
                          編集
                        </button>
                      ) : (
                        <span className="text-[11px] text-[var(--dc-text-muted)]">認証連携済み</span>
                      )}
                    </div>

                  </div>
                </div>
              </div>

              {/* Password */}
              <div className="space-y-3 pt-4 border-t" style={{ borderColor: 'var(--dc-border-subtle)' }}>
                <h3 className="text-base font-bold text-[var(--dc-text-primary)]">
                  パスワードと認証
                </h3>
                {!isFirebaseMode ? (
                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      onClick={() => {
                        setFieldDraft('');
                        setEditingField('password');
                      }}
                      className="px-4 py-2 rounded-md text-xs font-semibold bg-[var(--dc-brand)] hover:bg-[var(--dc-brand-hover)] text-white transition-colors cursor-pointer"
                    >
                      パスワードを変更
                    </button>
                  </div>
                ) : firebaseUser?.providerData.some((p) => p.providerId === 'password') ? (
                  <div className="flex flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => {
                        setFieldDraft('');
                        setEditingField('password');
                      }}
                      className="px-4 py-2 rounded-md text-xs font-semibold bg-[var(--dc-brand)] hover:bg-[var(--dc-brand-hover)] text-white transition-colors cursor-pointer"
                    >
                      パスワードを変更
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        if (!firebaseUser?.email) return;
                        try {
                          await sendPasswordResetForCurrentUser(firebaseUser.email);
                          dispatch({
                            type: 'SHOW_TOAST',
                            message: `${firebaseUser.email} にパスワードリセットメールを送信しました`,
                          });
                        } catch {
                          dispatch({
                            type: 'SHOW_TOAST',
                            message: 'リセットメールの送信に失敗しました',
                          });
                        }
                      }}
                      className="px-3.5 py-2 rounded-md text-xs font-semibold border border-[var(--dc-border-strong)] hover:bg-[var(--dc-bg-modifier-hover)] text-[var(--dc-text-primary)] transition-colors cursor-pointer"
                    >
                      再設定メールを送信
                    </button>
                  </div>
                ) : null}
                {isFirebaseMode && firebaseUser && <LoginMethods key={firebaseUser.uid} user={firebaseUser} onLinked={()=>refreshMethods(n=>n+1)}/>}

              </div>

              {accountVisible && isFirebaseMode && firebaseUser && consoleUser === firebaseUser && (
                <a href="/control" className="covo-secondary inline-flex min-h-11 items-center">運営コンソール</a>
              )}

              <section className="covo-account-danger" aria-labelledby="covo-account-removal-heading">
                <div>
                  <h3 id="covo-account-removal-heading">アカウントの削除</h3>
                  <p>削除すると元に戻せません。</p>
                </div>
                <button type="button" className="covo-account-delete" onClick={() => setAccountActionConfirm('delete')}>
                  アカウントを削除
                </button>
              </section>
            </>
          )}

          {/* 2. PROFILE EDITOR (2-Column with Live Card + Unsaved Bar) */}
          {tab === 'profile' && (
            <fieldset disabled={profileSaving} className="min-w-0 space-y-5">
              <div>
                <h2 className="text-xl font-bold text-[var(--dc-text-primary)]">プロフィール</h2>
                <div
                  className="mt-3 flex items-center gap-6 border-b text-sm font-semibold"
                  style={{ borderColor: 'var(--dc-border-subtle)' }}
                >
                  <button
                    type="button"
                    onClick={() => setProfileScope('user')}
                    className={`pb-2.5 border-b-2 transition-colors cursor-pointer ${
                      profileScope === 'user'
                        ? 'border-[var(--dc-brand)] text-[var(--dc-text-primary)]'
                        : 'border-transparent text-[var(--dc-text-muted)] hover:text-[var(--dc-text-primary)]'
                    }`}
                  >
                    ユーザープロフィール
                  </button>
                  <button
                    type="button"
                    onClick={() => setProfileScope('server')}
                    className={`pb-2.5 border-b-2 transition-colors cursor-pointer ${
                      profileScope === 'server'
                        ? 'border-[var(--dc-brand)] text-[var(--dc-text-primary)]'
                        : 'border-transparent text-[var(--dc-text-muted)] hover:text-[var(--dc-text-primary)]'
                    }`}
                  >
                    サーバーごとのプロフィール
                  </button>
                </div>
              </div>

              <div className="covo-profile-layout grid gap-6 items-start">
                {/* Left Editor Form (Covo-faithful hairline-separated sections) */}
                <div className="min-w-0 divide-y divide-[var(--dc-border-subtle)]">
                  {profileScope === 'server' ? (
                    state.servers.length === 0 ? (
                      <div
                        className="p-4 rounded-xl border text-xs text-[var(--dc-text-muted)] leading-relaxed"
                        style={{
                          backgroundColor: 'var(--dc-bg-elevated)',
                          borderColor: 'var(--dc-border-subtle)',
                        }}
                      >
                        まだ参加しているサーバーがありません。サーバーを作成または招待リンクから参加すると、サーバーごとのニックネームを設定できます。
                      </div>
                    ) : (
                      <div className="space-y-4 pb-2">
                        <div>
                          <label htmlFor="covo-profile-server" className="block text-sm font-semibold mb-1.5">
                            サーバーを選択
                          </label>
                          <select
                            id="covo-profile-server"
                            value={selectedServerId}
                            onChange={(e) => setSelectedServerId(e.target.value)}
                            className="w-full px-3 py-2 rounded-lg text-sm border outline-none focus:border-[var(--dc-brand)]"
                            style={{
                              backgroundColor: 'var(--dc-bg-input)',
                              color: 'var(--dc-text-primary)',
                              borderColor: 'var(--dc-border-strong)',
                            }}
                          >
                            {state.servers.map((srv) => (
                              <option key={srv.id} value={srv.id}>
                                {srv.name}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label htmlFor="covo-server-profile-name" className="block text-sm font-semibold mb-1.5">
                            サーバーニックネーム ({activeServerForPreview?.name ?? 'サーバー'})
                          </label>
                          <input
                            type="text"
                            id="covo-server-profile-name"
                            value={serverNickname}
                            onChange={(e) => setServerNickname(e.target.value)}
                            placeholder={me.displayName}
                            maxLength={32}
                            className="w-full px-3 py-2 rounded-lg text-sm border outline-none focus:border-[var(--dc-brand)]"
                            style={{
                              backgroundColor: 'var(--dc-bg-input)',
                              color: 'var(--dc-text-primary)',
                              borderColor: 'var(--dc-border-strong)',
                            }}
                          />
                          <p className="text-[11px] text-[var(--dc-text-muted)] mt-1">
                            このサーバーだけで使う名前です。空欄で保存すると、通常の表示名に戻ります。
                          </p>
                        </div>
                      </div>
                    )
                  ) : (
                    <>
                      <div className="pb-5 space-y-4">
                        <div>
                          <label className="block text-xs font-bold text-[var(--dc-text-secondary)] mb-1.5">
                            表示名
                          </label>
                          <input
                            type="text"
                            value={displayName}
                            onChange={(e) => setDisplayName(e.target.value)}
                            maxLength={32}
                            className="w-full px-3 py-2 rounded-lg text-sm border outline-none focus:border-[var(--dc-brand)]"
                            style={{
                              backgroundColor: 'var(--dc-bg-input)',
                              color: 'var(--dc-text-primary)',
                              borderColor: 'var(--dc-border-strong)',
                            }}
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-bold text-[var(--dc-text-secondary)] mb-1.5">
                            代名詞
                          </label>
                          <input
                            type="text"
                            value={pronouns}
                            onChange={(e) => setPronouns(e.target.value)}
                            placeholder="例: he/him, 彼"
                            maxLength={24}
                            className="w-full px-3 py-2 rounded-lg text-sm border outline-none focus:border-[var(--dc-brand)]"
                            style={{
                              backgroundColor: 'var(--dc-bg-input)',
                              color: 'var(--dc-text-primary)',
                              borderColor: 'var(--dc-border-strong)',
                            }}
                          />
                        </div>
                      </div>

                      <div className="py-5">
                        <label className="block text-xs font-bold text-[var(--dc-text-secondary)] mb-1.5">
                          カスタムステータス
                        </label>
                        <input
                          type="text"
                          value={customStatus}
                          onChange={(e) => setCustomStatus(e.target.value)}
                          placeholder="今の気分や作業内容を表示..."
                          maxLength={60}
                          className="w-full px-3 py-2 rounded-lg text-sm border outline-none focus:border-[var(--dc-brand)]"
                          style={{
                            backgroundColor: 'var(--dc-bg-input)',
                            color: 'var(--dc-text-primary)',
                            borderColor: 'var(--dc-border-strong)',
                          }}
                        />
                      </div>

                      {/* Avatar Decoration */}
                      <div className="py-5 space-y-2.5">
                        <label className="block text-xs font-bold text-[var(--dc-text-secondary)]">
                          アバターデコレーション
                        </label>
                        <div className="flex flex-wrap gap-2">
                          {AVATAR_DECORATIONS.map((d) => (
                            <button
                              key={d.id}
                              type="button"
                              onClick={() => setAvatarDecoration(d.id)}
                              aria-pressed={avatarDecoration === d.id}
                              className={`min-w-[76px] px-2 py-3 rounded-xl text-xs font-semibold border flex flex-col items-center gap-2 transition-colors cursor-pointer ${
                                avatarDecoration === d.id
                                  ? 'border-[var(--dc-brand)] bg-[var(--dc-brand)]/15 text-[var(--dc-text-primary)]'
                                  : 'border-[var(--dc-border-strong)] bg-[var(--dc-bg-elevated)] text-[var(--dc-text-secondary)] hover:bg-[var(--dc-bg-modifier-hover)]'
                              }`}
                            >
                              <span aria-hidden="true">
                                <AvatarWithStatus
                                  user={{ ...previewUser, avatarUrl: undefined }}
                                  size={34}
                                  showStatus={false}
                                  decorationOverride={d.id}
                                />
                              </span>
                              <span>{d.label}</span>
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* Banner Color */}
                      <div className="py-5 space-y-2.5">
                        <label className="block text-xs font-bold text-[var(--dc-text-secondary)]">
                          バナーカラー
                        </label>
                        <div className="flex items-center flex-wrap gap-2.5">
                          {BANNER_SWATCHES.map((c) => (
                            <button
                              key={c}
                              type="button"
                              onClick={() => setBannerColor(c)}
                              aria-label={`バナーカラー ${c}`}
                              aria-pressed={bannerColor.toUpperCase() === c}
                              className={`w-8 h-8 rounded-lg border border-[var(--dc-border-strong)] transition-transform cursor-pointer ${
                                bannerColor.toUpperCase() === c
                                  ? 'ring-2 ring-[var(--dc-text-primary)] ring-offset-2 ring-offset-[var(--dc-bg-canvas)]'
                                  : 'opacity-85 hover:opacity-100'
                              }`}
                              style={{ backgroundColor: c }}
                            />
                          ))}
                          <ColorPaletteButton color={bannerColor} onChange={setBannerColor} label="カスタムバナーカラー" />
                          {extendedProfile&&<button type="button" className="covo-secondary" disabled={bannerColor===originalBannerColor}
                            onClick={()=>setBannerColor(originalBannerColor)}>初期のバナーカラーに戻す</button>}
                        </div>
                      </div>

                      {/* Profile Theme 2-Color Gradient */}
                      <div className="py-5 space-y-2.5">
                        <div className="flex items-center gap-1.5">
                          <Palette className="w-3.5 h-3.5 text-[var(--dc-brand)]" />
                          <label className="text-xs font-bold text-[var(--dc-text-secondary)]">
                            プロフィールテーマ（2色グラデーション）
                          </label>
                        </div>
                        <div className="flex items-center flex-wrap gap-2">
                          {PROFILE_THEME_PRESETS.map((preset) => {
                            const selected =
                              profileThemeColors[0] === preset.colors[0] &&
                              profileThemeColors[1] === preset.colors[1];
                            return (
                              <button
                                key={preset.label}
                                type="button"
                                onClick={() => setProfileThemeColors(preset.colors)}
                                aria-pressed={selected}
                                className={`px-2.5 py-1.5 rounded-lg border text-xs font-medium flex items-center gap-2 cursor-pointer transition-colors ${
                                  selected
                                    ? 'border-[var(--dc-brand)] text-[var(--dc-text-primary)]'
                                    : 'border-[var(--dc-border-subtle)] text-[var(--dc-text-secondary)] hover:border-[var(--dc-border-strong)]'
                                }`}
                                style={{ backgroundColor: 'var(--dc-bg-elevated)' }}
                              >
                                <span
                                  className="w-4 h-4 rounded-full"
                                  style={{
                                    background: `linear-gradient(135deg, ${preset.colors[0]}, ${preset.colors[1]})`,
                                  }}
                                />
                                <span>{preset.label}</span>
                              </button>
                            );
                          })}
                        </div>
                        <div className="flex items-center gap-3 pt-1">
                          <div className="flex items-center gap-1.5 text-xs text-[var(--dc-text-muted)]">
                            <span>プライマリ</span>
                            <ColorPaletteButton color={profileThemeColors[0]} label="プロフィールテーマのプライマリ色"
                              onChange={color => setProfileThemeColors([color, profileThemeColors[1]])}/>
                          </div>
                          <div className="flex items-center gap-1.5 text-xs text-[var(--dc-text-muted)]">
                            <span>アクセント</span>
                            <ColorPaletteButton color={profileThemeColors[1]} label="プロフィールテーマのアクセント色"
                              onChange={color => setProfileThemeColors([profileThemeColors[0], color])}/>
                          </div>
                        </div>
                      </div>

                      {/* Bio with 190-char counter */}
                      <div className="pt-5">
                        <div className="flex items-center justify-between mb-1.5">
                          <label htmlFor="covo-profile-bio" className="text-sm font-semibold text-[var(--dc-text-primary)]">
                            自己紹介
                          </label>
                          <span id="covo-profile-bio-count" className="text-[11px] tabular-nums text-[var(--dc-text-muted)]">
                            {bio.length} / 190
                          </span>
                        </div>
                        <textarea
                          id="covo-profile-bio"
                          rows={4}
                          placeholder="好きなことや、ひとこと"
                          aria-describedby="covo-profile-bio-count"
                          maxLength={190}
                          value={bio}
                          onChange={(e) => setBio(e.target.value)}
                          className="w-full px-3 py-2 rounded-lg text-sm border outline-none focus:border-[var(--dc-brand)] resize-none"
                          style={{
                            backgroundColor: 'var(--dc-bg-input)',
                            color: 'var(--dc-text-primary)',
                            borderColor: 'var(--dc-border-strong)',
                          }}
                        />
                      </div>
                    </>
                  )}
                </div>

                <div className="covo-profile-preview order-first min-w-0">
                  <div className="rounded-2xl overflow-hidden">
                    <div
                      className="rounded-[13px] overflow-hidden"
                      style={{ background: `linear-gradient(160deg, color-mix(in srgb, var(--dc-bg-floating) 85%, ${previewColors[0]}), color-mix(in srgb, var(--dc-bg-floating) 85%, ${previewColors[1]}))` }}
                    >
                      {extendedProfile && profileScope !== 'server' ? (
                        <ProfileImageButton banner label="背景画像を変更" open={() => bannerInput.current?.click()}>
                          <span className="block h-[84px] covo-profile-banner" style={{ backgroundColor: previewUser.bannerColor }}>
                            {previewUser.bannerUrl && <img src={previewUser.bannerUrl} alt="" />}
                          </span>
                        </ProfileImageButton>
                      ) : <div className="h-[84px] covo-profile-banner" style={{ backgroundColor: previewUser.bannerColor }}>
                        {previewUser.bannerUrl && <img src={previewUser.bannerUrl} alt="" />}
                      </div>}
                      <div className="px-4 pb-4">
                        <div className="covo-profile-preview-avatar flex items-end justify-between -mt-9 mb-2.5">
                          {profileScope === 'server' ? (
                            <AvatarWithStatus user={previewUser} size={72} showStatus={false} />
                          ) : (
                            <ProfileImageButton label="プロフィール画像を変更" open={() => avatarInput.current?.click()}>
                              <AvatarWithStatus user={previewUser} size={72} showStatus={false} decorationOverride={avatarDecoration} />
                            </ProfileImageButton>
                          )}
                          {previewUser.badges && previewUser.badges.length > 0 && (
                            <div className="flex items-center gap-1 pt-2">
                              {previewUser.badges.map((b) => (
                                <BadgePill key={b} badge={b} />
                              ))}
                            </div>
                          )}
                        </div>

                        {previewUser.customStatus && (
                          <div
                            className="mb-2.5 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl border text-xs text-[var(--dc-text-secondary)] max-w-full"
                            style={{
                              backgroundColor: 'var(--dc-bg-elevated)',
                              borderColor: 'var(--dc-border-subtle)',
                            }}
                          >
                            <span className="w-2 h-2 rounded-full bg-[var(--dc-brand)] shrink-0" />
                            <span className="truncate">{previewUser.customStatus}</span>
                          </div>
                        )}

                        <div className="mb-3">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-base font-bold text-[var(--dc-text-primary)]">
                              {previewUser.displayName}
                            </span>
                            {previewUser.pronouns && (
                              <span className="text-[11px] px-1.5 py-0.5 rounded bg-[var(--dc-bg-elevated)] text-[var(--dc-text-muted)]">
                                {previewUser.pronouns}
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-[var(--dc-text-muted)]">
                            @{previewUser.username} · {getStatusLabelJa(previewUser.status)}
                          </div>
                        </div>

                        <div
                          className="p-3 rounded-xl space-y-2.5 border text-xs"
                          style={{
                            backgroundColor: 'var(--dc-bg-elevated)',
                            borderColor: 'var(--dc-border-subtle)',
                          }}
                        >
                          <div>
                            <div className="text-[11px] font-bold text-[var(--dc-text-muted)] mb-0.5">
                              自己紹介
                            </div>
                            <p className="text-[var(--dc-text-secondary)] leading-relaxed whitespace-pre-wrap break-words">
                              {previewUser.bio || '自己紹介がここに表示されます'}
                            </p>
                          </div>
                          <div>
                            <div className="text-[11px] font-bold text-[var(--dc-text-muted)] mb-0.5">
                              Covo参加日
                            </div>
                            <div className="text-[var(--dc-text-secondary)]">{me.joinedAt}</div>
                          </div>
                          
                        </div>
                      </div>
                    </div>
                  </div>
                  {profileScope !== 'server' && <div className="covo-profile-image-controls">
                    <AvatarEditor input={avatarInput} value={avatarUrl} suggestBanner={extendedProfile} change={(url,color)=>{
                      setAvatarUrl(url);
                      if (extendedProfile && (color || !url)) setBannerColor(color ?? originalBannerColor);
                    }} />
                    {extendedProfile && <AvatarEditor input={bannerInput} kind="banner" value={bannerUrl} change={setBannerUrl} />}
                  </div>}
                </div>
              </div>
            </fieldset>
          )}

          {tab === 'security' && (
            <section className="space-y-5" aria-labelledby="security-center-heading">
              <div className="rounded-xl border border-[var(--dc-border-subtle)] bg-[var(--dc-bg-sidebar)] p-4">
                <h2 id="security-center-heading" className="text-xl font-bold">セキュリティセンター</h2>
                <p className="mt-2 text-sm text-[var(--dc-text-secondary)]">使える端末、機種変更に備える回復コード、このブラウザーのチャットロックを管理できます。</p>
              </div>
              <HistorySync uid={state.currentUserId}/>

              {!chatLock && (isFirebaseMode && firebaseUser && deviceEnrollment ? (!managedDevice && (
                <DeviceSecurityPanel key={'vault-' + firebaseUser.uid} enrollment={deviceEnrollment}
                  recoveryAvailable={lifecycleConfigured} onDirectoryKnown={markDirectoryKnown} />
              )) : (
                <p className="text-sm text-[var(--dc-text-secondary)]">
                  端末鍵の登録と確認は、メールを確認済みのアカウントで利用できます。
                </p>
              ))}
              {!chatLock && isFirebaseMode && firebaseUser && lifecycleConfigured && directoryOwner === firebaseUser.uid && <DeviceLifecyclePanel key={'lifecycle-' + firebaseUser.uid} user={firebaseUser} onManaged={setManagedDevice} onSwitchAccount={()=>setLogoutConfirmOpen(true)} />}
              {!chatLock && isFirebaseMode && hasLoginProof(firebaseUser) && <PublicContactCard key={firebaseUser.uid} user={firebaseUser}/>}
              {!chatLock && isFirebaseMode && hasLoginProof(firebaseUser) && <TrustedDevicePanel key={'trusted-' + firebaseUser.uid + '-' + directoryOwner + '-' + managedDevice} user={firebaseUser} />}
              {isFirebaseMode && lifecycleConfigured && hasLoginProof(firebaseUser) && <SessionRevocationPanel user={firebaseUser} />}
              {isFirebaseMode && hasLoginProof(firebaseUser) && (chatLock
                ? <ChatLockPanel key={firebaseUser.uid + ':' + chatLock} user={firebaseUser} marker={chatLock} />
                : <details className="covo-section">
                    <summary className="covo-safety-summary">チャットのロックと暗証番号</summary>
                    <ChatLockPanel key={firebaseUser.uid} user={firebaseUser} marker={chatLock} />
                  </details>)}
              {state.appMode === 'demo' && (
                <p className="text-xs text-[var(--dc-text-secondary)]">
                  デモの会話はサンプルです。送信操作はこの画面だけで動作します。
                </p>
              )}
            </section>
          )}

          {tab === 'about' && <section className="covo-section covo-settings-about max-w-xl">
            <div className="flex items-center gap-4"><img src="/pwa-192x192.png" alt="" className="size-12 rounded-xl"/>
              <div><h2 className="font-semibold">Covo</h2><p className="text-sm text-[var(--dc-text-secondary)]">{installedDesktop?'Web 版 ':'バージョン '}{version}</p>
                {installedDesktop&&<p className="text-sm text-[var(--dc-text-secondary)]">Windows 版{installedDesktop.betaVersion?' Beta':''} {installedDesktop.appVersion||installedDesktop.betaVersion||'バージョン不明'}</p>}</div>
            </div>
            <div className="covo-settings-release">
              <button type="button" className="covo-secondary" disabled={updateStatus === 'checking'} onClick={() => void checkForUpdate()}>
                <RefreshCw size={15} aria-hidden="true"/>更新を確認する
              </button>
              <div role="status" className="covo-settings-release-status" data-state={updateStatus}>
                {updateStatus === 'latest' && <Check size={16} aria-hidden="true"/>}
                {updateStatus === 'failed' && <AlertTriangle size={16} aria-hidden="true"/>}
                <div>
                  {updateStatus === 'checking' && '確認しています…'}
                  {updateStatus === 'latest' && '最新バージョンです。'}
                  {updateStatus === 'available' && <><strong>利用できる更新があります。</strong><span>バージョン {updateVersion}</span></>}
                  {updateStatus === 'failed' && '更新を確認できませんでした。通信状況を確認してください。'}
                </div>
              </div>
            </div>
            <div className="covo-settings-about-footer">
              <button type="button" className="covo-secondary" onClick={()=>{
                const empty=window.dispatchEvent(new Event('covo-show-news',{cancelable:true}));
                if(empty)dispatch({type:'SHOW_TOAST',message:'現在配信中のお知らせはありません。'});
              }}>お知らせを確認</button>
              <button type="button" className="covo-secondary" onClick={() => licenses.current?.showModal()}>素材とライセンス</button>
            </div>
            <dialog ref={licenses} className="covo-history-dialog" aria-label="素材とライセンス">
              <header><h2>素材とライセンス</h2><button type="button" className="covo-icon" aria-label="ライセンス一覧を閉じる" onClick={() => licenses.current?.close()}><X size={18}/></button></header>
              <div className="covo-history-body">
              <ul className="mt-3 space-y-3 text-sm text-[var(--dc-text-secondary)]">
                <li><strong>Covoのロゴ</strong><br/>Covoのオリジナル素材</li>
                <li><strong>絵文字イラスト</strong><br/><a className="underline" href="https://github.com/jdecked/twemoji" target="_blank" rel="noopener noreferrer">Twemoji</a> · <a className="underline" href={extendedProfile ? '/twemoji-LICENSE.txt' : '/twemoji-17/LICENSE.txt'} target="_blank" rel="noopener">CC BY 4.0</a></li>
                <li><strong>絵文字の名称と分類</strong><br/><a className="underline" href={extendedProfile ? '/twemoji-UNICODE-LICENSE.txt' : '/twemoji-17/UNICODE-LICENSE.txt'} target="_blank" rel="noopener">Unicode / CLDR</a></li>
                <li><strong>操作アイコン</strong><br/><a className="underline" href={extendedProfile ? '/lucide-LICENSE.txt' : 'https://lucide.dev/license'} target="_blank" rel="noopener">Lucideのライセンス</a></li>
              </ul>
              </div>
            </dialog>
          </section>}
          {tab === 'diagnostics' && <DiagnosticPreview account={firebaseUser?.uid} key={firebaseUser?.uid ?? state.currentUserId} onSubmit={isFirebaseMode && lifecycleConfigured && hasLoginProof(firebaseUser)
              ? (submission, signal) => sendDiagnostic(firebaseUser, submission, signal) : undefined} />}

          {tab === 'privacy' && (
            <section className="space-y-4">
              <h2 className="text-xl font-bold">プライバシー・安全</h2>
              <div className="rounded-xl border border-[var(--dc-border-subtle)] bg-[var(--dc-bg-elevated)]">
                <div className="border-b border-[var(--dc-border-subtle)] p-4">
                  <h3 className="text-sm font-semibold">ブロック中のユーザー</h3>
                  <p className="mt-1 text-xs text-[var(--dc-text-secondary)]">ブロック中は、お互いに新しいDMを送れません。</p>
                </div>
                {blockedUsers.length === 0 ? (
                  <p className="p-4 text-sm text-[var(--dc-text-secondary)]">ブロック中のユーザーはいません。</p>
                ) : (
                  <ul className="divide-y divide-[var(--dc-border-subtle)]">
                    {blockedUsers.map(({ userId }) => {
                      const user = state.users[userId];
                      return (
                        <li key={userId} className="flex flex-wrap items-center gap-3 p-4">
                          {user && <AvatarWithStatus user={user} size={34} />}
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-semibold">{user?.displayName ?? 'ユーザー'}</p>
                            {user?.username && <p className="truncate text-xs text-[var(--dc-text-secondary)]">@{user.username}</p>}
                          </div>
                          <button type="button" className="covo-secondary min-h-11"
                            aria-label={(user?.displayName ?? 'ユーザー') + 'のブロックを解除'}
                            onClick={() => dispatch({ type: 'REMOVE_FRIEND_RELATION', userId })}>解除</button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </section>
          )}

          {/* 5. APPEARANCE */}
          {tab === 'appearance' && (
            <>
              <div>
                <h2 className="covo-settings-appearance-title text-xl font-bold text-[var(--dc-text-primary)]">外観</h2>
                <p className="text-xs text-[var(--dc-text-muted)] mt-1">
                  テーマや画面の密度・メッセージ表示をリアルタイムに切り替えられます。
                </p>
              </div>

              {/* Live Chat Preview */}
              <div
                className="covo-settings-chat-preview rounded-xl border p-4"
                aria-label="メッセージ表示のプレビュー"
                data-layout={state.appSettings.bubbleMessageMode ? 'bubbles' : state.appSettings.compactMessageMode ? 'compact' : 'standard'}
                style={{
                  position:"relative",paddingBottom:48,
                  backgroundColor: 'var(--dc-bg-canvas)',
                  borderColor: 'var(--dc-border-strong)',
                }}
              >
                <div className="flex items-start gap-3">
                  <AvatarWithStatus
                    user={state.users['u_yuki'] ?? PREVIEW_YUKI_USER}
                    size={38}
                    showStatus={false}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline gap-2">
                      <span className="text-sm font-bold text-[var(--dc-text-primary)]">ユキ</span>
                      <span className="text-[11px] text-[var(--dc-text-muted)]">今日 04:15</span>
                    </div>
                    <p
                      className="covo-settings-preview-body text-[var(--dc-text-primary)] mt-0.5"
                      style={{ fontSize: `${state.fontSize}px` }}
                    >
                      今日の予定、確認しました！
                    </p>
                  </div>
                </div>
                <div
                  className="flex items-start gap-3 covo-settings-preview-own"
                  style={{ marginTop: `${getMessageGroupSpacing(state.appSettings)}px` }}
                >
                  <AvatarWithStatus user={me} size={38} showStatus={false} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline gap-2">
                      <span className="text-sm font-bold text-[var(--dc-text-primary)]">
                        {me.displayName}
                      </span>
                      <span className="text-[11px] text-[var(--dc-text-muted)]">今日 04:16</span>
                    </div>
                    <p
                      className="covo-settings-preview-body text-[var(--dc-text-primary)] mt-0.5"
                      style={{ fontSize: `${state.fontSize}px` }}
                    >
                      テーマやフォントサイズの変更がここにリアルタイム反映されます ✨
                    </p>
                  </div>
                </div>
                <DisplayStudio state={state} me={me} peer={PREVIEW_YUKI_USER} dispatch={dispatch}/>
              </div>

              {/* Miniature Visual Theme Selector */}
              <div className="space-y-3">
                <h3 className="text-xs font-bold text-[var(--dc-text-secondary)]">テーマ</h3>
                <div className="covo-settings-themes grid grid-cols-2 gap-3">
                  {THEMES.map((t) => {
                    const active = state.slot===undefined&&state.theme === t.id;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => dispatch({ type: 'SET_THEME', theme: t.id })}
                        className={`p-3 rounded-xl border-2 text-left transition-all cursor-pointer ${
                          active
                            ? 'border-[var(--dc-brand)]'
                            : 'border-[var(--dc-border-subtle)] hover:border-[var(--dc-border-strong)]'
                        }`}
                        style={{ backgroundColor: 'var(--dc-bg-elevated)' }}
                      >
                        {/* Miniature UI Preview Artwork */}
                        <div
                          className="h-14 rounded-lg overflow-hidden border border-white/10 flex mb-2.5 relative"
                          style={{ backgroundColor: t.frameBg }}
                        >
                          <div className="w-3 h-full flex flex-col items-center gap-1 py-1.5">
                            <span className="w-1.5 h-1.5 rounded-full bg-[var(--dc-brand)]" />
                            <span className="w-1.5 h-1.5 rounded-full opacity-50" style={{ backgroundColor: t.textBg }} />
                          </div>
                          <div
                            className="w-8 h-full rounded-tl-md p-1 space-y-1"
                            style={{ backgroundColor: t.sidebarBg }}
                          >
                            <div className="h-1 w-full rounded opacity-35" style={{ backgroundColor: t.textBg }} />
                            <div className="h-1 w-4/5 rounded opacity-25" style={{ backgroundColor: t.textBg }} />
                          </div>
                          <div
                            className="flex-1 h-full p-1.5 space-y-1"
                            style={{ backgroundColor: t.canvasBg }}
                          >
                            <div className="h-1.5 w-3/4 rounded opacity-45" style={{ backgroundColor: t.textBg }} />
                            <div className="h-1.5 w-1/2 rounded opacity-25" style={{ backgroundColor: t.textBg }} />
                          </div>
                          {active && (
                            <span className="absolute top-1.5 right-1.5 w-4 h-4 rounded-full bg-[var(--dc-brand)] text-white flex items-center justify-center">
                              <Check className="w-2.5 h-2.5" />
                            </span>
                          )}
                        </div>
                        <div className="text-sm font-bold text-[var(--dc-text-primary)]">
                          {t.label}
                        </div>
                        <div className="text-[11px] text-[var(--dc-text-muted)] mt-0.5">
                          {t.desc}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <ThemeStudio uid={state.currentUserId} theme={state.theme} slot={state.slot}/>
              {/* Message Display Mode */}
              <div className="space-y-3 pt-4 border-t" style={{ borderColor: 'var(--dc-border-subtle)' }}>
                <h3 className="text-xs font-bold text-[var(--dc-text-secondary)]">メッセージの表示</h3>
                <div className="layout-options">
                  {['標準', 'コンパクト', '吹き出し'].map((label, i) => (
                    <button type="button" key={label}
                      aria-pressed={(state.appSettings.bubbleMessageMode ? 2 : state.appSettings.compactMessageMode ? 1 : 0) === i}
                      onClick={() => dispatch({type:'UPDATE_APP_SETTINGS', patch:{compactMessageMode:i===1,bubbleMessageMode:i===2}})}>
                      <span aria-hidden="true"><i/><i/><i/></span>{label}
                    </button>
                  ))}
                </div>
              </div>

              {/* UI Density Selector */}
              <div className="space-y-3 pt-4 border-t" style={{ borderColor: 'var(--dc-border-subtle)' }}>
                <h3 className="text-xs font-bold text-[var(--dc-text-secondary)]">UIの密度</h3>
                <div className="covo-settings-density grid gap-3">
                  {DENSITIES.map((d) => {
                    const active = state.density === d.id;
                    return (
                      <button
                        key={d.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => dispatch({ type: 'SET_DENSITY', density: d.id })}
                        className={`p-3 rounded-xl border-2 text-left transition-colors cursor-pointer ${
                          active
                            ? 'border-[var(--dc-brand)] bg-[var(--dc-brand)]/10'
                            : 'border-[var(--dc-border-subtle)] hover:border-[var(--dc-border-strong)]'
                        }`}
                      >
                        <div className="text-sm font-bold text-[var(--dc-text-primary)]">
                          {d.label}
                        </div>
                        <div className="text-[11px] text-[var(--dc-text-muted)] mt-1">
                          {d.desc}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Sliders */}
              <div className="space-y-5 pt-4 border-t" style={{ borderColor: 'var(--dc-border-subtle)' }}>
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="text-xs font-bold text-[var(--dc-text-secondary)]">
                      チャットフォント拡大率
                    </span>
                    <span className="text-xs font-mono-tabular text-[var(--dc-text-primary)]">
                      {state.fontSize}px
                    </span>
                  </div>
                  <input
                    type="range"
                    min={12}
                    max={20}
                    step={1}
                    value={state.fontSize}
                    onChange={(e) =>
                      dispatch({ type: 'SET_FONT_SIZE', size: Number(e.target.value) })
                    }
                    aria-label="チャットフォントサイズ"
                    aria-valuetext={state.fontSize + 'ピクセル'}
                    className="covo-settings-range"
                    style={{ '--covo-range-progress': `${Math.max(0, Math.min(100, (state.fontSize - 12) * 100 / 8))}%` } as React.CSSProperties}
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="text-xs font-bold text-[var(--dc-text-secondary)]">
                      メッセージグループ間のスペース
                    </span>
                    <span className="text-xs font-mono-tabular text-[var(--dc-text-primary)]">
                      {getMessageGroupSpacing(state.appSettings)}px
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={48}
                    step={1}
                    value={getMessageGroupSpacing(state.appSettings)}
                    onChange={(e) =>
                      dispatch({
                        type: 'UPDATE_APP_SETTINGS',
                        patch: state.appSettings.bubbleMessageMode
                          ? { bubbleMessageGroupSpacing: Number(e.target.value) }
                          : { messageGroupSpacing: Number(e.target.value) },
                      })
                    }
                    aria-label="メッセージグループ間のスペース"
                    aria-valuetext={getMessageGroupSpacing(state.appSettings) + 'ピクセル'}
                    className="covo-settings-range"
                    style={{ '--covo-range-progress': `${Math.max(0, Math.min(100, getMessageGroupSpacing(state.appSettings) * 100 / 48))}%` } as React.CSSProperties}
                  />
                </div>

                <div>
                  <label className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1 pb-1 text-xs font-bold text-[var(--dc-text-secondary)]">
                    <span>画面下の余白</span>
                    <span className="tabular-nums">{(state.appSettings.bottomSpacing ?? 0) > 0 ? '+' : ''}{state.appSettings.bottomSpacing ?? 0} px</span>
                    <input type="range" min={-16} max={24} step={1}
                      aria-label="画面下の余白"
                      value={state.appSettings.bottomSpacing ?? 0}
                      onChange={event => dispatch({type:'UPDATE_APP_SETTINGS',patch:{bottomSpacing:Number(event.target.value)}})}
                      className="covo-settings-range col-span-2" style={{ '--covo-range-progress': `${((state.appSettings.bottomSpacing ?? 0) + 16) * 2.5}%` } as React.CSSProperties} />
                  </label>
                  <p className="text-xs text-[var(--dc-text-muted)]">入力欄とプロフィールの位置を調整できます。設定はこの端末に保存されます。</p>
                  <button type="button" className="covo-secondary mt-2" disabled={!state.appSettings.bottomSpacing}
                    onClick={() => dispatch({type:'UPDATE_APP_SETTINGS',patch:{bottomSpacing:0}})}>標準の余白に戻す</button>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="text-xs font-bold text-[var(--dc-text-secondary)]">
                      ズームレベル
                    </span>
                    <span className="text-xs font-mono-tabular text-[var(--dc-text-primary)]">
                      {state.appSettings.zoomLevel}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={85}
                    max={115}
                    step={5}
                    value={state.appSettings.zoomLevel}
                    onChange={(e) =>
                      dispatch({
                        type: 'UPDATE_APP_SETTINGS',
                        patch: { zoomLevel: Number(e.target.value) },
                      })
                    }
                    aria-label="ズームレベル"
                    aria-valuetext={state.appSettings.zoomLevel + 'パーセント'}
                    className="covo-settings-range"
                    style={{ '--covo-range-progress': `${Math.max(0, Math.min(100, (state.appSettings.zoomLevel - 85) * 100 / 30))}%` } as React.CSSProperties}
                  />
                </div>
              </div>
            </>
          )}

          {/* 6. ACCESSIBILITY */}
          {tab === 'accessibility' && (
            <>
              <div>
                <h2 className="text-xl font-bold text-[var(--dc-text-primary)]">アクセシビリティ</h2>
                <p className="text-xs text-[var(--dc-text-muted)] mt-1">
                  画面の動きを調整できます。
                </p>
              </div>
              <div className="space-y-3">
                <div
                  className="p-4 rounded-xl border flex items-center justify-between gap-4"
                  style={{
                    backgroundColor: 'var(--dc-bg-elevated)',
                    borderColor: 'var(--dc-border-subtle)',
                  }}
                >
                  <div>
                    <div className="text-sm font-semibold text-[var(--dc-text-primary)]">
                      モーションを減らす
                    </div>
                    <div className="text-xs text-[var(--dc-text-muted)]">
                      画面の切り替えや、メニューを開閉するときの動きを減らします。
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={state.appSettings.reduceMotion}
                    onChange={(v) =>
                      dispatch({ type: 'UPDATE_APP_SETTINGS', patch: { reduceMotion: v } })
                    }
                    ariaLabel="モーションを減らす"
                  />
                </div>
              </div>
            </>
          )}

          {tab === 'text_images' && (
            <section className="space-y-4">
              <h2 className="text-xl font-bold">メッセージ</h2>
              <SettingsSwitchRow label="Enterで送信" description="オンならEnterで送信、Shift＋Enterで改行します。オフならEnterで改行し、送信ボタンで送ります。"
                checked={state.appSettings.enterToSend} onChange={(enterToSend) => dispatch({ type: 'UPDATE_APP_SETTINGS', patch: { enterToSend } })} />
            </section>
          )}

          {/* 9. NOTIFICATIONS */}
          {tab === 'notifications' && (
            <>
              <h2 className="text-xl font-bold text-[var(--dc-text-primary)]">通知</h2>
              <NotificationHistory uid={state.currentUserId} />

              <SettingsSwitchRow label="未読バッジを表示" description="サーバー一覧やトーク一覧、通知ボタンに未読の印を表示します。受信ボックスでは引き続き未読を確認できます。"
                checked={state.appSettings.unreadBadge} onChange={(unreadBadge) => dispatch({ type: 'UPDATE_APP_SETTINGS', patch: { unreadBadge } })} />

              {usesWindowsNotices()?<WindowsNoticeSettings key={state.currentUserId} uid={state.currentUserId}/>: <section className="covo-section space-y-4">
                <div className="flex gap-3 items-start">
                  <span className="rounded-xl bg-[var(--dc-bg-input)] p-2.5"><Bell size={20} /></span>
                  <div><h3 className="font-semibold">この端末のプッシュ通知</h3>
                    <p className="text-sm mt-1 text-[var(--dc-text-secondary)]">通知をオンにした各ブラウザーとアプリに届きます。同じブラウザーの複数タブにはまとめて1件届きます。すぐに読んだ投稿は通知を控え、連続した新着はまとめます。本文や名前は表示しません。</p>
                  </div>
                </div>
                {!isFirebaseMode || !firebaseUser ? <p>ログイン後に設定できます。</p> : !isPushSupported() ?
                  <p className="text-sm">対応ブラウザーで開いてください。iPhoneではホーム画面に追加したCovoから設定できます。</p> :
                  <fieldset disabled={pushBusy || checkingPush} className="grid gap-3 min-w-0 disabled:opacity-70">
                    {pushSubscribed ? <>
                      <fieldset disabled={policy?.pushUpdate} className="grid gap-3 disabled:opacity-60"><SettingsSwitchRow label="ダイレクトメッセージ" description="個人宛の新着をお知らせします。" checked={choices.dm} onChange={dm=>void changePush('update',{...choices,dm})} />
                      <SettingsSwitchRow label="サーバー" description="参加中のチャンネルが対象です。ミュート中の通知は届きません。" checked={choices.group} onChange={group=>void changePush('update',{...choices,group})} /></fieldset>
                      <div className="flex flex-wrap gap-2">
                        <button className="covo-primary" type="button" disabled={policy?.pushTest} onClick={()=>void changePush('test')}>テスト通知を送る</button>
                        <button className="covo-secondary" type="button" onClick={()=>void changePush('disable')}>この端末の通知を解除</button>
                      </div>
                    </> : <button className="covo-primary justify-self-start" type="button" disabled={policy?.pushSave} onClick={()=>void changePush('enable')}>通知を有効にする</button>}
                  </fieldset>}
                {(pushBusy || checkingPush) && <p className="covo-loading" role="status"><span className="covo-spinner" />{checkingPush?'通知の登録を確認中…':'処理中…'}</p>}
                {pushStatusNote && <p role="status" className="text-sm">{pushStatusNote}</p>}
              </section>}
            </>
          )}

          {/* 10. KEYBINDS */}
          {tab === 'keybinds' && (
            <>
              <h2 className="text-xl font-bold text-[var(--dc-text-primary)]">キーボード操作</h2>
              <div
                className="rounded-xl border divide-y divide-[var(--dc-border-subtle)]"
                style={{
                  backgroundColor: 'var(--dc-bg-elevated)',
                  borderColor: 'var(--dc-border-subtle)',
                }}
              >
                {[
                  { action: 'クイックスイッチャーを開く', keys: 'Ctrl / ⌘ + K' },
                  { action: 'モーダル / 設定を閉じる', keys: 'Esc' },
                  { action: state.appSettings.enterToSend ? 'メッセージを送信' : 'メッセージ内で改行', keys: 'Enter' },
                  ...(state.appSettings.enterToSend ? [{ action: 'メッセージ内で改行', keys: 'Shift + Enter' }] : []),
                  { action: 'サイドバー幅を調整', keys: '境界線で ← / →' },
                  { action: 'サイドバー幅をリセット', keys: '境界線で Enter またはダブルクリック' },
                ].map((kb) => (
                  <div key={kb.action} className="px-4 py-3 flex items-center justify-between text-xs">
                    <span className="font-medium text-[var(--dc-text-primary)]">{kb.action}</span>
                    <kbd className="px-2 py-1 rounded bg-[var(--dc-bg-sidebar)] border border-[var(--dc-border-strong)] font-mono-tabular text-[11px] text-[var(--dc-text-secondary)]">
                      {kb.keys}
                    </kbd>
                  </div>
                ))}
              </div>
            </>
          )}

        </div>

        {/* Bottom Unsaved Changes Bar (Profile Tab) */}
        <AnimatedPresence show={tab === 'profile' && hasProfileChanges} durationMs={150}>
          {(saveBarExiting) => (
            <div
              className={`${
                saveBarExiting ? 'animate-dc-savebar-out' : 'animate-dc-savebar'
              } covo-profile-save sticky z-10 mx-auto mt-4 max-w-3xl`}
            >
              <div className="covo-profile-save-surface px-4 py-2.5 rounded-xl border flex flex-wrap items-center justify-between gap-3">
                <span className="text-xs font-semibold text-[var(--dc-text-primary)]">
                  変更内容を保存しますか？
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={profileSaving}
                    onClick={resetProfileDraft}
                    className="px-3 py-1.5 rounded text-xs font-semibold text-[var(--dc-text-secondary)] hover:underline cursor-pointer"
                  >
                    リセット
                  </button>
                  <button
                    type="button"
                    disabled={profileSaving||(profileScope==='server'?policy?.nickname:policy?.profile)}
                    onClick={saveProfileDraft}
                    className="px-4 py-1.5 rounded-md text-xs font-semibold bg-[#314969] hover:bg-[#415d85] text-white transition-colors cursor-pointer"
                  >
                    {(profileScope==='server'?policy?.nickname:policy?.profile)?'保存はメンテナンス中です':profileSaving ? '保存中…' : '変更を保存'}
                  </button>
                </div>
              </div>
            </div>
          )}
        </AnimatedPresence>

        </div>
      </div>

        <dialog ref={discardProfile} className="covo-history-dialog" aria-label="未保存のプロフィール変更">
          <header><h2>プロフィールの変更を破棄しますか？</h2></header>
          <div className="covo-history-body space-y-4">
            <p className="text-sm text-[var(--dc-text-secondary)]">保存していない変更があります。</p>
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" autoFocus className="covo-secondary" onClick={() => discardProfile.current?.close()}>編集に戻る</button>
              <button type="button" className="covo-secondary text-[var(--dc-danger-fg)]" onClick={() => {
                discardProfile.current?.close();
                dispatch({ type: 'SET_MODAL', modal: null });
              }}>破棄して閉じる</button>
            </div>
          </div>
        </dialog>

        {/* Inline Account Field Edit Dialog */}
        {renderedEditingField && (
          <div
            className={`${
              editingFieldExiting ? 'animate-dc-backdrop-out' : 'animate-dc-backdrop'
            } covo-dialog-backdrop fixed inset-0 z-50 bg-black/65 flex items-center justify-center px-4`}
            onMouseDown={() => setEditingField(null)}
          >
            <form
              onMouseDown={(e) => e.stopPropagation()}
              onSubmit={async (e) => {
                e.preventDefault();
                if (renderedEditingField === 'username') {
                  const name = fieldDraft.trim().replace(/^@/, '').toLowerCase();
                  if (renaming) return;
                  if (!/^[a-z0-9_]{3,24}$/.test(name) || name.includes('__') || /^_|_$/.test(name)) {
                    setHandleError('半角英数字と区切りの _ で3〜24文字にしてください。'); return;
                  }
                  setRenaming(true);
                  try {
                    if (isFirebaseMode) await renameUser(me, name);
                    else if (Object.values(state.users).some(u => u.id !== me.id && u.username === name)) throw Error('TAKEN');
                    dispatch({ type: 'UPDATE_MY_ACCOUNT', payload: { username: name } });
                    setEditingField(null);
                  } catch (error) {
                    setHandleError(error instanceof Error && error.message === 'TAKEN'
                      ? 'このユーザーIDはすでに使われています。' : '変更できませんでした。接続を確認し、再度お試しください。');
                  } finally { setRenaming(false); }
                  return;
                }
                if (renderedEditingField === 'password') {
                  if (fieldDraft.length < 6) {
                    dispatch({
                      type: 'SHOW_TOAST',
                      message: 'パスワードは6文字以上で入力してください',
                    });
                    return;
                  }
                  if (isFirebaseMode && firebaseUser) {
                    try {
                      await updatePasswordForCurrentUser(fieldDraft);
                      dispatch({ type: 'SHOW_TOAST', message: 'パスワードを更新しました' });
                    } catch (err) {
                      const code = err instanceof Error ? err.message : '';
                      dispatch({
                        type: 'SHOW_TOAST',
                        message:
                          code === 'REQUIRES_RECENT_LOGIN'
                            ? 'セキュリティ保護のため、一度ログアウトし再ログインしてから変更してください'
                            : code === 'WEAK_PASSWORD'
                              ? 'パスワードは6文字以上で入力してください'
                              : 'パスワードの更新に失敗しました',
                      });
                    }
                  } else {
                    dispatch({ type: 'SHOW_TOAST', message: 'パスワードを更新しました' });
                  }
                } else if (fieldDraft.trim()) {
                  dispatch({
                    type: 'UPDATE_MY_ACCOUNT',
                    payload: { [renderedEditingField]: fieldDraft.trim() },
                  });
                  dispatch({ type: 'SHOW_TOAST', message: 'アカウント情報を更新しました' });
                }
                setEditingField(null);
              }}
              className={`${
                editingFieldExiting ? 'animate-dc-modal-out' : 'animate-dc-modal'
              } dc-floating-surface w-full max-w-md rounded-xl border p-6 space-y-4`}
            >
              <div className="flex items-center justify-between">
                <h3 className="text-base font-bold text-[var(--dc-text-primary)]">
                  {renderedEditingField === 'displayName'
                    ? '表示名を変更'
                    : renderedEditingField === 'username'
                      ? 'ユーザーIDを変更'
                      : renderedEditingField === 'email'
                        ? 'メールアドレスを変更'
                          : 'パスワードを変更'}
                </h3>
                <button
                  type="button"
                  onClick={() => setEditingField(null)}
                  className="text-[var(--dc-text-muted)] hover:text-[var(--dc-text-primary)] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {renderedEditingField === 'username' && <p className="text-sm text-[var(--dc-text-secondary)]">フレンド検索用のユーザーIDです。保存時に空きを確認します。</p>}
              {handleError && renderedEditingField === 'username' && <p role="alert" className="text-sm text-red-400">{handleError}</p>}
              <input
                type={renderedEditingField === 'password' ? 'password' : 'text'}
                aria-label={renderedEditingField === 'username' ? 'ユーザーID' : undefined}
                value={fieldDraft}
                disabled={renaming} onChange={(e) => { setHandleError(''); setFieldDraft(e.target.value); }}
                autoFocus
                required
                placeholder={renderedEditingField === 'password' ? '新しいパスワードを入力...' : ''}
                className="w-full px-3 py-2 rounded-lg text-sm border outline-none focus:border-[var(--dc-brand)]"
                style={{
                  backgroundColor: 'var(--dc-bg-input)',
                  color: 'var(--dc-text-primary)',
                  borderColor: 'var(--dc-border-strong)',
                }}
              />

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingField(null)}
                  className="px-4 py-1.5 text-xs font-semibold text-[var(--dc-text-secondary)] hover:underline cursor-pointer"
                >
                  キャンセル
                </button>
                <button
                  type="submit" disabled={renaming}
                  className="px-4 py-1.5 rounded-md text-xs font-semibold bg-[var(--dc-brand)] hover:bg-[var(--dc-brand-hover)] text-white cursor-pointer"
                >
                  {renaming ? '確認中…' : '完了'}
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Logout Confirmation Dialog */}
        <AnimatedPresence show={logoutConfirmOpen} durationMs={145}>
          {(logoutExiting) => (
            <div
              className={`${
                logoutExiting ? 'animate-dc-backdrop-out' : 'animate-dc-backdrop'
              } covo-dialog-backdrop fixed inset-0 z-50 bg-black/65 flex items-center justify-center px-4`}
              onMouseDown={() => setLogoutConfirmOpen(false)}
            >
              <div
                onMouseDown={(e) => e.stopPropagation()}
                className={`${
                  logoutExiting ? 'animate-dc-modal-out' : 'animate-dc-modal'
                } dc-floating-surface w-full max-w-sm max-h-[85dvh] overflow-y-auto rounded-xl border p-6 space-y-4`}
              >
                <div className="flex items-center gap-2.5 text-[#F23F42]">
                  <AlertTriangle className="w-5 h-5 shrink-0" />
                  <h3 className="text-base font-bold text-[var(--dc-text-primary)]">ログアウト</h3>
                </div>
                <p className="text-xs text-[var(--dc-text-secondary)] leading-relaxed">
                  {firebaseUser
                    ? 'ログアウトするとログイン画面に戻ります。よろしいですか？'
                    : 'デモプレビューを終了してログイン画面に戻りますか？'}
                </p>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setLogoutConfirmOpen(false)}
                    className="px-4 py-1.5 text-xs font-semibold text-[var(--dc-text-secondary)] hover:underline cursor-pointer"
                  >
                    キャンセル
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      setLogoutConfirmOpen(false);
                      dispatch({ type: 'SET_MODAL', modal: null });
                      if (onLogout) {
                        await onLogout();
                      }
                      dispatch({ type: 'SHOW_TOAST', message: 'ログアウトしました' });
                    }}
                    className="px-4 py-1.5 rounded-md text-xs font-semibold bg-[#DA373C] hover:bg-[#A12828] text-white cursor-pointer"
                  >
                    ログアウト
                  </button>
                </div>
              </div>
            </div>
          )}
        </AnimatedPresence>

        {/* Account Disable / Delete Confirmation Modal */}
        <AnimatedPresence show={Boolean(accountActionConfirm)} durationMs={145}>
          {(actionExiting) => (
            <div
              className={`${
                actionExiting ? 'animate-dc-backdrop-out' : 'animate-dc-backdrop'
              } covo-dialog-backdrop fixed inset-0 z-50 bg-black/65 flex items-center justify-center px-4`}
            >
              <div
                onMouseDown={(e) => e.stopPropagation()}
                className={`${
                  actionExiting ? 'animate-dc-modal-out' : 'animate-dc-modal'
                } dc-floating-surface w-full max-w-sm max-h-[85dvh] overflow-y-auto rounded-xl border p-6 space-y-4`}
              >
                <div className="flex items-center gap-2.5 text-[#F23F42]">
                  <AlertTriangle className="w-5 h-5 shrink-0" />
                  <h3 className="text-base font-bold text-[var(--dc-text-primary)]">
                    アカウントの削除
                  </h3>
                </div>
                {isFirebaseMode && firebaseUser
                  ? <AccountDeletionPanel user={firebaseUser} onClose={() => setAccountActionConfirm(null)} />
                  : <div className="space-y-3">
                    <p className="text-sm">デモを終了してログイン画面へ戻ります。</p>
                    <button type="button" className="covo-secondary min-h-11" onClick={() => setAccountActionConfirm(null)}>キャンセル</button>
                    <button type="button" className="covo-primary min-h-11" onClick={() => {
                      setAccountActionConfirm(null);
                      dispatch({ type: 'SET_MODAL', modal: null });
                      void onLogout?.();
                    }}>デモを終了</button>
                  </div>}
              </div>
            </div>
          )}
        </AnimatedPresence>

    </div>
    </div>
  );
};
