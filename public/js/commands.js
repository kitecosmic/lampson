// Chat actions stay local; only /compact starts a serialized server operation.
const CHAT_COMMANDS = [
  { name: '/comprimir', aliases: ['/compact'], label: 'Comprimir el contexto ahora', run: () => {
    if (busy) return add('meta', 'Esperá a que termine la ejecución para comprimir el contexto.');
    if (!session) return add('meta', 'Todavía no hay una conversación para comprimir.');
    return send('/compact', []);
  } },
  { name: '/contexto', label: 'Elegir cuándo comprimir · 80k a 1M', run: () => openCfg('general') },
  { name: '/config', label: 'Abrir configuración', run: () => openCfg('general') },
  { name: '/modelo', label: 'Cambiar proveedor o modelo', run: () => openCfg('provider') },
  { name: '/nuevo', label: 'Abrir una conversación nueva', run: () => newConversation() },
  { name: '/detener', label: 'Detener la ejecución actual', run: () => $('#stop').click() },
  { name: '/ayuda', label: 'Ver los comandos disponibles', run: () => add('meta', CHAT_COMMANDS.map(c => esc(c.name + ' — ' + c.label)).join('<br>')) }
];
(() => {
  const input = $('#in'), menu = $('#chatCommands'), form = $('#f');
  let matches = [], selected = 0;
  function close() { menu.hidden = true; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); }
  function execute(command) {
    close(); input.value = ''; input.dispatchEvent(new Event('input', { bubbles: true }));
    Promise.resolve(command.run()).catch(e => add('denied', esc(e.message)));
  }
  function render(reset = true) {
    const q = input.value.trim().toLowerCase();
    if (!q.startsWith('/') || /\s/.test(q)) return close();
    matches = CHAT_COMMANDS.filter(c => [c.name, ...(c.aliases || [])].some(n => n.startsWith(q)));
    if (!matches.length) return close();
    selected = reset ? 0 : (selected + matches.length) % matches.length;
    menu.innerHTML = matches.map((c, i) => `<button type="button" id="chat-command-${i}" role="option" aria-selected="${i === selected}" data-command="${i}"><strong>${esc(c.name)}</strong><span>${esc(c.label)}</span></button>`).join('');
    menu.hidden = false; input.setAttribute('aria-expanded', 'true'); input.setAttribute('aria-activedescendant', 'chat-command-' + selected);
  }
  input.addEventListener('input', () => render());
  input.addEventListener('keydown', e => {
    if (e.isComposing || menu.hidden) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); close(); }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); e.stopImmediatePropagation(); selected += e.key === 'ArrowDown' ? 1 : -1; render(false); }
    if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') { e.preventDefault(); e.stopImmediatePropagation(); execute(matches[selected]); }
  }, true);
  menu.addEventListener('mousedown', e => e.preventDefault());
  menu.addEventListener('click', e => { const b = e.target.closest('[data-command]'); if (b) execute(matches[Number(b.dataset.command)]); });
  input.addEventListener('blur', close);
  form.addEventListener('submit', e => {
    const text = input.value.trim(); if (!text.startsWith('/')) return;
    e.preventDefault(); e.stopImmediatePropagation();
    const c = CHAT_COMMANDS.find(c => [c.name, ...(c.aliases || [])].includes(text.toLowerCase()));
    if (c) execute(c); else add('meta', 'Comando desconocido. Escribí / para ver las opciones.');
  }, true);
})();
