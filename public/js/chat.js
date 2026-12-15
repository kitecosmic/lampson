// chat.js — el composer (texto + imágenes), el envío por SSE y el pintado de cada evento del loop
// ---- imágenes pegadas / arrastradas al composer ----
// Se reducen en el navegador (lado mayor ≤ 1568 px, el límite útil de los modelos con visión) y viajan como
// base64 en el POST; PNG si sigue liviano (capturas con texto), JPEG si no. Máximo 4 por mensaje.
let attachments = []; // [{media_type, data(base64), preview(dataURL), bytes}]
const MAX_IMAGES = 4, MAX_SIDE = 1568;
function fmtBytes(n) { return n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.round(n / 1024) + ' KB'; }
async function shrinkImage(file) {
  const url = URL.createObjectURL(file); const img = new Image();
  await new Promise((ok, ko) => { img.onload = ok; img.onerror = ko; img.src = url; }); URL.revokeObjectURL(url);
  const scale = Math.min(1, MAX_SIDE / Math.max(img.width, img.height));
  const c = document.createElement('canvas'); c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  let dataUrl = c.toDataURL('image/png'); let type = 'image/png';
  if (dataUrl.length > 1.4 * 1048576) { dataUrl = c.toDataURL('image/jpeg', 0.85); type = 'image/jpeg'; }
  const data = dataUrl.slice(dataUrl.indexOf(',') + 1);
  return { media_type: type, data, preview: dataUrl, bytes: Math.round(data.length * 0.75), w: c.width, h: c.height };
}
function paintAttach() {
  const box = $('#attach'); box.innerHTML = '';
  if (attachments.length && cfg.vision === false) { const w = document.createElement('div'); w.className = 'novision'; w.textContent = `${cfg.provider} · ${cfg.model} no acepta imágenes: el modelo recibirá solo una nota. Cambiá a un modelo con visión (clic en el modelo, arriba) para que la vea.`; box.appendChild(w); }
  attachments.forEach((a, i) => { const d = document.createElement('div'); d.className = 'th'; d.title = `${a.w}×${a.h} · ${a.media_type} · ${fmtBytes(a.bytes)}`; d.innerHTML = `<img src="${a.preview}" alt=""><span class="rm" title="quitar">✕</span><span class="sz">${fmtBytes(a.bytes)}</span>`; d.querySelector('.rm').onclick = () => { attachments.splice(i, 1); paintAttach(); }; box.appendChild(d); });
}
async function addImages(files) {
  for (const f of files) {
    if (!f.type.startsWith('image/')) continue;
    if (attachments.length >= MAX_IMAGES) { add('meta', `máximo ${MAX_IMAGES} imágenes por mensaje`); break; }
    try { attachments.push(await shrinkImage(f)); } catch (e) { add('denied', 'no pude leer la imagen: ' + esc(e.message)); }
  }
  paintAttach(); $('#in').focus();
}
$('#in').addEventListener('paste', e => { const files = [...(e.clipboardData?.items || [])].filter(i => i.kind === 'file').map(i => i.getAsFile()).filter(Boolean); if (files.length) { e.preventDefault(); addImages(files); } });
const composer = document.querySelector('.composer');
composer.addEventListener('dragover', e => { e.preventDefault(); composer.classList.add('drop'); });
composer.addEventListener('dragleave', () => composer.classList.remove('drop'));
composer.addEventListener('drop', e => { e.preventDefault(); composer.classList.remove('drop'); addImages([...e.dataTransfer.files]); });
function imagesHtml(ims) { if (!ims || !ims.length) return ''; return '<div class="ims">' + ims.map(im => `<div class="th"><img src="data:${esc(im.media_type)};base64,${im.data}" alt="imagen adjunta"></div>`).join('') + '</div>'; }
log.addEventListener('click', e => { const im = e.target.closest('.user .th img'); if (im) window.open(im.src, '_blank'); });

// ---- envío (SSE) ----
let activeRun = null;
const inputRows = new Map();
let inputSequence = 0;
function setBusy(b) {
  busy = b; $('#f').classList.toggle('busy', b); $('#send').disabled = sessionLoading;
  $('#agent').disabled = b; $('#perm').disabled = b; $('#new').disabled = false;
  $('#send').title = b ? 'enviar una corrección (Enter)' : 'enviar (Enter)';
}
function inputState(row, text, failed = false) {
  let state = row.querySelector('.input-state');
  if (!state) { state = document.createElement('small'); row.appendChild(state); }
  state.className = 'input-state' + (failed ? ' failed' : ''); state.textContent = text;
  return state;
}
async function steer(message, images, row, run) {
  const id = 'input-' + Date.now().toString(36) + '-' + (++inputSequence) + '-' + Math.random().toString(36).slice(2, 10);
  inputRows.set(id, { row, run }); inputState(row, 'pendiente · se suma al trabajo en curso');
  // Mantener el orden de escritura incluso si el usuario envía varias correcciones muy rápido.
  const post = async () => {
    try {
      const sid = await run.ready;
      const res = await fetch(BASE + '/api/chat/input', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session: sid, message, images, id }) });
      if (res.status === 409) {
        inputRows.delete(id); await run.finished;
        if (run.detached) throw new Error('la conversación cambió antes de enviar el mensaje');
        return send(message, images, row);
      }
      if (!res.ok) throw new Error('HTTP ' + res.status);
    } catch (e) {
      inputRows.delete(id);
      const state = inputState(row, 'no se pudo enviar · ' + e.message + ' ', true);
      const retry = document.createElement('button'); retry.type = 'button'; retry.textContent = 'reintentar';
      retry.onclick = () => { retry.disabled = true; send(message, images, row); }; state.appendChild(retry);
    }
  };
  run.submissions = run.submissions.then(post, post);
  return run.submissions;
}
$('#stop').onclick = async () => {
  const run = activeRun; if (!run || run.stopping) return;
  run.stopping = true; $('#stop').disabled = true;
  try {
    const sid = await run.ready;
    await run.submissions;
    const res = await fetch(BASE + '/api/chat/stop', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session: sid }) });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    run.thinking.querySelector('span:last-child').textContent = 'deteniendo al terminar la operación actual…';
  } catch (e) { add('meta', 'no se pudo detener: ' + esc(e.message)); run.stopping = false; $('#stop').disabled = false; }
};
function createRun() {
  let resolveSid, rejectSid, finish;
  const run = { ready: new Promise((ok, no) => { resolveSid = ok; rejectSid = no; }), finished: new Promise(ok => { finish = ok; }), submissions: Promise.resolve(), session: null, runId: null, cursor: 0, done: false, detached: false, controller: null, rejectSid, finish };
  run.resolveSid = sid => { run.session = sid; resolveSid(sid); };
  run.ready.catch(() => {}); activeRun = run;
  setBusy(true); $('#stop').disabled = false; pending = null;
  run.thinking = add('working', '<span class="dot"></span><span>iniciando conversación…</span>');
  return run;
}
function detachChat() {
  const run = activeRun; if (!run) return;
  run.detached = true; if (run.controller) run.controller.abort();
  run.rejectSid(new Error('cambiaste de conversación')); run.finish(); run.thinking.remove();
  for (const [id, item] of inputRows) if (item.run === run) inputRows.delete(id);
  activeRun = null; pending = null; setBusy(false);
}
async function followRun(run, initialRequest) {
  let retry = 0, request = initialRequest;
  try {
    while (!run.done && !run.detached && activeRun === run) {
      try {
        run.controller = new AbortController();
        if (request) {
          const admitted = await fetch(BASE + '/api/chat/start', { ...request, signal: run.controller.signal }); request = null;
          if (!admitted.ok) throw new Error('HTTP ' + admitted.status);
          const started = await admitted.json(); if (run.detached) break;
          run.resolveSid(started.session); run.runId = started.run;
          selectSession(started.session, 'replace'); continue;
        }
        const res = await fetch(BASE + '/api/chat/events?session=' + encodeURIComponent(run.session) + '&run=' + encodeURIComponent(run.runId) + '&after=' + run.cursor, { signal: run.controller.signal });
        if (!res.ok || !res.body) throw new Error('HTTP ' + res.status);
        const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = '';
        while (!run.detached && activeRun === run) {
          const { value, done } = await reader.read(); if (done) break;
          buf += dec.decode(value, { stream: true });
          let i; while ((i = buf.indexOf('\n\n')) >= 0) {
            const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
            if (!run.detached && activeRun === run) handle(chunk, run.thinking);
          }
        }
        if (run.needsSnapshot) {
          const sid = run.session; detachChat(); await openSession(sid, 'replace');
          add('meta', 'La ejecución ya no está activa. Se recuperó la conversación guardada.'); return;
        }
        if (run.done || run.detached) break;
        if (!run.runId || !run.session) throw new Error('la conexión terminó antes de confirmar la sesión');
      } catch (e) {
        if (run.detached) break;
        if (!run.runId || !run.session) throw e;
        if (e.message === 'HTTP 404') {
          // El servidor pudo reiniciarse: volver al historial persistido, sin relanzar el agente.
          const sid = run.session; detachChat(); await openSession(sid, 'replace');
          add('meta', 'La ejecución ya no está activa. Se recuperó la conversación guardada.'); return;
        }
      }
      if (!run.done && !run.detached) {
        run.thinking.querySelector('span:last-child').textContent = 'reconectando con la conversación…';
        await new Promise(ok => setTimeout(ok, Math.min(1000 * ++retry, 5000)));
      }
    }
  } catch (e) { if (!run.detached) add('meta', '‼ ' + esc(e.message)); }
  finally {
    run.rejectSid(new Error('el turno terminó antes de abrir la sesión'));
    run.thinking.remove(); run.finish();
    if (activeRun === run) {
      activeRun = null; setBusy(false); $('#stop').disabled = false;
      loadSessions(); loadTree(); loadProcs(); loadMemory(); loadAgents();
    }
  }
}
function attachChat(sid, runId, queued = []) {
  const run = createRun(); run.resolveSid(sid); run.runId = runId;
  run.thinking.querySelector('span:last-child').textContent = 'recuperando el trabajo en curso…';
  for (const it of queued) {
    const row = add('user', esc(it.text) + imagesHtml(it.images));
    inputRows.set(it.id, { row, run }); inputState(row, 'pendiente · se suma al trabajo en curso');
  }
  return followRun(run, null);
}
async function send(message, suppliedImages, suppliedRow, options = {}) {
  const images = suppliedImages || attachments.map(a => ({ media_type: a.media_type, data: a.data, w: a.w, h: a.h }));
  if (!suppliedImages) { attachments = []; paintAttach(); }
  if (log.querySelector('.empty')) { log.innerHTML = ''; log.classList.remove('hero'); }
  const row = suppliedRow || add('user', esc(message) + imagesHtml(images));
  if (busy && activeRun) return steer(message, images, row, activeRun);
  const oldState = row.querySelector('.input-state'); if (oldState) oldState.remove();
  const run = createRun();
  run.onEvent = options.onEvent;
  return followRun(run, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session, message, agent: $('#agent').value || 'build', permission: $('#perm').value || 'ask', images, voice: options.voice === true }) });
}
let pending = null;
function resultHtml(out, bad) { return `<details><summary class="${bad ? 'bad' : ''}">${esc(out.split('\n')[0].slice(0, 140))} <span style="color:var(--ink-3)">(${out.length} chars)</span></summary><pre>${esc(out)}</pre></details>`; }
function handle(chunk, thinking) {
  const data = chunk.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).join('\n'); if (!data) return;
  let ev; try { ev = JSON.parse(data); } catch { return; }
  const k = ev.kind, d = ev.data;
  if (activeRun && ev.run) {
    if (activeRun.runId === ev.run && ev.seq <= activeRun.cursor) return;
    activeRun.runId = ev.run; activeRun.cursor = ev.seq;
  }
  if (k === 'session') { if (activeRun) activeRun.resolveSid(d); const changed = d !== session; selectSession(d, 'replace'); thinking.querySelector('span:last-child').textContent = 'pensando…'; if (changed) loadTodo(); }
  else if (k === 'run_missing') { if (activeRun) activeRun.needsSnapshot = true; }
  else if (k === 'user_input') { if (!inputRows.has(d.id)) add('user', esc(d.text) + imagesHtml(d.images)); }
  else if (k === 'input_applied') { const item = inputRows.get(d.id); if (item) { inputState(item.row, 'incorporado'); inputRows.delete(d.id); } }
  else if (k === 'tool_skipped') { add('step', `<span class="ic">↷</span>${cmdHtml(describe(d.call))}<span class="denied"> no ejecutada</span>`); }
  else if (k === 'assistant') add('assistant', md(d));
  else if (k === 'tool_call') { thinking.querySelector('span:last-child').textContent = 'ejecutando ' + esc(d.name) + '…'; pending = add('step', `<span class="ic">⚙</span>${cmdHtml(describe(d))}`); wireMore(pending); if (d.name === 'process') setTimeout(loadProcs, 2500); if (d.name === 'delegate') { setTimeout(loadAgents, 800); setTimeout(loadAgents, 4000); } if (d.name === 'todo') setTimeout(loadTodo, 300); if (d.name === 'plugin') setTimeout(loadPlugins, 300); if (d.name === 'lsp') setTimeout(loadLsp, 1500); }
  else if (k === 'inbox') { add('meta', '✉ ' + esc(String(d).split('\n')[0].slice(0, 160))); loadAgents(); }
  else if (k === 'file_diff') { add('step', `<details class="file-diff"><summary>${esc(d.path)} · cambios${d.truncated ? ' (vista parcial)' : ''}</summary><pre>${esc(d.diff || '')}</pre></details>`); }
  else if (k === 'tool_result') { const out = String(d.output); const bad = /^(ERROR|DENIED)/.test(out); const skipped = /^NOT RUN:/.test(out);
    if (!bad && d.call && /^(write|edit|bash|process|delegate|plugin|skill)$/.test(d.call.name)) { treeChanged(); edTouched(/^(write|edit)$/.test(d.call.name) ? (d.call.args || {}).path : ''); }
    if (d.call && d.call.name === 'schedule') { setTimeout(loadSched, 300); if (/^scheduled '/.test(out)) setSec('sched', true); }
    // plugin recién creado: avisar en el chat con un acceso directo al switch (el modelo no sabe cómo se enciende en esta UI)
    if (d.call && d.call.name === 'plugin' && /^plugin '([^']+)' created/.test(out)) { const nm = out.match(/^plugin '([^']+)' created/)[1]; const m = add('meta', `☼ plugin <b>${esc(nm)}</b> creado — está apagado: <a href="#" class="plugingo">encenderlo en «plugins»</a>`); m.querySelector('.plugingo').onclick = (ev) => { ev.preventDefault(); openPlugins(nm); }; $('#plugins').classList.add('new'); setTimeout(() => $('#plugins').classList.remove('new'), 4000); }
    const el = pending || add('step', '<span class="ic">→</span>'); pending = null; thinking.querySelector('span:last-child').textContent = 'pensando…'; const ic = el.querySelector('.ic'); if (ic) { ic.textContent = skipped ? '↷' : (bad ? '✗' : '✓'); ic.className = 'ic ' + (bad ? 'bad' : 'ok'); } el.insertAdjacentHTML('beforeend', resultHtml(out, bad)); }
  else if (k === 'approval_request') { const el = add('approval', `<div class="card"><div class="why">⚠ ${esc(d.why)}</div><code>${esc(describe({name: d.name, args: d.args}))}</code><div class="btns"><button class="primary" data-ok="1">Permitir</button><button data-ok="0">Denegar</button></div></div>`); el.querySelectorAll('button').forEach(b => b.onclick = async () => { el.querySelectorAll('button').forEach(x => x.disabled = true); await api(BASE + '/api/approve', { id: d.id, decision: b.dataset.ok === '1' }); }); el.dataset.id = d.id; }
  else if (k === 'approval_result') { const el = [...log.querySelectorAll('.approval')].find(x => x.dataset.id === d.id); if (el) el.querySelector('.btns').innerHTML = d.approved ? '<span style="color:var(--str)">✓ permitido</span>' : (d.timeout ? '<span class="denied">✗ sin respuesta, denegado</span>' : '<span class="denied">✗ denegado</span>'); }
  else if (k === 'mode') { $('#agent').value = d.agent; $('#perm').value = d.permission; if (d.has_key === false) { add('denied', `‼ no hay API key para ${esc(d.provider)} — cargala en la ventana de modelo (clic en «${esc(d.provider)} · ${esc(d.model)}» arriba)`); } }
  else if (k === 'tool_denied') { const el = pending || add('step', '<span class="ic">✗</span>'); el.insertAdjacentHTML('beforeend', `<span class="denied"> ✗ ${esc(d.reason)}</span>`); }
  // el hint de "modelo inválido" solo cuando el error realmente habla de eso
  else if (k === 'error') { add('denied', '‼ ' + esc(d)); if (/(invalid|unknown|no such|not exist|not found|unsupported).{0,30}model|model.{0,30}(invalid|unknown|does not exist|not found|unsupported)/i.test(String(d))) add('meta', `el proveedor rechazó el nombre del modelo (${esc(cfg.model || '')}) — clic en «${esc(cfg.provider || '')} · ${esc(cfg.model || '')}» arriba: la lista de modelos válidos aparece al elegir el proveedor`); }
  else if (k === 'compact') add('meta', '⧗ compactando contexto (~' + d.before + ' tokens)');
  else if (k === 'done') { if (activeRun) activeRun.done = true; if (d.stopped !== 'user_command') add('meta', `${d.steps} paso${d.steps === 1 ? '' : 's'} · ${d.usage.input + d.usage.output} tokens · ${d.stopped}`); }
  activeRun?.onEvent?.(k, d);
  log.appendChild(thinking); $('#stage').scrollTop = $('#stage').scrollHeight;
}
$('#f').onsubmit = e => { e.preventDefault(); const t = $('#in').value.trim(); if (sessionLoading || (!t && !attachments.length)) return; $('#in').value = ''; send(t || '(imagen adjunta)'); };
$('#in').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#f').requestSubmit(); } });
$('#in').addEventListener('input', () => { const t = $('#in'); t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight, 220) + 'px'; });
