import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';
import { chromium, webkit } from 'playwright';

const { outputFiles: [fixture] } = await build({
  stdin: { resolveDir: import.meta.dirname, loader: 'tsx', contents: `
    import { useState } from 'react';
    import { createRoot } from 'react-dom/client';
    import { MemberRoleEditor } from '../../src/components/MemberRoleEditor';
    const roles = [{id:'blue',name:'部員',color:'#3388cc'},{id:'pink',name:'先輩',color:'#cc3399'}];
    function Panel() {
      const [assigned, setAssigned] = useState(['blue']);
      return <><MemberRoleEditor roles={roles} assigned={assigned} canEdit={()=>true}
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
