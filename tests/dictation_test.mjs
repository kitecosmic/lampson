import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const tempRoot = realpathSync(tmpdir());
const fixture = mkdtempSync(join(tempRoot, 'lampson-dictation-'));
const audio = Buffer.alloc(44 + 32000);
audio.write('RIFF', 0);
audio.writeUInt32LE(audio.length - 8, 4);
Buffer.from('57415645666d74201000000001000100803e0000007d00000200100064617461', 'hex').copy(audio, 8);
audio.writeUInt32LE(audio.length - 44, 40);
audio.writeInt16LE(-123, 44);

const requests = [];
const modelChecks = [];
let cloudGate;
const server = createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/v1/models') {
    modelChecks.push(req.headers.authorization);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ data: [
      { id: 'gpt-4o' },
      { id: 'whisper-1' },
      { id: 'gpt-4o-mini-transcribe' }
    ] }));
    return;
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  requests.push({ headers: req.headers, body: Buffer.concat(chunks) });
  if (cloudGate) await cloudGate;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ text: ' Prueba de dictado. ' }));
});

try {
  for (const name of ['dictation', 'settings', 'provider', 'modelcontext', 'modelcatalog']) {
    cpSync(new URL(`../lib/${name}.syn`, import.meta.url), join(fixture, 'lib', `${name}.syn`));
  }
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const env = { ...process.env, LAMPSON_DICTATION_OPENAI_URL: `http://127.0.0.1:${server.address().port}/v1/audio/transcriptions` };
  for (const name of ['LAMPSON_NO_CONFIG', 'LAMPSON_DICTATION_MODE', 'LAMPSON_DICTATION_OPENAI_KEY', 'LAMPSON_DICTATION_OPENAI_MODEL', 'LAMPSON_DICTATION_LOCAL_MODEL', 'LAMPSON_DICTATION_PARAKEET_MODEL']) delete env[name];
  const child = spawn('synsema', ['run', '--no-env-file', '-'], { cwd: fixture, env });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  child.stdin.end(`
require env("LAMPSON_*")
require env("OS")
require exec
require random
require time
require net("127.0.0.1")
require file(".lampson")
require file(".lampson/**")
require file(".lampson/global")
require file(".lampson/global/**")
use "./lib/dictation.syn" as dictation
assert_eq(dictation.status()["mode"], "off")
assert(not dictation.status()["ready"])
let configured be dictation.configure({"mode": "openai", "key": "fixture-key"})
assert(configured["ready"])
assert(not contains(json_encode(configured), "fixture-key"))
assert_eq(configured["models"], ["gpt-4o-mini-transcribe", "whisper-1"])
assert_eq(configured["openai_model"], "gpt-4o-mini-transcribe")
assert_eq(configured["host_os"], "${({ win32: 'windows', darwin: 'macos', linux: 'linux' })[process.platform] || 'other'}")
try
    dictation.transcribe("aGVsbG8=", "openai")
    raise("accepted malformed audio")
recover err
    assert(contains(text(err), "grabación"))
try
    dictation.transcribe("${audio.toString('base64')}", "whisper")
    raise("accepted a different provider")
recover err
    assert(contains(text(err), "Cambió el proveedor"))
assert_eq(dictation.transcribe("${audio.toString('base64')}", "openai"), "Prueba de dictado.")
assert_eq(dictation.configure({"mode": "whisper", "local_model": "models/ggml-small.bin"})["mode"], "whisper")
let parakeet be dictation.configure({"mode": "parakeet", "parakeet_model": "models/parakeet-q4.bin"})
assert(parakeet["ready"])
assert_eq(parakeet["parakeet_model"], "models/parakeet-q4.bin")
assert_eq(parakeet["local_model"], "models/ggml-small.bin")
assert_eq(dictation.configure({"mode": "whisper"})["parakeet_model"], "models/parakeet-q4.bin")
assert_eq(dictation.configure({"mode": "off"})["ready"], false)
`);
  const timer = setTimeout(() => child.kill(), 30000);
  try {
    const [exit] = await once(child, 'close');
    assert.equal(exit, 0, output);
  } finally {
    clearTimeout(timer);
  }
  assert.equal(requests.length, 1);
  assert.deepEqual(modelChecks, ['Bearer fixture-key']);
  const [{ headers, body }] = requests;
  assert.equal(headers.authorization, 'Bearer fixture-key');
  assert.match(headers['content-type'], /^multipart\/form-data; boundary=lampson-/);
  assert.ok(body.includes(audio), 'multipart preserves the WAV bytes');
  assert.ok(body.includes(Buffer.from('\r\n\r\ngpt-4o-mini-transcribe\r\n')));
  console.log('dictation: configuration, audio validation, binary upload and transcript passed');

  cpSync(new URL('../lib/', import.meta.url), join(fixture, 'lib'), { recursive: true });
  cpSync(new URL('../web.syn', import.meta.url), join(fixture, 'web.syn'));
  const portProbe = createServer().listen(0, '127.0.0.1');
  await once(portProbe, 'listening');
  const port = portProbe.address().port;
  await new Promise(resolve => portProbe.close(resolve));
  const web = spawn('synsema', ['serve', 'web.syn', '--port', String(port), '--bind', '127.0.0.1'], {
    cwd: fixture,
    env: { ...env, LAMPSON_DICTATION_MODE: 'openai', LAMPSON_DICTATION_OPENAI_KEY: 'fixture-key' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const closed = once(web, 'close');
  let webLog = '';
  web.stdout.on('data', chunk => { webLog += chunk; });
  web.stderr.on('data', chunk => { webLog += chunk; });
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
  const api = async (path, data) => {
    const response = await fetch(`http://127.0.0.1:${port}/w/test/api/dictation${path}`, {
      signal: AbortSignal.timeout(6000),
      ...(data === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })
    });
    assert.ok(response.ok, await response.clone().text());
    return response.json();
  };
  let releaseCloud;
  try {
    let config;
    for (let attempt = 0; attempt < 50 && !config && web.exitCode === null; attempt++) {
      try { config = await api(''); } catch { await delay(100); }
    }
    assert.ok(config, webLog);
    const long = Buffer.alloc(44 + config.max_seconds * 32000);
    audio.copy(long, 0, 0, 44);
    long.writeUInt32LE(long.length - 8, 4);
    long.writeUInt32LE(long.length - 44, 40);
    const started = await api('/jobs', { mode: 'openai' });
    const path = '/jobs/' + encodeURIComponent(started.id);
    cloudGate = new Promise(resolve => { releaseCloud = resolve; });
    for (let offset = 0, index = 0; offset < long.length; offset += config.chunk_bytes, index++) {
      const end = Math.min(offset + config.chunk_bytes, long.length);
      const reply = await api(path, { index, final: end === long.length, audio: long.subarray(offset, end).toString('base64') });
      assert.equal(reply.phase, end === long.length ? 'working' : 'uploading');
    }
    assert.equal((await api(path)).phase, 'working', 'progress responds before the provider completes');
    releaseCloud();
    let result;
    for (let attempt = 0; attempt < 50; attempt++) {
      result = await api(path);
      if (result.phase !== 'working') break;
      await delay(100);
    }
    assert.deepEqual(result, { id: started.id, phase: 'done', text: 'Prueba de dictado.' }, webLog);
    assert.ok(requests[1].body.includes(long), 'the independent worker assembled the full minute');
    const cancel = await api('/jobs', { mode: 'openai' });
    const cancelPath = '/jobs/' + encodeURIComponent(cancel.id);
    cloudGate = new Promise(resolve => { releaseCloud = resolve; });
    assert.equal((await api(cancelPath, { index: 0, final: true, audio: audio.toString('base64') })).phase, 'working');
    assert.equal((await api(cancelPath + '/cancel', {})).phase, 'cancelled');
    releaseCloud();
    assert.equal((await api(cancelPath)).phase, 'cancelled');
    console.log('dictation jobs: one-minute upload, independent worker, polling and cancellation passed');
  } finally {
    releaseCloud?.();
    web.kill();
    await closed;
  }
} finally {
  server.close();
  if (dirname(realpathSync(fixture)) === tempRoot) rmSync(fixture, { recursive: true, force: true });
}
