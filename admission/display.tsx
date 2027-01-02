import {paint,displayColor,book,trial} from '../src/components/palette';
import {ThemeStudio} from '../src/components/ThemeStudio';
import {getMessageGroupSpacing,INITIAL_APP_SETTINGS} from '../src/data/defaultAppSettings';
import React from 'react';
import {DisplayStudio} from './DisplayStudio';
import {Check} from 'lucide-react';
import {AvatarWithStatus} from '../src/components/AvatarWithStatus';
import type {ThemeId,UiDensity,User} from '../src/types/covo';
import type {CovoAction} from '../src/state/covoReducer';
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
const initial={theme:'ash' as ThemeId,density:'default' as UiDensity,fontSize:15,appSettings:{...INITIAL_APP_SETTINGS,bubbleMessageMode:false}};
type Display=typeof initial & {selectedTint?:number;tint?:number;chatWidth?:number};
const key=(uid:string)=>'next-display/'+uid;
export function load(uid:string):Display{
 try{
  const x=JSON.parse(localStorage.getItem(key(uid))||'null');
  if(THEMES.some(t=>t.id===x?.theme)&&DENSITIES.some(t=>t.id===x.density)&&
     x.fontSize>=10&&x.fontSize<=30&&x.appSettings.zoomLevel>=50&&x.appSettings.zoomLevel<=200&&
     x.appSettings.messageGroupSpacing>=0&&x.appSettings.messageGroupSpacing<=48)return {...x,appSettings:{...initial.appSettings,...x.appSettings,
      // Older preferences stored one value for both layouts.
      bubbleMessageGroupSpacing:x.appSettings.bubbleMessageGroupSpacing??(x.appSettings.messageGroupSpacing===INITIAL_APP_SETTINGS.messageGroupSpacing
        ?INITIAL_APP_SETTINGS.bubbleMessageGroupSpacing:x.appSettings.messageGroupSpacing),
      bottomSpacing:Number.isInteger(x.appSettings.bottomSpacing)&&x.appSettings.bottomSpacing>=-16&&x.appSettings.bottomSpacing<=24?x.appSettings.bottomSpacing:0}};
 }catch{}
 return initial;
}
export function useDisplay(uid:string){
 const [prefs,set]=React.useState(()=>load(uid));
 React.useLayoutEffect(()=>{
  const sync=()=>set({...load(uid)});
  // Activity reconnects after missing changes while parked.
  sync();
  const storage=(e:StorageEvent)=>{if(e.key===key(uid))sync()};
  window.addEventListener('storage',storage);window.addEventListener('next-display',sync);
  return ()=>{window.removeEventListener('storage',storage);window.removeEventListener('next-display',sync)};
 },[uid]);
 const index=book(uid).items.findIndex(x=>x.id===prefs.selectedTint);
 const slot=index<0?undefined:index;
 const temp=trial(uid);
 return {...prefs,slot,...displayColor(uid,slot),...(temp?{chatWidth:temp.width,fontSize:temp.fontSize,appSettings:{...prefs.appSettings,messageGroupSpacing:temp.gap,bubbleMessageGroupSpacing:temp.gap}}:{})};
}
export function attributes(p:Display){
 return {'data-theme':p.theme,'data-density':p.density,'data-reduce-motion':String(p.appSettings.reduceMotion),
  style:{...paint(p.tint),'--covo-chat-width':p.chatWidth&&p.chatWidth>=520&&p.chatWidth<=1640?p.chatWidth+'px':'100%','--covo-message-font':p.fontSize+'px','--covo-message-gap':getMessageGroupSpacing(p.appSettings)+'px','--covo-bottom-adjust':(p.appSettings.bottomSpacing??0)+'px'} as React.CSSProperties};
}
export function DisplaySettings({uid,me,tab}:{uid:string,me:User,tab:string}){

 const prefs=useDisplay(uid),state={...prefs,currentUserId:uid,users:{} as Record<string,User>};
 const [error,failed]=React.useState(false);
 function dispatch(a:CovoAction){
  const old=load(uid);
  const change=a.type==='SET_THEME'?{theme:a.theme,selectedTint:undefined}:a.type==='SET_DENSITY'?{density:a.density}:
   a.type==='SET_FONT_SIZE'?{fontSize:a.size}:a.type==='UPDATE_APP_SETTINGS'?{appSettings:{...old.appSettings,...a.patch}}:{};
  try{
   localStorage.setItem(key(uid),JSON.stringify({...old,...change}));
   window.dispatchEvent(new Event('next-display'));failed(false);
  }catch{failed(true)}
 }
 return <div className="covo-settings-display">{error&&<p role="alert">この端末に設定を保存できませんでした。</p>}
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
 </div>
}
