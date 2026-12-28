import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';
import { chromium, webkit } from 'playwright';

const { outputFiles: [fixture] } = await build({
  stdin: { resolveDir: import.meta.dirname, loader: 'tsx', contents: `
    import { useState } from 'react';
    import { createRoot } from 'react-dom/client';
    import { MemberRoleEditor } from '../../src/components/MemberRoleEditor';
    import { RoleColorPalette } from '../../src/components/RoleColorPalette';
    import { MemberList } from '../../src/components/MemberList';
    import { LastOnline } from '../../src/components/LastOnline';
    const roles = [{id:'blue',name:'部員',color:'#3388cc'},{id:'pink',name:'先輩',color:'#cc3399'}];
    function Panel() {
      const [assigned, setAssigned] = useState(['blue']);
      const [color,setColor] = useState('#949cf7');
      const [picker,setPicker] = useState(0);
      const seen=Math.floor(Date.now()/1000)-7*60;
      const users={
        long:{id:'long',displayName:'長い表示名'.repeat(12),status:'offline',lastOnlineAt:seen,customStatus:'ステータスメッセージ'},
        short:{id:'short',displayName:'短い名前',status:'offline',lastOnlineAt:seen},
        unknown:{id:'unknown',displayName:'記録なし',status:'offline'},
      };
      const state={users,activeServerId:'server',servers:[{id:'server',ownerId:'long',memberIds:Object.keys(users)}]};
      return <><div id="member-fixture"><MemberList state={state} width={200} onSelectUser={()=>{}} />
        <div id="friend-time"><LastOnline seconds={seen}/></div></div><RoleColorPalette key={picker} color={color} onChange={setColor}/><button onClick={()=>setPicker(picker+1)}>選択を開き直す</button><MemberRoleEditor roles={roles} assigned={assigned} canEdit={()=>true}
        save={(ids, done)=>{window.saves.push(ids);setAssigned(ids);done(true)}}/>
        <button onClick={()=>setAssigned(['pink'])}>外部から更新</button></>;
    }
    window.saves=[];
    createRoot(document.querySelector('main')).render(<Panel/>);
  ` },
  bundle: true, jsx: 'automatic', write: false, format: 'iife',
});
const css = readFileSync(new URL('../../src/workspace.css', import.meta.url), 'utf8');

for (const engine of [chromium, webkit]) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 375, height: 680 } });
    await page.setContent('<main style="--dc-border-subtle:#42454b;--dc-bg-sidebar:#292b30;--dc-text-primary:#f2f3f5"></main>');
    await page.addStyleTag({ content: readFileSync(new URL('../site/shell.css', import.meta.url), 'utf8') });
    await page.addStyleTag({ content: css + '\n#member-fixture aside {display:block;position:static;height:auto}' });
    await page.addScriptTag({ content: fixture.text });
    const palette = page.getByRole('button', { name: 'カスタムカラーをパレットで選ぶ' });
    await palette.waitFor();
    assert.notEqual(await palette.evaluate(el=>getComputedStyle(el).backgroundImage),'none');
    await palette.click({position:{x:7,y:5}});
    const sampled = () => page.locator('.covo-role-color-sample .covo-role-dot').evaluate(el=>getComputedStyle(el).backgroundColor);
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
    await page.getByRole('button',{name:'選択を開き直す'}).click();
    await palette.locator('.covo-role-color-point').waitFor();
    assert.equal(await sampled(),savedColor);
    assert.equal(await page.locator('input[type=color],input[type=number]').count(),0);
    const members=page.getByRole('complementary',{name:'メンバーリスト'});
    const long=members.getByRole('button',{name:/長い表示名/});
    const short=members.getByRole('button',{name:/短い名前/});
    assert.equal(await page.locator('#friend-time time').textContent(),'7分前にオンライン');
    assert.equal(await long.locator('time').textContent(),'7分前');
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
    console.log(engine.name() + ': neutral role chips, concurrent changes, cancellation and one confirmed save');
  } finally {
    await browser.close();
  }
}
