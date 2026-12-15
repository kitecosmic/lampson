// core.js — estado compartido y helpers que usan todos los módulos (se carga primero)
const $ = s => document.querySelector(s);
// detrás del hub la UI vive en /w/<slug>/ y su API en /w/<slug>/api/…; standalone (sin hub) BASE = ''
const BASE = (location.pathname.match(/^\/w\/[^/]+/) || [''])[0];
const WS_SLUG = BASE ? BASE.slice(3) : '';
const log = $('#log');
let SESSION_KEY = 'lampson.session:' + (BASE || location.pathname);
const sessionQuery = new URLSearchParams(location.search);
let session = sessionQuery.has('session') ? (sessionQuery.get('session') || '') : (localStorage.getItem(SESSION_KEY) || '');
let busy = false; let cfg = {}; let sessionLoading = false;
function scopeSessionStorage(project) {
  if (BASE || !project) return;
  SESSION_KEY = 'lampson.session:project:' + project;
  const query = new URLSearchParams(location.search);
  session = query.has('session') ? (query.get('session') || '') : (localStorage.getItem(SESSION_KEY) || '');
}
function selectSession(id, navigation = 'replace') {
  if (id !== session) window.cancelDictation?.();
  session = id;
  if (id) localStorage.setItem(SESSION_KEY, id); else localStorage.removeItem(SESSION_KEY);
  if (navigation === 'none') return;
  const url = new URL(location.href); url.searchParams.delete('proc');
  if (id) url.searchParams.set('session', id); else url.searchParams.delete('session');
  if (url.href !== location.href) history[navigation === 'push' ? 'pushState' : 'replaceState']({ session: id }, '', url);
}

// la carpeta del usuario se muestra como ~ (igual que en el inicio): el nombre de usuario no aparece al compartir
// pantalla o grabar un video, y la ruta sigue siendo inequívoca
function shortPath(p) { return String(p || '').replace(/^[a-z]:[\\/]users[\\/][^\\/]+/i, '~').replace(/^\/(home|Users)\/[^/]+/, '~'); }
function esc(s) { return String(s ?? '').replace(/[&<>]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;'}[c])); }
function chatFilePath(value) {
  let path = String(value).replace(/\\/g, '/').replace(/(?:#L\d+(?:C\d+)?|:\d+(?::\d+)?)$/, '');
  const root = String(cfg.workspace || '').replace(/\\/g, '/').replace(/\/$/, '');
  if (root && path.toLowerCase().startsWith(root.toLowerCase() + '/')) path = path.slice(root.length + 1);
  path = path.replace(/^\.\//, '').replace(/^workspace\//, '');
  if (!path || /\s/.test(path) || /^(?:[a-z][\w+.-]*:|\/|#)/i.test(path) || path.split('/').includes('..')) return '';
  return /(?:^|\/)[^/]+\.(?:syn|fsyn|md|mdx|txt|json|jsonl|csv|tsv|html?|css|[cm]?js|jsx|tsx?|py|rs|go|toml|ya?ml|xml|sql|sh|ps1|log|pdf|png|jpe?g|svg|webp|xlsx?|docx?|zip)(?::\d+)?$/i.test(path) ? path : '';
}
function chatLink(label, target) {
  const attr = s => esc(s).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  if (/^https?:\/\/[^\s<>]+$/i.test(target)) return `<a href="${attr(target)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  const path = chatFilePath(target);
  const pos = String(target).match(/(?:#L|:)(\d+)(?:(?:C|:)(\d+))?$/);
  return path ? `<a href="#" data-chat-file="${attr(path)}"${pos ? ` data-chat-line="${Number(pos[1])}" data-chat-column="${Number(pos[2] || 1)}"` : ''}>${label}</a>` : label;
}
// un bloque en el chat: 'user' | 'assistant' | 'step' | 'meta' | 'denied' | 'approval' | 'working'
function add(cls, html) { showPane('log'); log.classList.remove('hero'); const d = document.createElement('div'); d.className = 'msg ' + cls; d.innerHTML = html; log.appendChild(d); $('#stage').scrollTop = $('#stage').scrollHeight; return d; }
function describe(c) { const a = c.args || {}; if (c.name === 'patch') return 'patch · ' + String(a.patch_text || '').split('\n').filter(l => /^\*\*\* (Add|Update|Delete) File: /.test(l)).map(l => l.replace(/^\*\*\* /, '')).join(', '); if (c.name === 'bash') return '$ ' + (a.command || ''); if (c.name === 'fetch') return 'fetch ' + (a.url || '') + (a.format && a.format !== 'markdown' ? ' (' + a.format + ')' : ''); if (c.name === 'delegate') return 'delegate → ' + a.agent + ': ' + String(a.brief || '').slice(0, 80); if (a.path) return c.name + ' ' + a.path; if (a.pattern) return c.name + ' ' + a.pattern; if (a.name) return c.name + ' ' + a.name; return c.name + ' ' + JSON.stringify(a); }
function cmdHtml(text) { const t = String(text); const long = t.length > 220 || t.split('\n').length > 4; return `<span class="cmd">${esc(t)}</span>` + (long ? ' <span class="more">ver todo</span>' : ''); }
function wireMore(el) { const m = el.querySelector('.more'); if (m) m.onclick = () => { el.querySelector('.cmd').classList.toggle('open'); m.textContent = el.querySelector('.cmd').classList.contains('open') ? 'menos' : 'ver todo'; }; }
// POST JSON → {ok, status, data}
async function api(path, body) {
  const r = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  let data = {}; try { data = await r.json(); } catch (e) {}
  return { ok: r.ok, status: r.status, data };
}
// zona central: 'log' | 'viewer' | 'term'
function showPane(which) {
  log.style.display = which === 'log' ? '' : 'none';
  // el editor de archivos (#viewer.edit, code.css) es una columna flex que llena el stage; el texto/log sigue en bloque
  $('#viewer').style.display = which !== 'viewer' ? 'none' : ($('#viewer').classList.contains('edit') ? 'flex' : 'block');
  $('#termpane').style.display = which === 'term' ? 'flex' : 'none';
  // volver al chat = al final de la conversación (el viewer de archivos deja el scroll de #stage arriba)
  if (which === 'log') $('#stage').scrollTop = $('#stage').scrollHeight;
}
// visor de texto (archivo, log, traza, memoria): título, meta y contenido plano
function showText(title, meta, text, toEnd) {
  $('#vpath').textContent = title; $('#vmeta').textContent = meta || '';
  if (typeof viewerText === 'function') viewerText();
  const pre = $('#vbody'); pre.className = 'log'; pre.textContent = text;
  showPane('viewer'); $('#stage').scrollTop = toEnd ? $('#stage').scrollHeight : 0;
}
// confirmación en línea (sin confirm() del navegador): el ✕ se convierte en «¿borrar? sí · no»
function inlineConfirm(el, label, onYes) {
  const prev = el.innerHTML; el.classList.add('ask');
  el.innerHTML = `<span class="q">${esc(label)}</span> <span class="yes">sí</span> · <span class="no">no</span>`;
  const restore = () => { el.innerHTML = prev; el.classList.remove('ask'); };
  el.querySelector('.yes').onclick = (ev) => { ev.stopPropagation(); onYes(); };
  el.querySelector('.no').onclick = (ev) => { ev.stopPropagation(); restore(); };
  setTimeout(() => { if (el.classList.contains('ask')) restore(); }, 6000);
}
const debounces = {};
function debounce(key, fn, ms) { clearTimeout(debounces[key]); debounces[key] = setTimeout(fn, ms); }
function fmtWhen(ts) { if (!ts) return '—'; return new Date(ts * 1000).toLocaleString(undefined, { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }); }
function fmtIso(s) { return String(s || '').replace('T', ' ').replace('Z', ''); }
function fmtOff(sec) { const a = Math.abs(sec), h = Math.floor(a / 3600), m = Math.floor((a % 3600) / 60); return (sec < 0 ? '-' : '+') + String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0'); }
function hl(s, q) { const t = esc(s); if (!q) return t; const i = t.toLowerCase().indexOf(q.toLowerCase()); return i < 0 ? t : t.slice(0, i) + '<mark>' + t.slice(i, i + q.length) + '</mark>' + t.slice(i + q.length); }
// portada cuando no hay conversación
function empty() {
  const name = (cfg.workspace || '').split(/[\\/]/).filter(Boolean).pop() || 'workspace';
  log.classList.add('hero');
  log.innerHTML = `<div class="empty">
    <h1>${esc(name)}</h1>
    <p class="lead">Un agente con herramientas acotadas a este proyecto. Vos pedís; él lee, busca, edita y corre comandos — y cada paso queda a la vista.</p>
    <div class="grid">
      <div class="card"><h3>Probá</h3>
        <p><span class="try">Explicame la estructura de este proyecto</span></p>
        <p><span class="try">¿Dónde está el punto de entrada y qué hace?</span></p>
        <p><span class="try">Buscá TODOs y proponé un plan para resolverlos</span></p>
        <p><span class="try">Corré los tests y contame qué falla</span></p></div>
      <div class="card"><h3>Agentes</h3>
        <p><span class="k">build</span> edita y ejecuta (por defecto)</p>
        <p><span class="k">plan</span> solo lectura: investiga y propone</p>
        <p><span class="k">review</span> lee y corre tests, no edita</p>
        <p><span class="k">explore</span> localiza código</p></div>
      <div class="card"><h3>Qué puede tocar</h3>
        <p>Solo archivos dentro de <code>${esc(name)}/</code>.</p>
        <p>Comandos peligrosos (<code>rm -rf</code>, <code>git push --force</code>, <code>sudo</code>…) según el selector <span class="k">permisos</span>: preguntar, permitir todo o denegar.</p>
        <p>Lo destructivo del sistema se bloquea siempre.</p></div>
      <div class="card"><h3>Cómo lo ve el modelo</h3>
        <p>Cada tool y su resultado — errores y rechazos incluidos — queda en el historial y se le reenvía en cada turno.</p>
        <p>Hacé clic en un archivo del panel de archivos para verlo. Un mensaje que empieza con <code>!</code> lo corrés vos, sin el modelo.</p></div>
    </div><p class="plughint" id="plugHint" hidden></p></div>`;
  log.querySelectorAll('.try').forEach(el => el.onclick = () => { $('#in').value = el.textContent; $('#in').focus(); });
  if (typeof paintPlugHint === 'function') paintPlugHint();
}
