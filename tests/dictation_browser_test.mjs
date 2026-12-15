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
  const scripts = new Map(['core', 'markdown', 'dictation', 'voice-activity', 'voice-visual', 'voice-text', 'voice'].map(name => [
    `/js/${name}.js`, readFileSync(new URL(`../public/js/${name}.js`, import.meta.url))
  ]));
  for (const name of ['marked.umd.js', 'purify.min.js']) {
    scripts.set('/vendor/' + name, readFileSync(new URL('../public/vendor/' + name, import.meta.url)));
  }
  const styles = new Map(['tokens', 'layout', 'mobile', 'voice'].map(name => [
    `/css/${name}.css`, readFileSync(new URL(`../public/css/${name}.css`, import.meta.url))
  ]));
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const composer = html.match(/<form id="f">[\s\S]*?<\/form>/)[0];
  const voice = html.match(/<dialog id="voicePanel"[\s\S]*?<\/dialog>/)[0];
  let ready = false;
  let polls = 0;
  let turns = 0;
  let recordingUploads = 0;
  let emptyTranscription = false;
  const uploads = [];
  await page.route('http://localhost/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (scripts.has(path)) return route.fulfill({ contentType: 'application/javascript', body: scripts.get(path) });
    if (styles.has(path)) return route.fulfill({ contentType: 'text/css', body: styles.get(path) });
    if (path.endsWith('/api/dictation')) return route.fulfill({ json: { ready, mode: 'whisper', max_seconds: 60, chunk_bytes: 12000 } });
    if (path.endsWith('/api/dictation/jobs')) {
      recordingUploads++;
      assert.equal(route.request().postDataJSON().mode, 'whisper');
      uploads.length = 0;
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
      if (emptyTranscription) {
        emptyTranscription = false;
        return route.fulfill({ json: { phase: 'done', text: '' } });
      }
      return route.fulfill({ json: { phase: polls === 2 ? 'working' : 'done', text: 'Mensaje dictado.' } });
    }
    if (path.endsWith('/api/voice/speech')) {
      turns++;
      assert.equal(route.request().postDataJSON().text, 'Respuesta de voz.');
      const pcm = Buffer.alloc(4096);
      for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(Math.round(Math.sin(i * 0.13) * 8500), i * 2);
      const events = [
        { kind: 'format', data: { sample_rate: 16000 } },
        ...Array.from({ length: 16 }, () => ({ kind: 'audio', data: { audio: pcm.toString('base64') } })),
        { kind: 'done', data: {} }
      ];
      await new Promise(resolve => setTimeout(resolve, 400));
      return route.fulfill({ contentType: 'text/event-stream', body: events.map(ev => 'data: ' + JSON.stringify(ev) + '\n\n').join('') });
    }
    return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html data-theme="dark"><meta charset="utf-8">${[...styles.keys()].map(url => `<link rel="stylesheet" href="${url}">`).join('')}<div id="log"></div>${composer}${voice}
      <script>window.sent = 0; window.openCfg = section => window.settingsSection = section;
      let activeRun = null;
      window.voiceCompleted = 0;
      window.voiceStops = 0;
      document.querySelector('#stop').onclick = () => window.voiceStops++;
      async function send(text, images, row, options) {
        activeRun = { onEvent: options.onEvent, session };
        window.voiceSent = { text, voice: options.voice, session };
        options.onEvent('busy', { kind: 'llm' });
        await new Promise(resolve => setTimeout(resolve, ${process.env.LAMPSON_VOICE_SCREENSHOTS ? 1800 : 500}));
        options.onEvent('tool_call', { name: 'fixture-tool' });
        options.onEvent('busy', { kind: 'tool' });
        await new Promise(resolve => setTimeout(resolve, 500));
        options.onEvent('done', { text: ${JSON.stringify('**Respuesta** de voz.\n\n~~~js\nconsole.log(1);\n~~~')}, stopped: 'done' });
        activeRun = null;
        window.voiceCompleted++;
      }
      document.querySelector('form').onsubmit = e => { e.preventDefault(); window.sent++; };</script>
      <script src="/vendor/marked.umd.js"></script><script src="/vendor/purify.min.js"></script>
      <script src="/js/core.js"></script><script src="/js/markdown.js"></script><script src="/js/dictation.js"></script><script src="/js/voice-activity.js"></script><script src="/js/voice-visual.js"></script><script src="/js/voice-text.js"></script><script src="/js/voice.js"></script>` });
  });
  await page.goto('http://localhost/w/test/?session=existing-conversation');
  await page.evaluate(() => {
    window.voiceStates = [];
    const state = document.querySelector('#voiceState');
    new MutationObserver(() => window.voiceStates.push(state.textContent))
      .observe(state, { childList: true });
  });
  assert.equal(await page.getByRole('button', { name: 'Modo voz', exact: true }).isVisible(), true);
  await page.setViewportSize({ width: 320, height: 620 });
  assert.equal(await page.locator('.crow').evaluate(row => {
    const buttons = [...row.querySelectorAll('#voiceOpen, #dictate, #send')].map(button => button.getBoundingClientRect());
    return buttons.every(button => button.left >= 0 && button.right <= innerWidth && button.height >= 40) &&
      buttons.every(button => button.top === buttons[0].top);
  }), true, 'the three composer controls fit together on a narrow phone');
  await page.setViewportSize({ width: 1100, height: 460 });
  assert.equal(await page.evaluate(() => spokenText('# **Resumen**\n\n[Guía](https://example.com) y `archivo.md`.')), 'Resumen\nGuía y archivo.md.');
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
  await page.locator('#voiceOpen').click();
  assert.equal(await page.locator('#voicePanel').isVisible(), true);
  await page.waitForFunction(() => document.querySelector('#voicePanel').dataset.phase === 'recording');
  await page.waitForFunction(() => {
    const canvas = document.querySelector('#voiceSignal');
    const { width, height, right } = canvas.getBoundingClientRect();
    return width >= 300 && height >= 140 && right <= innerWidth &&
      canvas.getContext('2d').getImageData(canvas.width / 2 - 16, canvas.height / 2, 1, 1).data[3] > 0;
  });
  const voiceScreenshots = process.env.LAMPSON_VOICE_SCREENSHOTS;
  if (voiceScreenshots) {
    await page.locator('#voicePanel').screenshot({ path: join(voiceScreenshots, 'voice-mobile.png') });
    await page.setViewportSize({ width: 1280, height: 760 });
  }
  await page.waitForTimeout(800);
  await page.getByRole('button', { name: 'Enviar audio' }).click();
  await page.getByText('Lampson está pensando', { exact: true }).waitFor();
  await page.waitForFunction(() => {
    const canvas = document.querySelector('#voiceSignal');
    const frame = canvas.toDataURL();
    window.previousVoiceFrame ??= frame;
    return frame !== window.previousVoiceFrame;
  });
  if (voiceScreenshots) await page.locator('#voicePanel').screenshot({ path: join(voiceScreenshots, 'voice-thinking.png') });
  await page.getByRole('button', { name: 'Volver al chat' }).click();
  assert.equal(await page.evaluate(() => window.voiceStops), 0, 'leaving voice does not cancel the running turn');
  await page.locator('#voiceOpen').click();
  await page.getByText('Lampson está usando una herramienta', { exact: true }).waitFor();
  try {
    await page.waitForFunction(() => document.querySelector('#voicePanel').dataset.phase === 'speaking', null, { timeout: 6000 });
  } catch (error) {
    console.error(await page.evaluate(() => ({ states: window.voiceStates, status: document.querySelector('#voiceState').textContent })));
    throw error;
  }
  assert.ok(await page.evaluate(() => window.voiceStates.includes('Preparando la respuesta de voz')));
  if (voiceScreenshots) {
    await page.waitForTimeout(320);
    await page.locator('#voicePanel').screenshot({ path: join(voiceScreenshots, 'voice-speaking.png') });
  }
  assert.deepEqual(await page.evaluate(() => window.voiceSent), {
    text: 'Mensaje dictado.', voice: true, session: 'existing-conversation'
  });
  await page.getByRole('button', { name: 'Interrumpir' }).click();
  await page.waitForFunction(() => document.querySelector('#voicePanel').dataset.phase === 'idle');
  await page.evaluate(() => {
    window.testMic = new AudioContext();
    const oscillator = window.testMic.createOscillator();
    window.testMicSignal = window.testMic.createGain();
    window.testMicSignal.gain.value = 0;
    oscillator.connect(window.testMicSignal);
    oscillator.start();
    navigator.mediaDevices.getUserMedia = async () => {
      const destination = window.testMic.createMediaStreamDestination();
      window.testMicSignal.connect(destination);
      return destination.stream;
    };
  });
  await page.getByRole('button', { name: 'Hablar', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('#voicePanel').dataset.phase === 'recording');
  const uploadsBeforeNoise = recordingUploads;
  await page.evaluate(() => {
    const now = window.testMic.currentTime;
    window.testMicSignal.gain.setValueAtTime(0.2, now);
    window.testMicSignal.gain.setValueAtTime(0, now + 0.08);
  });
  await page.waitForTimeout(1600);
  assert.equal(turns, 1, 'silence before speaking does not submit a turn');
  assert.equal(recordingUploads, uploadsBeforeNoise, 'a brief noise does not reach the transcriber');
  emptyTranscription = true;
  await page.evaluate(() => { window.testMicSignal.gain.value = 0.2; });
  await page.waitForTimeout(550);
  await page.evaluate(() => { window.testMicSignal.gain.value = 0; });
  await page.waitForFunction(() => document.querySelector('#voicePanel').dataset.phase === 'transcribing');
  await page.waitForFunction(() => document.querySelector('#voicePanel').dataset.phase === 'recording');
  assert.equal(recordingUploads, uploadsBeforeNoise + 1);
  assert.equal(await page.evaluate(() => window.voiceCompleted), 1, 'empty transcripts do not reach the agent');
  await page.evaluate(() => { window.testMicSignal.gain.value = 0.2; });
  await page.waitForTimeout(500);
  await page.evaluate(() => { window.testMicSignal.gain.value = 0; });
  await page.getByText('Lampson está pensando', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Volver al chat' }).click();
  await page.waitForFunction(() => window.voiceCompleted === 2);
  assert.equal(turns, 1, 'a reply completed in chat stays silent');
  assert.equal(await page.evaluate(() => window.voiceStops), 0);
  await page.locator('#voiceOpen').click();
  await page.waitForFunction(() => document.querySelector('#voicePanel').dataset.phase === 'speaking');
  assert.equal(turns, 2, 'reopening voice reads the pending reply from the same chat');
  await page.waitForFunction(() => document.querySelector('#voicePanel').dataset.phase === 'recording');
  await page.evaluate(() => { window.testMicSignal.gain.value = 0.2; });
  await page.waitForFunction(() => window.lampsonVoiceCapture.heardSpeech());
  page.once('dialog', dialog => dialog.dismiss());
  await page.getByRole('button', { name: 'Volver al chat' }).click();
  assert.equal(await page.locator('#voicePanel').isVisible(), true, 'an unsubmitted recording can be kept');
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Volver al chat' }).click();
  assert.equal(await page.locator('#voicePanel').isHidden(), true);
  assert.equal(await page.locator('#in').inputValue(), 'Borrador. Mensaje dictado.');
  console.log('dictation and voice browser: speech without Markdown, closing and resuming pending replies passed');
} finally {
  await browser.close();
}
