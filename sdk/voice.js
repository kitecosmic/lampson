'use strict';

async function* readEvents(response) {
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || 'HTTP ' + response.status);
  }
  const decoder = new TextDecoder();
  let pending = '';
  for await (const chunk of response.body) {
    pending += decoder.decode(chunk, { stream: true });
    let delimiter;
    while ((delimiter = /\r?\n\r?\n/.exec(pending))) {
      const frame = pending.slice(0, delimiter.index);
      pending = pending.slice(delimiter.index + delimiter[0].length);
      const data = frame.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5)).join('\n');
      if (data) yield JSON.parse(data);
    }
  }
}

class VoiceSession {
  constructor(transport, conversation) {
    this.transport = transport;
    this.conversation = { ...conversation };
    this.run = '';
  }
  status() { return this.transport.json('GET', '/voice'); }
  async transcribe(wav, { signal } = {}) {
    const status = (await this.status()).transcription;
    if (!status.ready) throw new Error('Voice transcription is disabled on the server.');
    const data = Buffer.from(wav);
    if (data.length <= 44 || data.length > 44 + status.max_seconds * 32000) throw new Error('Expected a mono 16 kHz PCM16 WAV within the server duration limit.');
    const call = (method, path, body) => this.transport.json(method, path, body, signal);
    const job = await call('POST', '/voice/transcriptions', { mode: status.mode });
    const path = '/voice/transcriptions/' + encodeURIComponent(job.id);
    let finished = false;
    try {
      for (let offset = 0, index = 0; offset < data.length; offset += status.chunk_bytes, index++) {
        const end = Math.min(data.length, offset + status.chunk_bytes);
        await call('POST', path, { audio: data.subarray(offset, end).toString('base64'), index, final: end === data.length });
      }
      const deadline = Date.now() + 210000;
      while (Date.now() < deadline) {
        signal?.throwIfAborted();
        const state = await call('GET', path);
        if (state.phase === 'done') {
          finished = true;
          return state.text;
        }
        if (state.phase === 'error' || state.phase === 'cancelled') {
          finished = true;
          throw new Error(state.error || 'Transcription interrupted.');
        }
        await new Promise(resolve => setTimeout(resolve, 950));
      }
      throw new Error('Transcription timed out.');
    } finally {
      if (!finished) await this.transport.json('POST', path + '/cancel', {}).catch(() => {});
    }
  }
  async start(text, { signal } = {}) {
    const turn = await this.transport.json('POST', '/voice/turns', { ...this.conversation, text }, signal);
    this.run = turn.run;
    this.conversation.session = turn.session;
    return turn;
  }
  path() {
    if (!this.run) throw new Error('Start a voice turn first.');
    return '/voice/turns/' + encodeURIComponent(this.run);
  }
  async *events({ after = 0, signal } = {}) {
    const res = await this.transport.request('GET', this.path() + '/events?after=' + encodeURIComponent(after), undefined, { Accept: 'text/event-stream' }, signal);
    yield* readEvents(res);
  }
  async *speak(text, { language, signal } = {}) {
    const res = await this.transport.request('POST', '/voice/speech', { text, language }, { Accept: 'text/event-stream' }, signal);
    for await (const event of readEvents(res)) {
      if (event.kind === 'error') throw new Error(event.data.message);
      if (event.kind === 'audio') event.data.audio = Buffer.from(event.data.audio, 'base64');
      yield event;
    }
  }
  interrupt() { return this.transport.json('POST', this.path() + '/stop', {}); }
  approve(id, decision) { return this.transport.json('POST', this.path() + '/approve', { id, decision }); }
}

module.exports = VoiceSession;
