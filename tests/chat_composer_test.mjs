// Composer concurrency tests: run the actual browser script with a small DOM and controllable SSE.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import vm from 'node:vm';

class Element {
  constructor() { this.children = []; this.handlers = {}; this.style = {}; this.dataset = {}; this.value = ''; this.classList = { add() {}, remove() {}, toggle() {} }; }
  addEventListener(name, fn) { this.handlers[name] = fn; }
  appendChild(el) { this.children.push(el); return el; }
  querySelector(q) {
    if (q === 'span:last-child') return this.label ||= new Element();
    if (q === '.input-state') return this.children.find(c => c.className?.includes('input-state'));
    return null;
  }
  querySelectorAll() { return []; }
  remove() { this.removed = true; }
  requestSubmit() { this.submits = (this.submits || 0) + 1; }
}
const elements = new Map(); const el = selector => { if (!elements.has(selector)) elements.set(selector, new Element()); return elements.get(selector); };
const requests = [], rows = [], streams = [], admissions = [], snapshots = [];
let inputStatus = 202;
const context = vm.createContext({
  document: { querySelector: el, createElement: () => new Element() },
  $: el, log: el('#log'), cfg: {}, session: '', busy: false, sessionLoading: false, BASE: '', crypto: { randomUUID },
  selectSession: id => { context.session = id; },
  openSession: async (...args) => snapshots.push(args),
  attachments: undefined, localStorage: { setItem() {} }, window: {}, TextDecoder, AbortController,
  setTimeout, clearTimeout, esc: String, md: String, describe: () => '', cmdHtml: String,
  wireMore() {}, treeChanged() {}, edTouched() {}, loadSessions() {}, loadTree() {}, loadProcs() {}, loadMemory() {}, loadAgents() {}, loadTodo() {},
  add: (kind, html) => { const row = new Element(); row.kind = kind; row.innerHTML = html; rows.push(row); return row; },
  fetch: async (path, opts) => {
    const request = { path, body: opts.body ? JSON.parse(opts.body) : null }; requests.push(request);
    if (path === '/api/chat/start') return { ok: true, json: () => new Promise(ok => admissions.push(ok)) };
    if (path.startsWith('/api/chat/events?')) {
      let controller; const body = new ReadableStream({ start(c) { controller = c; } });
      opts.signal?.addEventListener('abort', () => { try { controller.error(new Error('aborted')); } catch {} }, { once: true });
      streams.push(controller); return { ok: true, body };
    }
    return { ok: inputStatus < 400 || path.endsWith('/stop'), status: path.endsWith('/stop') ? 200 : inputStatus };
  },
});
vm.runInContext(readFileSync(new URL('../public/js/chat.js', import.meta.url), 'utf8'), context);
const run = source => vm.runInContext(source, context);
const tick = () => new Promise(ok => setTimeout(ok, 0));
async function admit(sid = 'session-1', id = 'run-' + streams.length) { admissions.shift()({ session: sid, run: id }); await tick(); await tick(); }
const event = (stream, kind, data, extra = {}) => stream.enqueue(new TextEncoder().encode('data: ' + JSON.stringify({ kind, data, ...extra }) + '\n\n'));
function close(stream) { event(stream, 'done', { steps: 1, usage: { input: 1, output: 1 }, stopped: 'done' }); stream.close(); }

const first = run('send("first")'); await tick();
assert.equal(el('#send').disabled, false, 'Send stays enabled while busy');
const correction = run('send("correction-before-session")'); await tick();
assert.equal(requests.length, 1, 'correction waits for the first session rather than creating another one');
await admit();
const firstInput = requests.find(r => r.path === '/api/chat/input');
assert.equal(firstInput.body.session, 'session-1');
assert.equal(rows.filter(r => r.kind === 'user').length, 2, 'one local bubble per user message');
event(streams[0], 'input_applied', { id: firstInput.body.id }); await tick();
assert.equal(rows.filter(r => r.kind === 'user')[1].querySelector('.input-state').textContent, 'incorporado');
el('#in').handlers.keydown({ key: 'Enter', shiftKey: false, preventDefault() {} });
assert.equal(el('#f').submits, 1, 'Enter submits while the agent runs');
await el('#stop').onclick();
assert.equal(requests.at(-1).path, '/api/chat/stop', 'Stop reaches backend instead of dropping the SSE');
assert.equal(run('busy'), true, 'composer stays attached until backend finishes');
close(streams[0]); await Promise.all([first, correction]);
assert.equal(run('busy'), false);

// A 409 means the backend closed the old turn just as the user sent a correction.
inputStatus = 409;
const second = run('send("second")'); await tick(); await admit(); const secondStream = streams.at(-1);
event(secondStream, 'session', 'session-1'); await tick();
const late = run('send("late-input", [{media_type:"image/png",data:"kept"}])'); await tick(); await tick();
const count = streams.length;
assert.equal(count, 2, '409 waits for old stream completion');
close(secondStream); await second; await tick(); await tick();
assert.equal(requests.at(-1).path, '/api/chat/start', 'late input starts a fresh turn after completion');
assert.equal(requests.at(-1).body.message, 'late-input');
assert.equal(requests.at(-1).body.images[0].data, 'kept', 'closing race preserves images');
assert.equal(rows.filter(r => r.kind === 'user').length, 4, 'retry does not duplicate the bubble');
await admit();
event(streams.at(-1), 'session', 'session-1'); close(streams.at(-1)); await late;

inputStatus = 500;
const third = run('send("third")'); await tick(); await admit(); event(streams.at(-1), 'session', 'session-1'); await tick();
await run('send("failed-correction")');
const failedRow = rows.filter(r => r.kind === 'user').at(-1);
assert.ok(failedRow.querySelector('.input-state').className.includes('failed'), 'failed send stays visible');
assert.equal(failedRow.querySelector('.input-state').children[0].textContent, 'reintentar', 'failed send can be retried');
close(streams.at(-1)); await third;

// A broken SSE connection reconnects to the same run and ignores already-painted sequence numbers.
inputStatus = 202;
const reconnecting = run('send("reconnect")'); await tick(); await admit('session-1', 'run-reconnect');
const interrupted = streams.at(-1);
event(interrupted, 'session', 'session-1', { run: 'run-reconnect', seq: 1 });
event(interrupted, 'assistant', 'already-painted', { run: 'run-reconnect', seq: 2 }); await tick();
interrupted.close(); await new Promise(ok => setTimeout(ok, 1100));
assert.ok(requests.at(-1).path.includes('/api/chat/events?session=session-1&run=run-reconnect&after=2'), 'reconnect uses existing run and last cursor');
const resumed = streams.at(-1);
event(resumed, 'assistant', 'already-painted', { run: 'run-reconnect', seq: 2 });
event(resumed, 'assistant', 'new-output', { run: 'run-reconnect', seq: 3 });
event(resumed, 'done', { steps: 1, usage: { input: 1, output: 1 }, stopped: 'done' }, { run: 'run-reconnect', seq: 4 }); resumed.close(); await reconnecting;
assert.equal(rows.filter(r => r.kind === 'assistant' && r.innerHTML === 'already-painted').length, 1, 'replayed event is not duplicated');
assert.equal(rows.filter(r => r.kind === 'assistant' && r.innerHTML === 'new-output').length, 1);

// Navigating away detaches the old reader; its cleanup cannot reset a new run's busy state.
const old = run('send("old-view")'); await tick(); await admit(); event(streams.at(-1), 'session', 'session-1'); await tick();
run('detachChat()');
const current = run('send("new-view")'); await tick(); await admit('session-2'); await old;
assert.equal(run('busy'), true, 'old connection does not clear new run state');
event(streams.at(-1), 'session', 'session-2'); close(streams.at(-1)); await current;
assert.equal(run('busy'), false);
const expired = run('attachChat("session-2", "expired-run")'); await tick();
event(streams.at(-1), 'run_missing', 'session-2'); streams.at(-1).close(); await expired;
assert.equal(snapshots.at(-1)[0], 'session-2', 'missing run restores saved history instead of resubmitting work');
console.log('chat_composer_test: sending, stop, retry, reconnect cursor, event deduplication and navigation isolation passed');
