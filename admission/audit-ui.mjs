import {readFileSync,readdirSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const root=new URL('../src/',import.meta.url);
const read=f=>readFileSync(f,'utf8').replaceAll('\r\n','\n');
const source=f=>read(new URL(f,root));
const local=f=>read(new URL(f,import.meta.url));
const unique=arr=>[...new Set(arr)].sort();
const actions=text=>unique(Array.from(text.matchAll(/\btype:\s*['"]([A-Z_0-9]+)['"]/g),m=>m[1]));
export function auditUI(meta,check){
 const dependencies=Object.keys(meta.inputs).filter(x=>x.startsWith('src/')).map(x=>x.slice(4));
 const allowed=/^(data\/defaultAppSettings\.ts|(services\/requestDeadline|security\/(linkCard|diagnosticSchema|diagnostics|autoDiagnostics)|types\/reports|crypto\/deviceLifecycle)\.ts|components\/palette\.ts|components\/(ThemeStudio|AppNotifications|LoadingSkeleton|ChatDraftRooms|ChatTimeline|DmAttachmentDraft|AttachmentZoomImage|AvatarWithStatus|AnimatedPresence|Tooltip|InboxPopover|TitleBar|DesktopBar|WindowsDownload|ServerRail|ChannelSidebar|UserDock|FriendsView|LastOnline|SafeTextLinks|MessageLinkCard|MobileWorkspace)\.tsx|hooks\/(useAttachmentSelection|useLocalChatDraft|useMobileViewport)\.ts|emoji-assets\/twemojiCodes\.json|security\/attachmentLimits\.ts|utils\/(appRelease|desktopSession|messageSearch|touchMenus|secureMessageActions|attachmentPreview|attachmentMedia|chatComposer|localChatState|profilePreferences|quietScrollbars|authFields|covoLogic|covoModel)\.ts|crypto\/(deviceKeys|browserSecret|generatedDeviceVault|deviceStore)\.ts)$/;
 assert.deepEqual(dependencies.filter(x=>!allowed.test(x)),[],'Review new legacy dependency before including it in admission');
 const pages=readdirSync(root,{recursive:true}).map(f=>f.replaceAll('\\','/')).filter(f=>f.endsWith('.tsx')).sort();
 assert.equal(local('ChatTimeline.tsx'),(s=>s.replace('../utils/desktopSession','../src/utils/desktopSession').replace('const unobstructed=','const scope=viewport!.getRootNode() as Document|ShadowRoot;\n      const unobstructed=').replace("!document.querySelector('dialog","!scope.querySelector('dialog").replaceAll("document.elementFromPoint","scope.elementFromPoint"))(source('components/ChatTimeline.tsx')),'Recheck shadow DOM timeline changes');
 for(const name of ['ExpressionCrop','ServerExpressionImage','ServerExpressions']){
  assert.equal(local(name+'.tsx'),source('components/'+name+'.tsx').replace('./LoadingSkeleton','../src/components/LoadingSkeleton').replace('../services/serverExpressions','./artClient').replaceAll('Expression(scope.server,','Expression(scope,'),name);
 }
 assert.equal(source('utils/secureMessageActions.ts').split('reactionChoices = ')[1].split(' as const')[0],"['👍', '❤️', '😂', '🎉', '👀', '🔥', '😀', '😎', '🤔', '👏', '🙌', '✨', '🐱', '🚀']",'Stored reaction bits require stable order');
 const partial={SecureMessageSearch:'読み込み済みの本文を検索',ChatTimeline:'原本の表示領域判定を新画面に対応',ChatEmojiPicker:'標準・サーバー独自素材',ServerExpressions:'元の編集・切り抜き画面、D1で管理',ExpressionCrop:'原本移植',ServerExpressionImage:'新環境の画像経路に接続',ReadReceipt:'既読一覧を移植',SecureMessageControls:'返信・長押し・通報。アルバムは未照合',SecureDm:'ヘッダー・検索・本文・アルバム・入力を部分移植',SecureGroupChat:'ヘッダー・検索・本文・アルバム・入力を部分移植',DmAttachmentCard:'画像・動画・音声の部分移植',AuthScreen:'認証先を変更',LoginMethods:'連携先を変更',UserSettingsModal:'ログイン方法、外観、モーション、Enter送信、キーボード操作、アプリ情報を部分移植',PlatformConsole:'外枠のみ',PlatformAccess:'申請一覧・署名承認・却下'};
 const original=source('components/UserSettingsModal.tsx');
 const display=local('display.tsx');
 const start=original.indexOf("{tab === 'appearance' &&");
 const end=original.indexOf("{tab === 'text_images' &&",start);
 assert.ok(end>start&&start>0&&display.includes(original.slice(start,end).trim()),'Original display settings changed');
 const reducer=actions(source('state/covoReducer.ts').split('export function covoReducer')[0]);
 const implemented=unique([...local('workspace.tsx').matchAll(/case '([A-Z_]+)'/g),...display.matchAll(/a.type==='([A-Z_]+)'/g)].map(m=>m[1]));
 const findings=pages.map(file=>{
  const name=file.split('/').pop().slice(0,-4);
  const text=source(file),used=dependencies.includes(file);
  const services=unique([...text.matchAll(/from ['"]([^'"]+)['"]/g)].map(m=>m[1]).filter(m=>/firebase|services\/|security\/|crypto\//.test(m)).map(x=>x.split('/').pop()));
  return {file,status:used?'原本を参照':partial[name]||'原本未接続',services,ops:actions(text),used};
 });
 const lines=['# 40M-9D　元の画面と操作の対応表','',
 '旧 src の TSX '+pages.length+' ファイルと、状態更新の操作名 '+reducer.length+' 種を確認。新環境の起動ビルドから原本を参照する TSX は '+findings.filter(f=>f.used).length+' ファイル。画面や機能の完了率を表す数値ではありません。','',
 '原本参照はビルドの依存関係、操作はコード内の文字列、直接依存は import 名を集計。間接依存・動的な操作・サーバーだけの機能には別途確認が必要です。原本未接続でも試作画面で一部動作する場合があります。','',
 '| 元ファイル | 新環境 | 旧サービス等への直接参照（型を含む） |','|---|---|---|',
 ...findings.map(f=>'| '+f.file+' | '+f.status+' | '+(f.services.join('、')||'—')+' |'),'',
 '## 操作ごとの確認','',
 '分岐ありでも一部のみ対応。SET_MODAL は設定とサーバー入口、REMOVE_FRIEND_RELATION は未承認の申請だけ。UPDATE_APP_SETTINGS は表示とEnter送信のみ。分岐なしには試作画面から直接呼ぶ処理も含みます。','',
 '| 操作 | 新しい画面の分岐 | 元の呼び出し元候補 |','|---|---|---|',
 ...reducer.map(a=>'| '+a+' | '+(implemented.includes(a)?'あり・要照合':'なし')+' | '+(findings.filter(f=>f.ops.includes(a)).map(f=>f.file.split('/').pop().slice(0,-4)).join('、')||'要追跡')+' |'),''];
 const file=new URL('../chat-lab/ui-audit.md',import.meta.url),result=lines.join('\n');
 if(check)assert.equal(read(file),result);else writeFileSync(file,result);
 console.log(lines[2]);
}
