// Actual routing/session scripts with a shared storage and controllable browser history.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const storage = new Map([['lampson.session', 'unrelated-old-workspace']]);
const core = readFileSync(new URL('../public/js/core.js', import.meta.url), 'utf8');
const header = core.slice(0, core.indexOf('// la carpeta del usuario'));
const sessions = readFileSync(new URL('../public/js/sessions.js', import.meta.url), 'utf8');
function page(address) {
  let current = new URL(address), index = 0, releaseDelayed; const entries = [current.href], listeners = {}, elements = new Map(), calls = [], attached = [];
  const element = () => ({ children: [], classList: { remove() {} }, style: {}, addEventListener() {}, querySelectorAll: () => [], appendChild(e) { this.children.push(e); }, remove() {} });
  const select = key => { if (!elements.has(key)) elements.set(key, element()); return elements.get(key); };
  const navigate = (url, push) => { current = new URL(url, current); if (push) { entries.splice(++index); entries.push(current.href); } else entries[index] = current.href; };
  const context = vm.createContext({
    URL, URLSearchParams,
    location: { get pathname() { return current.pathname; }, get search() { return current.search; }, get href() { return current.href; }, set href(url) { navigate(url, true); } },
    history: { pushState: (_, __, url) => navigate(url, true), replaceState: (_, __, url) => navigate(url, false) },
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) },
    document: { querySelector: select, createElement: element }, window: { addEventListener: (name, fn) => { listeners[name] = fn; } },
    add: () => element(), esc: String, imagesHtml: () => '', md: String, cmdHtml: String, describe: String, wireMore() {}, empty() {}, showPane() {}, loadTodo() {}, detachChat() {},
    attachChat: (...args) => attached.push(args),
    fetch: async path => {
      calls.push(path);
      if (path.endsWith('/delayed')) return new Promise(ok => { releaseDelayed = () => ok({ ok: true, json: async () => ({ messages: [], run: null }) }); });
      if (path.endsWith('/api/sessions')) return { ok: true, json: async () => ({ sessions: [] }) };
      if (path.endsWith('/missing')) return { ok: false, status: 404 };
      const id = path.split('/').at(-1);
      return { ok: true, status: 200, json: async () => ({ messages: [], run: id === 'active-session' ? { active: true, id: 'existing-run', pending: [] } : null }) };
    },
  });
  vm.runInContext(header, context); vm.runInContext(sessions, context);
  return { run: source => vm.runInContext(source, context), calls, attached, entries, address: () => current.href, releaseDelayed: () => releaseDelayed(),
    back: async () => { current = new URL(entries[--index]); await listeners.popstate(); } };
}

const a = page('http://localhost:8080/w/alpha/');
assert.equal(a.run('session'), '', 'legacy global storage does not leak another workspace');
a.run('newConversation()');
assert.ok(!a.calls.some(p => p.includes('/chat')), 'blank composer does not create a conversation');
a.run('selectSession("first", "replace")');
assert.equal(new URL(a.address()).searchParams.get('session'), 'first');
assert.equal(a.entries.length, 1, 'server confirmation replaces the blank URL');
await a.run('openSession("second")');
assert.equal(a.entries.length, 2, 'opening another session adds a history entry');
await a.back(); assert.equal(a.run('session'), 'first', 'Back restores the session from its URL');
a.run('newConversation()');
assert.equal(new URL(a.address()).searchParams.has('session'), false, 'New removes session URL');
assert.equal(page(a.address()).run('session'), '', 'refreshing a blank composer stays blank');
await a.run('openSession("alpha-last")');
const b = page('http://localhost:8080/w/beta/');
assert.equal(b.run('session'), '', 'workspace beta starts independently');
b.run('selectSession("beta-last")');
assert.equal(page('http://localhost:8080/w/alpha/').run('session'), 'alpha-last', 'each workspace keeps its own last conversation');
assert.equal(page('http://localhost:8080/w/alpha/?session=shared-link').run('session'), 'shared-link', 'explicit URL wins over last-session storage');
const standaloneA = page('http://localhost:8080/'); standaloneA.run('scopeSessionStorage("project-a"); selectSession("standalone-a")');
const standaloneB = page('http://localhost:8080/'); standaloneB.run('scopeSessionStorage("project-b")');
assert.equal(standaloneB.run('session'), '', 'standalone projects sharing a port keep separate session storage');
const standaloneReturn = page('http://localhost:8080/'); standaloneReturn.run('scopeSessionStorage("project-a")');
assert.equal(standaloneReturn.run('session'), 'standalone-a');
await a.run('openSession("active-session")');
assert.equal(a.attached[0][0], 'active-session'); assert.equal(a.attached[0][1], 'existing-run', 'opening a running session attaches to its existing run');
await a.run('openSession("missing")');
assert.equal(a.run('session'), '', 'deleted session clears stale selection');
assert.equal(new URL(a.address()).searchParams.has('session'), false, 'deleted session clears stale URL');
const delayed = a.run('openSession("delayed")'); a.run('newConversation()'); a.releaseDelayed(); await delayed;
assert.equal(a.run('session'), '', 'late history response cannot replace a new conversation');
assert.equal(new URL(a.address()).searchParams.has('session'), false);
console.log('session_navigation_test: URLs, refresh, Back, blank composer, workspace storage and active-run attachment passed');
