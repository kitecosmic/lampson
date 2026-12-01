// Real web server + mock LLM. No API keys or live desktop; reports only checks and failures.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, readdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const log = join(mkdtempSync(join(tmpdir(), 'lampson-webchat-')), 'servers.log');
const port = process.env.LAMPSON_TEST_CHAT_PORT || '47991';
const llmPort = process.env.LAMPSON_TEST_CHAT_LLM_PORT || '48766';
const base = `http://127.0.0.1:${port}/w/test/api`;
const env = { ...process.env, LAMPSON_NO_CONFIG: '1', LAMPSON_PROVIDER: 'openai', LAMPSON_WIRE: 'openai', LAMPSON_MODEL: 'gpt-4o', LAMPSON_API_KEY: 'x', LAMPSON_BASE_URL: `http://127.0.0.1:${llmPort}/v1` };
const children = [], sessions = new Set(); let checks = 0;
const delay = ms => new Promise(ok => setTimeout(ok, ms));
function check(value, message) { assert.ok(value, message); checks++; }
function start(args) {
  const p = spawn('synsema', args, { cwd: root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const stream of [p.stdout, p.stderr]) stream.on('data', chunk => appendFileSync(log, chunk));
  p.on('error', e => appendFileSync(log, e.stack)); children.push(p); return p;
}
async function waitUp(url) {
  for (let i = 0; i < 60; i++) { try { if ((await fetch(url)).status > 0) return; } catch {} await delay(100); }
  throw new Error('server did not start: ' + url);
}
async function post(path, body) { return fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); }
async function chat(message, { sid = '', permission = 'yolo', onEvent = async () => {} } = {}) {
  const response = await post('/chat', { session: sid, agent: 'build', permission, message });
  assert.equal(response.status, 200); const events = [];
  let buf = ''; const decoder = new TextDecoder();
  for await (const bytes of response.body) {
    buf += decoder.decode(bytes, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const frame = buf.slice(0, i); buf = buf.slice(i + 2);
      const line = frame.split('\n').find(l => l.startsWith('data:'));
      if (!line) continue;
      const ev = JSON.parse(line.slice(5)); events.push(ev);
      if (ev.kind === 'session') { sid = ev.data; sessions.add(sid); }
      await onEvent(ev, sid);
    }
  }
  const done = events.filter(e => e.kind === 'done'); assert.equal(done.length, 1, JSON.stringify(events));
  return { events, done: done[0].data, sid };
}
async function correct(sid, id, message, images = []) {
  const start = Date.now(); const r = await post('/chat/input', { session: sid, id, message, images });
  assert.equal(r.status, 202, await r.text()); check(Date.now() - start < 800, 'input acknowledged while tool/model is still running');
}
const assistants = r => r.events.filter(e => e.kind === 'assistant').map(e => e.data).join('\n');
async function history(sid) { return (await (await fetch(base + '/sessions/' + sid)).json()).messages; }
async function readFrames(response, onEvent) {
  let buf = ''; const decoder = new TextDecoder(); const reader = response.body.getReader();
  while (true) {
    const { value, done } = await reader.read(); if (done) break;
    buf += decoder.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const frame = buf.slice(0, i); buf = buf.slice(i + 2);
      const line = frame.split('\n').find(l => l.startsWith('data:')); if (!line) continue;
      if (await onEvent(JSON.parse(line.slice(5))) === false) { await reader.cancel(); return; }
    }
  }
}
try {
  // Refuse to reuse an unrelated service on either test port.
  for (const url of [`http://127.0.0.1:${llmPort}`, `http://127.0.0.1:${port}`]) {
    let occupied = false; try { await fetch(url); occupied = true; } catch {}
    if (occupied) throw new Error('test port already occupied: ' + url);
  }
  start(['serve', 'tests/mock_llm.syn', '--port', llmPort, '--bind', '127.0.0.1']);
  start(['serve', 'web.syn', '--port', port, '--bind', '127.0.0.1']);
  await Promise.all([waitUp(base + '/health'), waitUp(`http://127.0.0.1:${llmPort}/v1/models`)]);
  check(typeof (await (await fetch(base + '/config')).json()).project === 'string', 'standalone storage receives a stable workspace identity');

  const initialSessions = await (await fetch(base + '/sessions')).json();
  await fetch(base + '/sessions');
  check((await (await fetch(base + '/sessions')).json()).sessions.length === initialSessions.sessions.length, 'opening an empty composer does not create a session');
  let refreshingSid, refreshingRun, cursor = 0;
  const admission = await post('/chat/start', { message: 'steering-batch', agent: 'build', permission: 'yolo' });
  check(admission.status === 202, 'browser admission confirms persistence through JSON before streaming');
  const accepted = await admission.json(); refreshingSid = accepted.session; refreshingRun = accepted.run; sessions.add(refreshingSid);
  check((await fetch(base + '/sessions/' + refreshingSid)).status === 200, 'confirmed URL already resolves before opening its stream');
  const interrupted = await fetch(base + '/chat/events?session=' + refreshingSid + '&run=' + refreshingRun + '&after=0');
  await readFrames(interrupted, async ev => {
    cursor = ev.seq;
    if (ev.kind === 'session') {
      refreshingSid = ev.data; refreshingRun = ev.run; sessions.add(refreshingSid);
      const snapshot = await (await fetch(base + '/sessions/' + refreshingSid)).json();
      check(snapshot.messages.some(m => m.role === 'user' && m.content === 'steering-batch'), 'first message exists on disk before work finishes');
      check(snapshot.run.active && snapshot.run.id === refreshingRun, 'snapshot exposes the existing execution');
      const listed = await (await fetch(base + '/sessions')).json();
      check(listed.sessions.some(s => s.id === refreshingSid), 'new session appears in list during its first turn');
      check((await post('/sessions/delete', { id: refreshingSid })).status === 409, 'running session cannot be deleted and recreated behind the UI');
    }
    if (ev.kind === 'tool_call' && ev.data.name === 'bash') {
      const duplicate = await post('/chat/start', { session: refreshingSid, message: 'duplicate-start', agent: 'build', permission: 'yolo' });
      check(duplicate.status === 409, 'a second tab cannot start a parallel turn in the same session: HTTP ' + duplicate.status + ' ' + (duplicate.status !== 409 ? (await duplicate.text()).slice(0, 180) : ''));
      await delay(150); await correct(refreshingSid, 'reload-before', 'correction-before-refresh');
      const queuedSnapshot = await (await fetch(base + '/sessions/' + refreshingSid)).json();
      check(queuedSnapshot.run.pending.some(it => it.id === 'reload-before'), 'accepted pending input is recoverable before its checkpoint');
      return false;
    }
  });
  // Closing the POST connection emulates refresh. It must not stop or relaunch its worker.
  await delay(200); await correct(refreshingSid, 'reload-1', 'correction-after-refresh');
  const replay = [];
  const reconnected = await fetch(base + '/chat/events?session=' + refreshingSid + '&run=' + refreshingRun + '&after=' + cursor);
  await readFrames(reconnected, ev => { replay.push(ev); });
  check(replay.every(e => e.seq > cursor), 'reconnect resumes after the exact last event');
  check(replay.filter(e => e.kind === 'done').length === 1, 'disconnected worker finishes normally');
  check(replay.some(e => e.kind === 'assistant' && e.data.includes('applied correction-after-refresh')), 'reloaded conversation accepts corrections in the original run');
  const refreshedHistory = await history(refreshingSid);
  check(refreshedHistory.filter(m => m.role === 'user' && m.content === 'steering-batch').length === 1, 'refresh does not duplicate first message');
  check(refreshedHistory.filter(m => m.role === 'tool' && m.name === 'bash').length === 1, 'refresh does not rerun current command');
  check(refreshedHistory.filter(m => m.content === 'correction-before-refresh').length === 1, 'input submitted before refresh is not lost or duplicated');
  const fullReplay = [];
  await readFrames(await fetch(base + '/chat/events?session=' + refreshingSid + '&run=' + refreshingRun + '&after=0'), ev => { fullReplay.push(ev); });
  check(fullReplay.some(e => e.kind === 'session') && fullReplay.at(-1).kind === 'done', 'full replay reconstructs work already emitted before reload');
  const completedSnapshot = await (await fetch(base + '/sessions/' + refreshingSid)).json();
  check(!completedSnapshot.run.active && completedSnapshot.messages.some(m => m.content === 'correction-after-refresh'), 'completed run returns persisted final history');
  const missing = [];
  await readFrames(await fetch(base + '/chat/events?session=' + refreshingSid + '&run=no-such-run&after=0'), ev => { missing.push(ev); });
  check(missing.length === 1 && missing[0].kind === 'run_missing', 'missing execution explicitly tells browser to recover persisted history');

  const explicitCommand = await chat('!sleep 0.1; printf explicit-command');
  check(explicitCommand.done.stopped === 'user_command' && explicitCommand.events.some(e => e.kind === 'tool_result' && e.data.output.includes('explicit-command')), 'explicit shell commands keep their original behavior');
  check((await history(explicitCommand.sid)).some(m => m.role === 'tool' && m.content.includes('explicit-command')), 'explicit command output survives reload');

  let approvalSid, approvalRun;
  await readFrames(await post('/chat', { message: 'steering-approval', agent: 'build', permission: 'ask' }), ev => {
    if (ev.kind === 'session') { approvalSid = ev.data; approvalRun = ev.run; sessions.add(approvalSid); }
    if (ev.kind === 'approval_request') return false;
  });
  const restoredApproval = [];
  await readFrames(await fetch(base + '/chat/events?session=' + approvalSid + '&run=' + approvalRun + '&after=0'), async ev => {
    restoredApproval.push(ev);
    if (ev.kind === 'approval_request') { const r = await post('/approve', { id: ev.data.id, decision: false }); assert.equal(r.status, 200); }
  });
  check(restoredApproval.filter(e => e.kind === 'approval_request').length === 1, 'reload recovers the pending approval card');
  check(restoredApproval.some(e => e.kind === 'approval_result' && !e.data.approved) && restoredApproval.at(-1).kind === 'done', 'recovered approval can be answered without relaunching work');

  let sent = false;
  const batch = await chat('steering-batch', { onEvent: async (e, sid) => {
    if (e.kind !== 'tool_call' || e.data.name !== 'bash' || sent) return; sent = true;
    await delay(250); await correct(sid, 'batch-1', 'correction-first'); await correct(sid, 'batch-2', 'correction-second');
  } });
  check(batch.events.some(e => e.kind === 'tool_result' && e.data.output.includes('operation-complete')), 'current command completes');
  check(batch.events.some(e => e.kind === 'tool_call' && e.data.name === 'ls'), 'supplementary input preserves the remaining planned tool');
  check(!batch.events.some(e => e.kind === 'tool_skipped'), 'ordinary messages do not skip tools');
  check(batch.events.findIndex(e => e.kind === 'input_applied') > batch.events.findIndex(e => e.kind === 'tool_result' && e.data.call.name === 'ls'), 'incorporated acknowledgement occurs after the existing tool batch');
  check(assistants(batch).includes('applied correction-second'), 'agent uses latest correction in same run');
  const messages = await history(batch.sid);
  check(messages.filter(m => m.role === 'user').map(m => m.content).join('|') === 'steering-batch|correction-first|correction-second', 'rapid corrections persist in order');
  const call = messages.findIndex(m => m.role === 'assistant' && m.tool_calls?.length === 2);
  check(call >= 0 && messages[call + 1].role === 'tool' && messages[call + 2].role === 'tool' && messages[call + 3].role === 'user', 'every tool call has a result before steering enters history');

  const sideQuestion = await chat('steering-batch', { onEvent: async (e, sid) => {
    if (e.kind === 'tool_call' && e.data.name === 'bash' && e.data.args.command.includes('sleep')) {
      await delay(250); await correct(sid, 'side-question', 'te llegan mis mensajes intermedios?');
    }
  } });
  check(!sideQuestion.events.some(e => e.kind === 'tool_skipped'), 'status question does not cancel research tools');
  check(sideQuestion.events.some(e => e.kind === 'tool_result' && e.data.output.includes('continued-original-task')), 'agent continues original work after receiving the side question: ' + assistants(sideQuestion));
  check(assistants(sideQuestion).includes('terminé la tarea original'), 'side question is answered without requesting permission to resume');

  const image = { media_type: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=' };
  const thinking = await chat('steering-thinking', { onEvent: async (e, sid) => {
    if (e.kind === 'session') { await delay(250); await correct(sid, 'thinking-1', 'correction-with-image', [image]); }
  } });
  check(!assistants(thinking).includes('STALE ANSWER'), 'obsolete final response is not displayed');
  check(assistants(thinking).includes('applied correction-with-image') && assistants(thinking).includes('images=1'), 'image reaches the model during the current turn: ' + assistants(thinking));
  check((await history(thinking.sid)).some(m => m.content === 'correction-with-image' && m.images?.[0].data === image.data), 'steering image survives reload');

  const waiting = await chat('background-reports', { permission: 'strict', onEvent: async (e, sid) => {
    if (e.kind === 'session') { await delay(350); await correct(sid, 'waiting-1', 'correction-while-children-run'); }
  } });
  const firstReport = waiting.events.findIndex(e => e.kind === 'inbox' && String(e.data).includes('[harness] Sub-agent'));
  const correctionIndex = waiting.events.findIndex(e => e.kind === 'input_applied');
  check(correctionIndex >= 0 && correctionIndex < firstReport, 'input is incorporated while waiting for background children');
  check(waiting.events.filter(e => e.kind === 'inbox' && String(e.data).includes('[harness] Sub-agent')).length === 2, 'both child reports still arrive without another user message');

  const approval = await chat('steering-approval', { permission: 'ask', onEvent: async (e, sid) => {
    if (e.kind === 'approval_request') {
      await correct(sid, 'approval-1', 'correction-extra-detail'); await delay(650);
      const snapshot = await (await fetch(base + '/sessions/' + sid)).json();
      check(snapshot.run.active && snapshot.run.pending.some(it => it.id === 'approval-1'), 'ordinary input leaves approval pending until the user decides');
      const response = await post('/approve', { id: e.data.id, decision: false }); assert.equal(response.status, 200);
    }
  } });
  check(approval.events.some(e => e.kind === 'approval_request'), 'approval flow stays available');
  check(approval.events.some(e => e.kind === 'approval_result' && !e.data.approved), 'explicit denial still resolves approval');
  check(assistants(approval).includes('applied correction-extra-detail'), 'supplementary detail reaches the agent after the approval decision');

  const approvalStopped = await chat('steering-approval', { permission: 'ask', onEvent: async (e, sid) => {
    if (e.kind === 'approval_request') { const r = await post('/chat/stop', { session: sid }); assert.equal(r.status, 200); }
  } });
  check(approvalStopped.done.stopped === 'stopped', 'Stop still cancels a pending approval without waiting for timeout');
  check(approvalStopped.events.some(e => e.kind === 'approval_result' && !e.data.approved), 'Stop cannot approve the waiting operation');

  const stopped = await chat('steering-batch', { onEvent: async (e, sid) => {
    if (e.kind === 'tool_call' && e.data.name === 'bash') { await delay(250); const res = await post('/chat/stop', { session: sid }); assert.equal(res.status, 200); }
  } });
  check(stopped.done.stopped === 'stopped', 'stop reaches backend at the next boundary');
  check(stopped.events.some(e => e.kind === 'tool_result' && e.data.output.includes('operation-complete')), 'stop lets current command finish');
  check(!stopped.events.some(e => e.kind === 'tool_call' && e.data.name === 'ls'), 'stop prevents remaining tools');
  check((await history(stopped.sid)).some(m => m.role === 'tool' && m.content.includes('operation-complete')), 'stopped run is saved');

  const idle = await post('/chat/input', { session: batch.sid, id: 'idle-1', message: 'correction-idle' });
  check(idle.status === 409, 'closing race tells composer to submit a new turn');
  const resumed = await chat('correction-idle', { sid: batch.sid });
  check(resumed.sid === batch.sid && assistants(resumed).includes('applied correction-idle'), 'session lock is released and next turn preserves history');
  const compressed = await chat('/compact', { sid: batch.sid });
  check(compressed.done.stopped === 'compacted', 'manual compaction is handled by the harness');
  check(!compressed.events.some(e => e.kind === 'tool_call'), 'manual compaction does not become a model task');
  check(compressed.events.some(e => e.kind === 'compact'), 'manual compaction reports its context operation');
  check(JSON.parse(readFileSync(join(root, '.lampson', 'sessions', batch.sid + '.json'), 'utf8')).messages.some(m => m.role === 'system'), 'manual compaction preserves system instructions');
  console.log(`webchat_test: ${checks} checks passed`);
} catch (e) {
  console.error(e.stack); console.error('Full server log: ' + log); process.exitCode = 1;
  const tail = readFileSync(log, 'utf8').split('\n').filter(l => /error|panic|denied/i.test(l)).slice(-6); if (tail.length) console.error(tail.join('\n'));
} finally {
  for (const id of sessions) { try { await post('/sessions/delete', { id }); } catch {} }
  // Only remove children created by these test sessions.
  try {
    const dir = join(root, '.lampson', 'agents');
    for (const name of readdirSync(dir).filter(n => /^[a-z]+-\d+\.json$/.test(n))) {
      const child = JSON.parse(readFileSync(join(dir, name), 'utf8'));
      if (!sessions.has(child.parent)) continue;
      for (const ext of ['json', 'log', 'steer', 'stop']) { try { unlinkSync(join(dir, name.replace(/\.json$/, '.' + ext))); } catch {} }
    }
  } catch {}
  for (const p of children) p.kill();
  await Promise.all(children.map(p => p.exitCode !== null ? Promise.resolve() : new Promise(ok => { p.once('exit', ok); setTimeout(ok, 2000).unref(); })));
}
