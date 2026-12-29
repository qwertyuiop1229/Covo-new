import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import './common/scenarios.js';
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  const errors = [], remote = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route(/^https?:/, route => {remote.push('remote request'); return route.abort()});
  await page.goto(new URL('./common/index.html',import.meta.url).href);
  await page.waitForFunction(() => performance.getEntriesByName('chat-rendered').length);
  const expected = Object.values(globalThis.covoCases).flat().length;
  for (const count of [1,9,1]) {
    await page.getByRole('button',{name:count+' タブ'}).click();
    assert.equal(await page.locator('nav button').count(),count);
    await page.locator('nav button').last().click();
    assert.equal(await page.locator('article').count(),40);
    assert.ok((await page.locator('article').last().innerText()).startsWith(count+' / 40'));
    await page.locator('#run').click();
    assert.equal(await page.locator('#result').innerText(),expected+' 件合格');
  }
  assert.equal(await page.evaluate(()=>performance.getEntriesByName('replay').length),3);
  assert.deepEqual(errors,[]);
  assert.deepEqual(remote,[]);
  console.log(expected,'events × 3, isolated account, rejoin, withdrawal, resume, route and tab switching passed');
} finally { await browser.close() }
