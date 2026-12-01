// Marked + DOMPurify are vendored: rendering needs no CDN or network connection.
let chatMarkdown;
function md(src) {
  if (typeof marked === 'undefined' || typeof DOMPurify === 'undefined') return '<p>' + esc(src) + '</p>';
  if (!chatMarkdown) {
    let inLink = false;
    const filePattern = /^(?:[A-Za-z]:[\\/])?[\w./\\-]+\.(?:syn|fsyn|md|mdx|txt|json|jsonl|csv|tsv|html?|css|[cm]?js|jsx|tsx?|py|rs|go|toml|ya?ml|xml|sql|sh|ps1|log|pdf|png|jpe?g|svg|webp|xlsx?|docx?|zip)(?::\d+(?::\d+)?|#L\d+(?:C\d+)?)?(?![\w.])/i;
    chatMarkdown = new marked.Marked({
      gfm: true, breaks: true,
      renderer: {
        html({ text }) { return esc(text); },
        link({ href, tokens }) {
          const previous = inLink; inLink = true;
          let label;
          try { label = this.parser.parseInline(tokens); } finally { inLink = previous; }
          return chatLink(label, href);
        },
        image({ text, href }) { return chatLink(esc(text || href), href); },
        codespan({ text }) {
          const label = '<code>' + esc(text) + '</code>';
          return inLink ? label : chatLink(label, text);
        },
        code({ text, lang }) {
          const language = String(lang || '').split(/\s+/)[0];
          const highlighted = typeof hlCode === 'function' ? hlCode(text, language) : esc(text);
          return '<div class="chat-code"><div class="chat-code-bar"><span>' + esc(language || 'texto') +
            '</span><button type="button" data-copy-code aria-label="Copiar código">Copiar</button></div><pre><code class="hljs">' + highlighted + '</code></pre></div>\n';
        },
        table(token) {
          return '<div class="chat-table" role="region" aria-label="Tabla" tabindex="0">' + marked.Renderer.prototype.table.call(this, token) + '</div>';
        },
      },
      extensions: [{
        name: 'chatFile', level: 'inline',
        start(src) { const m = /(?:^|[\s(])(?=(?:[A-Za-z]:[\\/])?[\w./\\-]+\.[a-z])/i.exec(src); return m ? m.index + m[0].length : undefined; },
        tokenizer(src) {
          const m = filePattern.exec(src);
          if (m && chatFilePath(m[0])) return { type: 'chatFile', raw: m[0], text: m[0] };
        },
        renderer(token) { return inLink ? esc(token.text) : chatLink(esc(token.text), token.text); },
      }],
    });
  }
  return DOMPurify.sanitize(chatMarkdown.parse(String(src ?? '')), {
    ALLOWED_TAGS: ['p', 'br', 'strong', 'b', 'em', 'i', 'del', 's', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'blockquote', 'hr', 'a', 'pre', 'code', 'span', 'div', 'button', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'input'],
    ALLOWED_ATTR: ['href', 'target', 'rel', 'class', 'type', 'disabled', 'checked', 'start', 'align', 'role', 'tabindex', 'aria-label', 'data-chat-file', 'data-chat-line', 'data-chat-column', 'data-copy-code'],
    ALLOW_DATA_ATTR: false,
  });
}
async function copyChatCode(button) {
  const code = button.closest('.chat-code').querySelector('pre code').textContent;
  try {
    if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(code);
    else {
      const field = document.createElement('textarea'); field.value = code;
      field.style.cssText = 'position:fixed;opacity:0;pointer-events:none'; document.body.appendChild(field);
      const focused = document.activeElement;
      try { field.select(); if (!document.execCommand('copy')) throw new Error('copy'); }
      finally { field.remove(); if (focused) focused.focus({ preventScroll: true }); }
    }
    button.textContent = 'Copiado';
  } catch (_) { button.textContent = 'No se pudo copiar'; }
  setTimeout(() => { button.textContent = 'Copiar'; }, 2000);
}
log.addEventListener('click', ev => {
  const button = ev.target.closest('button[data-copy-code]');
  if (button) { ev.preventDefault(); copyChatCode(button); return; }
  const link = ev.target.closest('a[data-chat-file]');
  if (!link) return;
  ev.preventDefault();
  openFile(link.dataset.chatFile, null, { line: Number(link.dataset.chatLine || 1), column: Number(link.dataset.chatColumn || 1) });
});
