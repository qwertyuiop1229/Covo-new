import {dirname as parentDirectory} from 'node:path';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';
import { chromium, webkit } from 'playwright';

const { outputFiles: [fixture] } = await build({
  stdin: { resolveDir: parentDirectory(import.meta.dirname), loader: 'tsx', contents: `
    import { useState } from 'react';
    import { createRoot } from 'react-dom/client';
    import { MemberRoleEditor } from '../../src/components/MemberRoleEditor';
    import { ColorPaletteButton, ColorPaletteField } from '../../src/components/RoleColorPalette';
    import { MemberList } from '../../src/components/MemberList';
    import { LastOnline } from '../../src/components/LastOnline';
    import { UserProfilePopout } from '../../src/components/ModalsAndPopovers';
    const roles = [{id:'blue',name:'部員',color:'#3388cc'},{id:'pink',name:'先輩',color:'#cc3399'}];
    function Panel() {
      const [assigned, setAssigned] = useState(['blue']);
      const [color,setColor] = useState('#949cf7');
      const [picker,setPicker] = useState(0);
      const [profileStatus,setProfileStatus] = useState('offline');
      const [showProfile,setShowProfile] = useState(false);
      const seen=Math.floor(Date.now()/1000)-7*60;
      const users={
        long:{id:'long',displayName:'長い表示名'.repeat(12),status:'offline',lastOnlineAt:seen,customStatus:'ステータスメッセージ'},
        short:{id:'short',displayName:'短い名前',status:'offline',lastOnlineAt:seen+120},
        higher:{id:'higher',displayName:'オンライン上位',status:'online'},
        lower:{id:'lower',displayName:'オンライン下位',status:'online'},
        unknown:{id:'unknown',displayName:'記録なし',status:'offline'},
      };
      const profile={...users.long,username:'handle'.repeat(10),customStatus:undefined,
        status:profileStatus==='unknown'?'offline':profileStatus,
        lastOnlineAt:profileStatus==='unknown'?undefined:seen-3600};
      const state={users,theme:'light',activeServerId:'server',servers:[{id:'server',ownerId:'long',
        memberIds:['long','short','unknown','lower','higher'],roles:[{id:'rank-1',name:'下位グループ',position:1,hoist:true},{id:'rank-2',position:2}],
        memberRoles:{lower:['rank-1'],higher:['rank-2']}}]};
      window.setProfileStatus=setProfileStatus;
      return <><button onClick={()=>setShowProfile(true)}>プロフィールを開く</button>
        {showProfile&&<UserProfilePopout userId="long" rect={new DOMRect(335,600,24,24)}
          state={{...state,users:{...users,long:profile},friends:[]}} dispatch={()=>{}} onClose={()=>setShowProfile(false)}/>}
        <div id="member-fixture"><MemberList state={state} width={200} onSelectUser={()=>{}} />
        <div id="friend-time"><LastOnline seconds={seen}/></div></div><ColorPaletteButton key={picker} label="カスタムロールカラー" color={color} onChange={setColor}/><form>
        <ColorPaletteField name="color" defaultValue="#949CF7" label="フォームの色"/>
        <button type="button" onClick={event=>window.formColor=new FormData(event.currentTarget.form).get('color')}>フォーム値を確認</button>
      </form><button onClick={()=>setPicker(picker+1)}>選択を開き直す</button><MemberRoleEditor roles={roles} assigned={assigned} canEdit={()=>true}
        save={(ids, done)=>{window.saves.push(ids);setAssigned(ids);done(true)}}/>
        <button onClick={()=>setAssigned(['pink'])}>外部から更新</button></>;
    }
    window.saves=[];
    createRoot(document.querySelector('main')).render(<Panel/>);
  ` },
  bundle: true, jsx: 'automatic', write: false, format: 'iife',
  define: {
    __COVO_AUTH__: JSON.stringify({apiKey:'fixture',projectId:'demo-covo-profile'}),
    'import.meta.env':'{}',
    'import.meta.glob':'window.fixtureGlob',
  },
});
const css = readFileSync(new URL('../../../src/workspace.css', import.meta.url), 'utf8');

for (const engine of [chromium, webkit]) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 375, height: 680 }, hasTouch: true });
    page.on('pageerror', error => console.error(error));
    await page.setContent('<main style="--dc-border-subtle:#42454b;--dc-bg-sidebar:#292b30;--dc-text-primary:#f2f3f5"></main>');
    await page.addStyleTag({ content: readFileSync(new URL('../../site/shell.css', import.meta.url), 'utf8') });
    await page.addStyleTag({ content: css + '\n#member-fixture aside {display:block;position:static;height:auto}' });
    await page.evaluate(() => { window.fixtureGlob = () => ({}); });
    await page.addScriptTag({ content: fixture.text });
    const trigger=page.getByRole('button',{name:'カスタムロールカラー'});
    const palette = page.getByRole('button', { name: 'カスタムカラーをパレットで選ぶ' });
    await trigger.click();
    await palette.waitFor();
    const triggerBounds=await trigger.boundingBox(),popoverBounds=await page.getByRole('dialog',{name:'カスタムロールカラー'}).boundingBox();
    assert.ok(popoverBounds.y+popoverBounds.height<=triggerBounds.y);
    assert.notEqual(await palette.evaluate(el=>getComputedStyle(el).backgroundImage),'none');
    await palette.click({position:{x:7,y:5}});
    const sampled = () => page.getByRole('dialog',{name:'カスタムロールカラー'}).locator('.covo-role-color-sample .covo-role-dot').evaluate(el=>getComputedStyle(el).backgroundColor);
    const firstColor = await sampled();
    const red=firstColor.match(/\d+/g).map(Number);
    assert.ok(red[0]>205 && red[1]>=85 && red[2]>=85,firstColor);
    const size=await palette.boundingBox();
    await palette.click({position:{x:Math.round(size.width*.6),y:2}});
    const blueColor=await sampled();
    const blueRgb=blueColor.match(/\d+/g).map(Number);
    assert.ok(blueRgb[2]-blueRgb[0]>115,blueColor);
    await palette.press('ArrowDown');
    assert.notEqual(await sampled(),blueColor);
    const savedColor=await sampled();
    await palette.press('Escape');
    await palette.waitFor({state:'hidden'});
    assert.equal(await trigger.evaluate(el=>document.activeElement===el),true);
    await page.getByRole('button',{name:'選択を開き直す'}).click();
    await trigger.click();
    await palette.locator('.covo-role-color-point').waitFor();
    assert.equal(await sampled(),savedColor);
    await page.mouse.click(360,12);
    await palette.waitFor({state:'hidden'});
    await page.getByRole('button',{name:'フォームの色'}).tap();
    await palette.tap({position:{x:85,y:28}});
    await palette.press('Escape');
    await page.getByRole('button',{name:'フォーム値を確認'}).click();
    assert.match(await page.evaluate(()=>window.formColor),/^#[0-9a-f]{6}$/);
    assert.notEqual(await page.evaluate(()=>window.formColor),'#949CF7');
    assert.equal(await page.locator('input[type=color],input[type=number]').count(),0);
    const members=page.getByRole('complementary',{name:'メンバーリスト'});
    const long=members.getByRole('button',{name:/長い表示名/});
    const short=members.getByRole('button',{name:/短い名前/});
    assert.equal(await page.locator('#friend-time time').textContent(),'7分前にオンライン');
    assert.equal(await long.locator('time').textContent(),'7分前');
    const memberRows=await members.getByRole('button').allTextContents();
    for(const [index,name] of ['オンライン上位','オンライン下位','短い名前','長い表示名','記録なし'].entries()){
      assert.ok(memberRows[index]?.includes(name),memberRows.join(' / '));
    }
    assert.equal(await members.getByRole('button',{name:/記録なし/}).locator('time').count(),0);
    assert.equal(await long.getByText('ステータスメッセージ').count(),1);
    assert.ok(await long.locator('.truncate').first().evaluate(el=>el.scrollWidth>el.clientWidth && getComputedStyle(el).textOverflow==='ellipsis'));
    const longTime=await long.locator('time').boundingBox(),shortTime=await short.locator('time').boundingBox();
    assert.ok(Math.abs(longTime.x+longTime.width-shortTime.x-shortTime.width)<1);
    const blue = page.getByRole('button', { name: '部員' });
    const pink = page.getByRole('button', { name: '先輩' });
    const save = page.getByRole('button', { name: '割り当てを保存' });
    await pink.click();
    const styles = await page.locator('.covo-role-chip').evaluateAll(chips => chips.map(chip => ({
      text: getComputedStyle(chip).color,
      border: getComputedStyle(chip).borderTopColor,
      dot: getComputedStyle(chip.querySelector('.covo-role-dot')).backgroundColor,
    })));
    assert.deepEqual(styles.map(chip => chip.border), ['rgb(66, 69, 75)', 'rgb(66, 69, 75)']);
    assert.deepEqual(styles.map(chip => chip.text), ['rgb(242, 243, 245)', 'rgb(242, 243, 245)']);
    assert.deepEqual(styles.map(chip => chip.dot), ['rgb(51, 136, 204)', 'rgb(204, 51, 153)']);
    await page.getByRole('button', { name: '外部から更新' }).click();
    await page.getByRole('alert').waitFor();
    assert.equal(await save.isDisabled(), true);
    assert.deepEqual(await page.evaluate(() => window.saves), []);
    await page.getByRole('button', { name: '取り消す' }).click();
    assert.equal(await pink.getAttribute('aria-pressed'), 'true');
    assert.equal(await blue.getAttribute('aria-pressed'), 'false');
    await blue.press('Space');
    await save.click();
    assert.deepEqual(await page.evaluate(() => window.saves), [['pink', 'blue']]);
    await page.getByRole('button',{name:'プロフィールを開く'}).click();
    const profile=page.getByRole('dialog',{name:/のプロフィール/});
    assert.equal(await profile.locator('time').textContent(),'1時間前にオンライン');
    const profileBounds=await profile.boundingBox(),timeBounds=await profile.locator('time').boundingBox();
    assert.ok(timeBounds.x>=profileBounds.x && timeBounds.x+timeBounds.width<=profileBounds.x+profileBounds.width);
    await page.evaluate(()=>window.setProfileStatus('online'));
    await profile.getByText('オンライン',{exact:true}).waitFor();
    assert.equal(await profile.locator('time').count(),0);
    await page.evaluate(()=>window.setProfileStatus('unknown'));
    await profile.getByText('オフライン',{exact:true}).waitFor();
    assert.equal(await profile.locator('time').count(),0);
    console.log(engine.name() + ': neutral role chips, concurrent changes, cancellation and one confirmed save');
  } finally {
    await browser.close();
  }
}
