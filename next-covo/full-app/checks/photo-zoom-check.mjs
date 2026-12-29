import {dirname as parentDirectory} from 'node:path';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';
import { chromium, webkit } from 'playwright';

const { outputFiles: [fixture] } = await build({
  stdin: { resolveDir: parentDirectory(import.meta.dirname), loader: 'tsx', contents: `
    import { createRoot } from 'react-dom/client';
    import { AttachmentZoomImage } from '../../src/components/AttachmentZoomImage';
    const canvas=document.createElement('canvas');
    canvas.width=600;canvas.height=400;
    canvas.getContext('2d').fillRect(50,50,160,120);
    createRoot(document.querySelector('main')).render(<AttachmentZoomImage source={canvas.toDataURL()} name="写真" onError={()=>{throw Error('photo')}}/>);
  ` },
  bundle: true, jsx: 'automatic', write: false, format: 'iife',
});
const css = readFileSync(new URL('../../../src/internal.css', import.meta.url), 'utf8');

for (const engine of [chromium, webkit]) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 700 }, hasTouch: true });
    await page.setContent('<main style="width:560px"></main>');
    await page.addStyleTag({ content: css + '.covo-image-zoom{height:400px}.covo-image-zoom img{transition:none!important}' });
    await page.addScriptTag({ content: fixture.text });
    const area = page.locator('.covo-image-zoom');
    const image = area.getByRole('img');
    await image.waitFor();
    await expectImage();
    const box = await area.boundingBox();
    const matrix = () => image.evaluate(el => {
      const value = new DOMMatrix(getComputedStyle(el).transform);
      return { scale: value.a, x: value.e, y: value.f };
    });
    async function expectImage() {
      await page.waitForFunction(() => document.querySelector('.covo-image-zoom img')?.naturalWidth === 600);
    }
    // Simulate two contacts and keep the second contact down to check pinch-to-pan continuity.
    await area.evaluate((element, {left, top}) => {
      element.setPointerCapture = () => {};
      window.touch = (type, id, x, y) => element.dispatchEvent(new PointerEvent(type, {
        pointerType:'touch', pointerId:id, button:0, buttons:type==='pointerup'?0:1, isPrimary:id!==2, bubbles:true, clientX:left+x, clientY:top+y,
      }));
      window.touch('pointerdown',1,185,135);
      window.touch('pointerdown',2,285,235);
      window.touch('pointermove',1,135,85);
      window.touch('pointermove',2,335,285);
    }, {left:box.x,top:box.y});
    await page.waitForFunction(()=>document.querySelector('.covo-image-zoom')?.hasAttribute('data-zoomed'));
    const pinched = await matrix();
    assert.ok(pinched.scale > 1.7 && pinched.x > 20 && pinched.y > 10, JSON.stringify(pinched));
    await page.evaluate(() => {
      window.touch('pointerup',1,135,85);
      window.touch('pointermove',2,300,265);
      window.touch('pointerup',2,300,265);
    });
    await page.waitForFunction(previous=>{
      const element=document.querySelector('.covo-image-zoom img');
      return Math.abs(new DOMMatrix(getComputedStyle(element).transform).e-previous+35)<3;
    },pinched.x);
    const panned = await matrix();
    assert.ok(Math.abs(panned.x - pinched.x + 35) < 3 && Math.abs(panned.y - pinched.y + 20) < 3, JSON.stringify(panned));
    await page.getByRole('button', { name: '拡大率をリセット' }).click();
    await page.waitForFunction(()=>!document.querySelector('.covo-image-zoom').hasAttribute('data-zoomed'));
    await page.evaluate(() => {
      for (const id of [3,4]) {
        window.touch('pointerdown',id,360,255);
        window.touch('pointerup',id,360,255);
      }
    });
    await page.waitForFunction(()=>document.querySelector('.covo-image-zoom')?.hasAttribute('data-zoomed'));
    const tapped = await matrix();
    assert.ok(tapped.scale > 2 && tapped.x < -50 && tapped.y < -30, JSON.stringify(tapped));
    await page.getByRole('button', { name: '拡大率をリセット' }).click();
    await page.waitForFunction(()=>!document.querySelector('.covo-image-zoom').hasAttribute('data-zoomed'));
    await page.mouse.move(box.x+190,box.y+160);
    await page.mouse.wheel(0,-110);
    await page.waitForFunction(()=>document.querySelector('.covo-image-zoom')?.hasAttribute('data-zoomed'));
    const wheeled = await matrix();
    assert.ok(wheeled.scale > 1 && wheeled.x > 14 && wheeled.y > 7, JSON.stringify(wheeled));
    await area.evaluate(el=>{
      const zero=new WheelEvent('wheel',{deltaX:120,bubbles:true,cancelable:true});
      if (!el.dispatchEvent(zero)) throw Error('Horizontal wheel intercepted');
    });
    console.log(engine.name()+': pinch midpoint, one-finger pan, double tap, and pointer-anchored wheel zoom');
  } finally {
    await browser.close();
  }
}
