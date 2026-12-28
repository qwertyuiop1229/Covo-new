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
    const roles = [{id:'blue',name:'部員',color:'#3388cc'},{id:'pink',name:'先輩',color:'#cc3399'}];
    function Panel() {
      const [assigned, setAssigned] = useState(['blue']);
      const [color,setColor] = useState('#949cf7');
      const [picker,setPicker] = useState(0);
      return <><RoleColorPalette key={picker} color={color} onChange={setColor}/><button onClick={()=>setPicker(picker+1)}>選択を開き直す</button><MemberRoleEditor roles={roles} assigned={assigned} canEdit={()=>true}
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
    await page.addStyleTag({ content: css });
    await page.addScriptTag({ content: fixture.text });
    const palette = page.getByRole('button', { name: 'カスタムカラーをパレットで選ぶ' });
    await palette.waitFor();
    assert.notEqual(await palette.evaluate(el=>getComputedStyle(el).backgroundImage),'none');
    await palette.click({position:{x:2,y:2}});
    const sampled = () => page.locator('.covo-role-color-sample .covo-role-dot').evaluate(el=>getComputedStyle(el).backgroundColor);
    const firstColor = await sampled();
    assert.notEqual(firstColor,'rgb(255, 0, 0)');
    await palette.press('ArrowDown');
    assert.notEqual(await sampled(),firstColor);
    const savedColor=await sampled();
    await page.getByRole('button',{name:'選択を開き直す'}).click();
    await palette.locator('.covo-role-color-point').waitFor();
    assert.equal(await sampled(),savedColor);
    assert.equal(await page.locator('input[type=color],input[type=number]').count(),0);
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
