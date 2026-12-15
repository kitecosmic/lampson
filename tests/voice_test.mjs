import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Lampson } from '../sdk/index.mjs';

const temp = realpathSync(tmpdir());
const fixture = mkdtempSync(join(temp, 'lampson-voice-'));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const slowAgent = Number(process.env.LAMPSON_TEST_VOICE_AGENT_DELAY_MS || 0);
const audioBytes = 40 * 32000;
let spokenPrompt = false;
let speechText = '';
let lastUserMessages = [];
let receivedWav = false;
const mock = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  let response;
  if (req.url.endsWith('/audio/transcriptions')) {
    const wav = body.indexOf('RIFF');
    receivedWav = wav >= 0 && body.toString('ascii', wav + 8, wav + 16) === 'WAVEfmt ' &&
      body.readUInt32LE(wav + 24) === 16000 && body.readUInt32LE(wav + 40) === audioBytes;
    response = { text: 'Hola Lampson.' };
  } else if (req.url.endsWith('/chat/completions') && body.length) {
    const chat = JSON.parse(body);
    spokenPrompt = chat.messages.some(message => message.role === 'system' && message.content.includes('This turn is spoken.'));
    lastUserMessages = chat.messages.filter(message => message.role === 'user').map(message => message.content);
    speechText = lastUserMessages.at(-1);
    if (slowAgent) await delay(slowAgent);
    response = { choices: [{ message: { content: 'Hola, te escucho.' }, finish_reason: 'stop' }], usage: { prompt_tokens: 2, completion_tokens: 3 } };
  } else {
    response = { data: [{ id: 'fixture-chat' }] };
  }
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(response));
});

let web;
let closed;
let proxy;
let proxyClosed;
try {
  for (const name of ['lib', 'web.syn']) {
    cpSync(new URL('../' + name, import.meta.url), join(fixture, name), { recursive: true });
  }
  for (const folder of ['.lampson', 'public', 'workspace', 'skills', 'agents', 'plugins', 'memory']) mkdirSync(join(fixture, folder));
  mock.listen(0, '127.0.0.1');
  await once(mock, 'listening');
  const provider = `http://127.0.0.1:${mock.address().port}/v1`;
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('LAMPSON_')));
  Object.assign(env, {
    LAMPSON_PROVIDER: 'openai', LAMPSON_WIRE: 'openai', LAMPSON_MODEL: 'fixture-chat',
    LAMPSON_BASE_URL: provider, LAMPSON_API_KEY: 'fixture-key',
    LAMPSON_DICTATION_MODE: 'openai', LAMPSON_DICTATION_OPENAI_KEY: 'fixture-key',
    LAMPSON_DICTATION_OPENAI_URL: provider + '/audio/transcriptions'
  });
  const keys = spawnSync('synsema', ['run', '--no-env-file', '-'], {
    cwd: fixture, env, encoding: 'utf8', input: `
require file(".lampson")
require file(".lampson/**")
require random
require time
use "./lib/apikeys.syn" as keys
print(keys.create("voice-test", ["build"])["key"])
print(keys.create("second-device", ["build"])["key"])
`
  });
  assert.equal(keys.status, 0, keys.stderr);
  const [key, foreignKey] = keys.stdout.trim().split(/\r?\n/);
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  web = spawn('synsema', ['serve', 'web.syn', '--port', String(port), '--bind', '127.0.0.1'], { cwd: fixture, env, stdio: ['ignore', 'pipe', 'pipe'] });
  closed = once(web, 'close');
  let log = '';
  web.stdout.on('data', chunk => { log += chunk; });
  web.stderr.on('data', chunk => { log += chunk; });
  const proxyProbe = createServer().listen(0, '127.0.0.1');
  await once(proxyProbe, 'listening');
  const proxyPort = proxyProbe.address().port;
  await new Promise(resolve => proxyProbe.close(resolve));
  writeFileSync(join(fixture, 'proxy.syn'), `
require serve(${proxyPort})
require net("127.0.0.1")
serve on ${proxyPort}
    route "GET /w/test/v1/*path"
        timeout 600
        proxy to "http://127.0.0.1:${port}"
    route "POST /w/test/v1/*path"
        timeout 600
        proxy to "http://127.0.0.1:${port}"
`);
  proxy = spawn('synsema', ['serve', 'proxy.syn', '--port', String(proxyPort), '--bind', '127.0.0.1'], { cwd: fixture, env, stdio: ['ignore', 'pipe', 'pipe'] });
  proxyClosed = once(proxy, 'close');
  proxy.stderr.on('data', chunk => { log += chunk; });
  proxy.stdout.resume();
  const url = `http://127.0.0.1:${proxyPort}/w/test`;
  const voice = new Lampson({ url, key, agent: 'build' }).voice({ thread: 'device' });
  let ready;
  for (let attempt = 0; attempt < 50 && !ready && web.exitCode === null && proxy.exitCode === null; attempt++) {
    try { ready = await voice.status(); } catch { await delay(100); }
  }
  assert.ok(ready?.transcription.ready, log);
  const endpoint = url + '/v1/voice/transcriptions';
  const request = (path, token, body) => fetch(endpoint + path, {
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) })
  });
  assert.equal((await fetch(url + '/v1/voice')).status, 401);
  const started = await (await request('', key, { mode: 'openai', format: 'pcm_s16le' })).json();
  const job = '/' + started.id;
  assert.equal((await request(job, foreignKey)).status, 404);
  for (let offset = 0, index = 0; offset < audioBytes; offset += 96000, index++) {
    const size = Math.min(96000, audioBytes - offset);
    const final = offset + size === audioBytes;
    assert.equal((await request(job, key, { index, final, audio: Buffer.alloc(size).toString('base64') })).status, 200);
  }
  let transcript;
  for (let attempt = 0; attempt < 40; attempt++) {
    transcript = await (await request(job, key)).json();
    if (transcript.phase !== 'working') break;
    await delay(100);
  }
  assert.equal(transcript.text, 'Hola Lampson.', log);
  assert.equal(receivedWav, true);
  const voiceText = '! ' + transcript.text;
  const turn = await voice.start(voiceText);
  const wrongStop = await fetch(url + '/v1/voice/turns/' + turn.run + '/stop', {
    method: 'POST', headers: { Authorization: 'Bearer ' + foreignKey }
  });
  assert.equal(wrongStop.status, 404);
  const wrong = await fetch(url + '/v1/voice/turns/' + turn.run + '/events', { headers: { Authorization: 'Bearer ' + foreignKey } });
  const wrongEvents = (await wrong.text()).split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => JSON.parse(line.slice(5)));
  assert.deepEqual(wrongEvents, [{ kind: 'error', data: { message: 'Voice turn not found.', status: 404 } }]);
  let done;
  let waiting = 0;
  let modelBusy = false;
  for await (const event of voice.events({ signal: AbortSignal.timeout(slowAgent + 15000) })) {
    if (event.kind === 'waiting') waiting++;
    if (event.kind === 'busy' && event.data.kind === 'llm') modelBusy = true;
    if (event.kind === 'done') done = event.data;
  }
  assert.ok(modelBusy, 'the server publishes model activity while awaiting the provider');
  if (slowAgent > 6000) assert.ok(waiting > 0, 'idle turns send SSE heartbeats');
  assert.equal(done?.text, 'Hola, te escucho.', log);
  assert.equal(spokenPrompt, true);
  assert.equal(speechText, voiceText, 'voice text always takes the agent path');
  assert.deepEqual(await voice.interrupt(), { ok: true, active: false });
  const browserApi = `http://127.0.0.1:${port}/w/test/api/chat`;
  const browserTurn = async body => {
    const res = await fetch(browserApi + '/start', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    assert.equal(res.status, 202);
    const { session, run } = await res.json();
    const events = await fetch(browserApi + '/events?' + new URLSearchParams({ session, run }), {
      signal: AbortSignal.timeout(slowAgent + 15000)
    });
    assert.match(await events.text(), /"kind"\s*:\s*"done"/);
    return session;
  };
  if (!slowAgent) {
    const previous = 'La conversación ya contiene una referencia única.';
    const session = await browserTurn({ message: previous, permission: 'strict' });
    const continued = await browserTurn({ session, message: '¿Qué te dije antes?', voice: true, permission: 'strict' });
    assert.equal(continued, session);
    assert.ok(lastUserMessages.includes(previous), 'switching to voice preserves the web chat history');
    assert.ok(spokenPrompt);
  }
  if (process.platform === 'win32') {
    let format;
    let bytes = 0;
    for await (const event of voice.speak(done.text + ' Esta es otra frase.', { language: 'es', signal: AbortSignal.timeout(15000) })) {
      if (event.kind === 'format') format = event.data;
      if (event.kind === 'audio') {
        assert.equal(event.data.audio.length % 2, 0);
        assert.notEqual(event.data.audio.toString('ascii', 0, 4), 'RIFF');
        bytes += event.data.audio.length;
      }
    }
    assert.deepEqual(format, { encoding: 'pcm_s16le', channels: 1, sample_rate: 16000 });
    assert.ok(bytes > 4096 && bytes % 2 === 0);
  }
  console.log('voice: scoped API, PCM upload, agent turn, events and speech passed');
} finally {
  if (proxy) {
    proxy.kill();
    await proxyClosed;
  }
  if (web) {
    web.kill();
    await closed;
  }
  mock.close();
  if (dirname(realpathSync(fixture)) === temp) rmSync(fixture, { recursive: true, force: true });
}
