import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright');
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream']
});

try {
  const page = await browser.newPage({ permissions: ['microphone'], viewport: { width: 1100, height: 460 } });
  const scripts = new Map(['core', 'dictation'].map(name => [
    `/js/${name}.js`, readFileSync(new URL(`../public/js/${name}.js`, import.meta.url))
  ]));
  const styles = new Map(['tokens', 'layout', 'mobile'].map(name => [
    `/css/${name}.css`, readFileSync(new URL(`../public/css/${name}.css`, import.meta.url))
  ]));
  const composer = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8').match(/<form id="f">[\s\S]*?<\/form>/)[0];
  let ready = false;
  let polls = 0;
  const uploads = [];
  await page.route('http://localhost/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (scripts.has(path)) return route.fulfill({ contentType: 'application/javascript', body: scripts.get(path) });
    if (styles.has(path)) return route.fulfill({ contentType: 'text/css', body: styles.get(path) });
    if (path.endsWith('/api/dictation')) return route.fulfill({ json: { ready, mode: 'whisper', max_seconds: 60, chunk_bytes: 12000 } });
    if (path.endsWith('/api/dictation/jobs')) {
      assert.equal(route.request().postDataJSON().mode, 'whisper');
      return route.fulfill({ json: { id: 'sample', phase: 'uploading' } });
    }
    if (path.endsWith('/api/dictation/jobs/sample') && route.request().method() === 'POST') {
      const { audio, index, final } = route.request().postDataJSON();
      assert.equal(index, uploads.length);
      uploads.push(Buffer.from(audio, 'base64'));
      return route.fulfill({ json: { id: 'sample', phase: final ? 'working' : 'uploading' } });
    }
    if (path.endsWith('/api/dictation/jobs/sample')) {
      polls++;
      if (polls === 1) return route.fulfill({ status: 504, json: { error: 'Gateway timeout' } });
      return route.fulfill({ json: { phase: polls === 2 ? 'working' : 'done', text: 'Mensaje dictado.' } });
    }
    return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html data-theme="dark"><meta charset="utf-8">${[...styles.keys()].map(url => `<link rel="stylesheet" href="${url}">`).join('')}<div id="log"></div>${composer}
      <script>window.sent = 0; window.openCfg = section => window.settingsSection = section;
      document.querySelector('form').onsubmit = e => { e.preventDefault(); window.sent++; };</script>
      <script src="/js/core.js"></script><script src="/js/dictation.js"></script>` });
  });
  await page.goto('http://localhost/w/test/');
  assert.equal(await page.getByRole('button', { name: 'Grabar audio' }).innerText(), '');
  await page.locator('#dictate').click();
  await page.waitForFunction(() => window.settingsSection === 'dictation');
  assert.equal(uploads.length, 0);
  ready = true;
  await page.locator('#in').fill('Borrador.');
  await page.locator('#dictate').click();
  await page.waitForFunction(() => document.querySelector('#dictationTape').dataset.phase === 'recording');
  await page.waitForFunction(() => document.querySelector('#dictationTime').textContent === '0:01');
  assert.ok(await page.locator('#dictationWave').isVisible());
  if (process.env.LAMPSON_DICTATION_SCREENSHOTS) {
    await page.locator('.composer').screenshot({ path: join(process.env.LAMPSON_DICTATION_SCREENSHOTS, 'recorder-desktop.png') });
  }
  await page.setViewportSize({ width: 390, height: 620 });
  assert.equal(await page.evaluate(() => {
    const tape = document.querySelector('#dictationTape');
    return tape.getBoundingClientRect().right <= innerWidth && tape.scrollWidth <= tape.clientWidth + 1;
  }), true, 'the active recorder fits a narrow viewport');
  if (process.env.LAMPSON_DICTATION_SCREENSHOTS) {
    await page.locator('.composer').screenshot({ path: join(process.env.LAMPSON_DICTATION_SCREENSHOTS, 'recorder-mobile.png') });
  }
  await page.getByRole('button', { name: 'Transcribir' }).click();
  await page.waitForFunction(() => document.querySelector('#in').value === 'Borrador. Mensaje dictado.');
  assert.ok(uploads.length > 1, 'the browser uploads bounded chunks');
  assert.equal(polls, 3);
  const wav = Buffer.concat(uploads);
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.readUInt32LE(24), 16000);
  assert.equal(wav.readUInt32LE(40), wav.length - 44);
  assert.equal(await page.evaluate(() => window.sent), 0);
  const previousUploads = uploads.length;
  await page.locator('#dictate').click();
  await page.waitForFunction(() => document.querySelector('#dictationTape').dataset.phase === 'recording');
  await page.locator('#dictateCancel').click();
  assert.equal(uploads.length, previousUploads);
  assert.equal(await page.locator('#dictationStatus').isHidden(), true);
  console.log('dictation browser: microphone, editable draft and cancellation passed');
} finally {
  await browser.close();
}
