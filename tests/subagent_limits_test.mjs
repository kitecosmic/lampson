// Real HTTP lifecycle with tiny parent budgets; never uses a paid model.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { appendFileSync, mkdtempSync, readdirSync, readFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const log = join(mkdtempSync(join(tmpdir(), 'lampson-child-limits-')), 'servers.log');
const port = '47992', llmPort = '48767', base = `http://127.0.0.1:${port}/w/test/api`;
const general = process.env.LAMPSON_TEST_GENERAL_CONTINUATION === '1';
const env = { ...process.env, LAMPSON_NO_CONFIG: '1', LAMPSON_PROVIDER: 'openai', LAMPSON_WIRE: 'openai', LAMPSON_MODEL: 'gpt-4o', LAMPSON_API_KEY: 'x', LAMPSON_BASE_URL: `http://127.0.0.1:${llmPort}/v1`, LAMPSON_MAX_STEPS: '4', LAMPSON_BUDGET_TOKENS: '250', LAMPSON_AUTO_CONTINUE: general ? '1' : '0', LAMPSON_RUN_MAX_STEPS: general ? '24' : '0', LAMPSON_RUN_BUDGET_TOKENS: general ? '5000' : '0', ...(general ? { LAMPSON_COMPACT_AT: '3500' } : {}) };
const processes = [], sessions = new Set(); let checks = 0;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
function check(value, message) { assert.ok(value, message); checks++; }
function start(args) {
  const p = spawn('synsema', args, { cwd: root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const stream of [p.stdout, p.stderr]) stream.on('data', data => appendFileSync(log, data));
  processes.push(p);
}
async function post(path, body) {
  return fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}
async function run(message, stop = false, steer = false) {
  const response = await post('/chat', { message, agent: 'build', permission: 'strict' });
  assert.equal(response.status, 200);
  const events = []; let buffer = '', sid = '', interrupted = false;
  for await (const bytes of response.body) {
    buffer += new TextDecoder().decode(bytes);
    let i;
    while ((i = buffer.indexOf('\n\n')) >= 0) {
      const frame = buffer.slice(0, i); buffer = buffer.slice(i + 2);
      const line = frame.split('\n').find(l => l.startsWith('data:'));
      if (!line) continue;
      const e = JSON.parse(line.slice(5)); events.push(e);
      if (e.kind === 'session') { sid = e.data; sessions.add(sid); }
      if (!interrupted && ((e.kind === 'busy' && e.data.kind === 'subagents') || (general && e.kind === 'inbox' && String(e.data).includes('tramo interno'))) && (stop || steer)) {
        interrupted = true;
        const r = await post(stop ? '/chat/stop' : '/chat/input', stop ? { session: sid } : { session: sid, id: 'limit-steer', message: 'Use the pending reports to finish.' });
        check(r.ok, 'control accepted while parent has exhausted its budget');
      }
    }
  }
  const done = events.filter(e => e.kind === 'done');
  appendFileSync(log, '\nCASE ' + message + '\n' + JSON.stringify(events) + '\n');
  check(done.length === 1, 'one terminal event per execution');
  return { events, done: done[0].data, sid };
}
try {
  for (const p of [port, llmPort]) {
    let occupied = false; try { await fetch(`http://127.0.0.1:${p}`); occupied = true; } catch {}
    assert.equal(occupied, false, `test port occupied: ${p}`);
  }
  start(['serve', 'tests/mock_llm.syn', '--port', llmPort, '--bind', '127.0.0.1']);
  start(['serve', 'web.syn', '--port', port, '--bind', '127.0.0.1']);
  for (const url of [base + '/health', `http://127.0.0.1:${llmPort}/v1/models`]) {
    let up = false;
    for (let i = 0; i < 80; i++) { try { up = (await fetch(url)).status > 0; } catch {} if (up) break; await delay(100); }
    assert.ok(up, 'server failed to start');
  }
  if (general) {
    const long = await run('general-long-task');
    check(long.done.stopped === 'done' && long.done.text.includes('LONG TASK COMPLETE'), 'long task finishes without another human message');
    check(long.done.steps === 10 && long.done.usage.input >= 900, 'work crosses multiple step and token segments with cumulative accounting');
    check(long.events.filter(e => e.kind === 'tool_result').length === 9, 'all nine required operations execute');
    check(!long.events.some(e => e.kind === 'assistant' && /continue|continua/i.test(e.data)), 'no premature request to continue');
    check(long.events.filter(e => e.kind === 'inbox' && String(e.data).includes('tramo interno')).length >= 2, 'segment renewal happens inside the same execution');
    check(long.events.some(e => e.kind === 'compact'), 'context compacts automatically during the same task');
    check(long.events.some(e => e.kind === 'usage' && e.data.phase === 'compact'), 'compaction usage is accounted');
    check(long.done.usage.input === long.events.filter(e => e.kind === 'usage').reduce((sum, e) => sum + e.data.usage.input, 0), 'final usage includes every model call and compaction');
    const joined = await run('general-children-task');
    check(joined.done.stopped === 'done' && joined.done.text.includes('GENERAL CHILDREN COMPLETE'), 'default continuity integrates children after exceeding its segment budget');
    check(joined.events.filter(e => e.kind === 'inbox' && String(e.data).startsWith('[harness] Sub-agent ')).length === 2, 'default continuity receives both reports in one execution');
    check(!joined.events.some(e => e.kind === 'assistant' && e.data.includes('waiting draft')), 'waiting draft never closes the conversation');
    const stalled = await run('general-stalled-task');
    check(stalled.done.stopped === 'stalled', 'repeated refusals terminate a genuinely stalled task');
    check(stalled.events.filter(e => e.kind === 'tool_denied').length >= 8, 'stall detection survives multiple segment boundaries');
    const cap = await run('general-hard-step-cap');
    check(cap.done.stopped === 'run_max_steps' && cap.done.steps === 24, 'explicit total step cap remains a hard limit');
    const budget = await run('general-hard-budget-cap');
    check(budget.done.stopped === 'run_budget' && budget.done.steps === 1, 'explicit total token cap remains a hard limit');
    const children = await run('general-hard-budget-children');
    check(children.done.stopped === 'run_budget' && children.done.steps === 1, 'waiting for children does not spend past the explicit total cap');
    check(children.events.filter(e => e.kind === 'inbox' && String(e.data).startsWith('[harness] Sub-agent ')).length === 2, 'explicit total cap still collects both outstanding child reports');
    const stopped = await run('general-long-task', true);
    check(stopped.done.stopped === 'stopped', 'stop works while continuing across internal segments');
  } else {
  for (const scenario of ['limit-parent-budget', 'limit-parent-steps']) {
    const r = await run(scenario);
    const reports = r.events.filter(e => e.kind === 'inbox' && String(e.data).startsWith('[harness] Sub-agent '));
    check(reports.length === 2, scenario + ': both reports delivered without user input');
    check(r.done.stopped === 'done' && r.done.text.includes('DELIVERABLE completed'), scenario + ': parent completes integration');
    check(r.events.some(e => e.kind === 'tool_result' && e.data.output.includes('integrated-child-reports')), scenario + ': parent can execute tools after renewal');
    check(!r.events.some(e => e.kind === 'assistant' && e.data.includes('say continue')), scenario + ': no premature closing reply');
    check(r.done.steps > 1 && r.done.usage.input > 500 * (scenario === 'limit-parent-budget'), scenario + ': aggregate accounting survives renewal');
  }
  const none = await run('limit-no-children');
  check(none.done.stopped === 'max_steps', 'no children: existing limit stays effective');
  check(!none.events.some(e => e.kind === 'inbox' && String(e.data).includes('Continuación automática')), 'no empty budget renewal');
  const noBudget = await run('limit-no-children-budget');
  check(noBudget.done.stopped === 'budget', 'no children: token budget stays effective');
  check(!noBudget.events.some(e => e.kind === 'inbox' && String(e.data).includes('Continuación automática')), 'no children: no token budget renewal');
  const stopped = await run('limit-parent-budget', true);
  check(stopped.done.stopped === 'stopped', 'stop interrupts budget-exhausted wait');
  const steered = await run('limit-parent-budget', false, true);
  check(steered.done.stopped === 'done', 'live input preserves original work and child wait');
  check(steered.events.filter(e => e.kind === 'inbox' && String(e.data).startsWith('[harness] Sub-agent ')).length === 2, 'steering does not strand the remaining children');
  }
  console.log(`${general ? 'general_continuation_test' : 'subagent_limits_test'}: ${checks} checks passed`);
} catch (e) {
  console.error(e.stack); console.error('Full server log: ' + log); process.exitCode = 1;
} finally {
  // Stop any child left by the explicit cancellation test before removing its session.
  try {
    const dir = join(root, '.lampson', 'agents');
    for (const name of readdirSync(dir).filter(n => n.endsWith('.json'))) {
      const c = JSON.parse(readFileSync(join(dir, name), 'utf8'));
      if (sessions.has(c.parent) && c.status === 'running') await post('/agents/stop', { id: c.id });
    }
    await delay(2200);
    for (const name of readdirSync(dir).filter(n => n.endsWith('.json'))) {
      const c = JSON.parse(readFileSync(join(dir, name), 'utf8'));
      if (!sessions.has(c.parent)) continue;
      for (const ext of ['json', 'log', 'steer', 'stop']) { try { unlinkSync(join(dir, name.replace(/\.json$/, '.' + ext))); } catch {} }
    }
  } catch {}
  for (const sid of sessions) { try { await post('/sessions/delete', { id: sid }); } catch {} }
  for (const p of processes) p.kill();
  await Promise.all(processes.map(p => p.exitCode !== null ? Promise.resolve() : new Promise(resolve => { p.once('exit', resolve); setTimeout(resolve, 2000).unref(); })));
}
