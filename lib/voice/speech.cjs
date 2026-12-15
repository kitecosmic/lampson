'use strict';

const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { readFile } = require('node:fs/promises');
const { join } = require('node:path');

async function* synthesize(command, args, input) {
  const child = spawn(command, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  const exited = once(child, 'close');
  // Observe spawn errors even if stdout closes first.
  exited.catch(() => {});
  child.stdin.on('error', () => {});
  child.stdin.end(input);
  let remainder = Buffer.alloc(0);
  try {
    for await (const chunk of child.stdout) {
      const pcm = remainder.length ? Buffer.concat([remainder, chunk]) : chunk;
      const end = pcm.length - pcm.length % 2;
      for (let offset = 0; offset < end; offset += 4096) {
        yield pcm.subarray(offset, Math.min(end, offset + 4096));
      }
      remainder = pcm.subarray(end);
    }
    const [code] = await exited;
    if (code !== 0 || remainder.length) throw new Error('Speech synthesis failed.');
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
}

async function main() {
  const input = [];
  for await (const chunk of process.stdin) input.push(chunk);
  const { text, language, piperModel, piperCli } = JSON.parse(Buffer.concat(input).toString('utf8'));
  const emit = async (kind, data) => {
    if (!process.stdout.write(JSON.stringify({ kind, data }) + '\n')) await once(process.stdout, 'drain');
  };
  const piper = piperModel ? JSON.parse(await readFile(piperModel + '.json', 'utf8')) : null;
  const rate = piper ? piper.audio.sample_rate : 16000;
  if (!Number.isInteger(rate) || rate < 8000 || rate > 48000) throw new Error('Unsupported model sample rate.');
  const segmenter = new Intl.Segmenter(language, { granularity: 'sentence' });
  const phrases = Array.from(segmenter.segment(text.replace(/\s+/gu, ' ')))
    .flatMap(({ segment }) => segment.trim().match(/.{1,240}(?:\s|$)|.{1,240}/gu) || []);
  const pcm = piper
    ? synthesize(piperCli, ['--model', piperModel, '--output-raw'], phrases.join('\n') + '\n')
    : synthesize('powershell', ['-NoProfile', '-NonInteractive', '-File', join(__dirname, 'windows.ps1')], JSON.stringify({ phrases, language }));
  await emit('format', { encoding: 'pcm_s16le', sample_rate: rate, channels: 1 });
  for await (const chunk of pcm) await emit('audio', { audio: chunk.toString('base64') });
  await emit('done', {});
}

main().catch(() => {
  process.stdout.write(JSON.stringify({ kind: 'error', data: { message: 'No se pudo sintetizar la respuesta. Revisá la voz o el modelo Piper del servidor.' } }) + '\n');
  process.exitCode = 1;
});
