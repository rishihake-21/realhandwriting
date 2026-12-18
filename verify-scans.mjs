import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { preview } from 'vite';

// Run after npm run build. Use a fresh browser context without the development profile.
const inputs = process.argv.slice(2).map(p => resolve(p));
assert.equal(inputs.length, 2, 'Pass both original PDF paths.');
const server = await preview({ preview: { host: '127.0.0.1', port: 4173 } });
const origin = server.resolvedUrls.local[0];
let browser;
try {
  browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'chrome' });
  const page = await browser.newPage();
  page.setDefaultTimeout(50000);
  const errors = [];
  page.on('pageerror', e => { errors.push(String(e)); console.log(String(e)); });
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === new URL(origin).origin || ['data:', 'blob:'].includes(url.protocol)) return route.continue();
    errors.push(url.origin);
    return route.abort();
  });
  await page.goto(origin);
  const button = name => page.getByRole('button', { name, exact: true });
  await button('Import scans').click();
  await page.locator('input[multiple]').setInputFiles(inputs);
  await page.getByText(/6 pages .* matched samples/).waitFor();
  await button('Save samples and write').click();
  await page.getByText(/personal samples/).waitFor();
  const library = await page.locator('header').innerText();
  console.log(library);
  assert.match(library, /[5-9][0-9]{2} personal samples/);
  await page.reload();
  await page.getByText(/personal samples/).waitFor();
  assert.equal(await page.locator('header').innerText(), library);
  await page.waitForFunction(() => /Whole words\s+[1-9]/.test(document.body.innerText));
  if (process.env.SAVE_PROFILE === '1') {
    const samples = await page.evaluate(async () => {
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open('RealScribeGlyphVaultDB');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const items = await new Promise((resolve, reject) => {
        const req = db.transaction('glyphs').objectStore('glyphs').getAll();
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      db.close();
      return items.filter(s => s.source === 'user').sort((a,b) => a.createdAt - b.createdAt);
    });
    for (const ch of 'abcdefghijklmnopqrstuvwxyz') assert.ok(samples.some(s => s.text === ch), ch);
    await writeFile('src/profile.local.json', JSON.stringify(samples));
    await mkdir('output/pdf', { recursive: true });
    const previewFile = page.waitForEvent('download');
    await button('Export Print PDF').click();
    await (await previewFile).saveAs('output/pdf/handwriting-preview.pdf');
  }
  await page.locator('textarea').fill('Another long day at the river.\n'.repeat(36) + 'This is the last line.');
  await page.getByText('Page 1 of 2').waitFor();
  await button('Next').click();
  await page.getByText('Page 2 of 2').waitFor();
  await page.getByLabel('Correction rate', { exact: true }).press('Home');
  await page.waitForFunction(() => /Corrections\s+0/.test(document.body.innerText));
  const download = page.waitForEvent('download');
  await button('Export Print PDF').click();
  const file = await download;
  assert.equal(await file.failure(), null);
  assert.match(file.suggestedFilename(), /\.pdf$/i);
  assert.deepEqual(errors, []);
  console.log('Verified import, persistence, corrections and PDF export.');
} finally {
  await browser?.close();
  await server.close();
}
