// node --test tests/chat-links.test.js; requires Playwright + Chrome.
// PLAYWRIGHT_MODULE_PATH supports a separately installed Playwright package.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright');
const root = path.join(__dirname, '../public');
let browser, page;
before(async () => {
  browser = await chromium.launch({ channel: process.env.CHAT_TEST_BROWSER || 'chrome', headless: true });
  page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.route('http://lampson.test/**', route => {
    const name = new URL(route.request().url()).pathname;
    if (name === '/') return route.fulfill({ contentType: 'text/html', body: '<meta charset="utf-8"><div id="stage"><div id="log" class="msg assistant"></div><div id="viewer"><div id="vpath"></div><div id="vbody"></div></div><div id="termpane"></div></div><textarea id="eta" style="height:100px;line-height:20px"></textarea>' });
    const file = path.join(root, name);
    return route.fulfill({ path: file, contentType: file.endsWith('.css') ? 'text/css' : 'text/javascript' });
  });
  await page.goto('http://lampson.test/');
  for (const file of ['vendor/marked.umd.js', 'vendor/purify.min.js', 'vendor/highlight.min.js', 'js/core.js', 'js/markdown.js']) await page.addScriptTag({ url: 'http://lampson.test/' + file });
  for (const file of ['css/tokens.css', 'css/chat.css']) await page.addStyleTag({ url: 'http://lampson.test/' + file });
  await page.evaluate(() => { window.openFile = (...args) => { window.opened = args; }; cfg.workspace = 'C:/projects/demo'; });
});
after(async () => { if (browser) await browser.close(); });
async function render(text) { return page.evaluate(text => { log.innerHTML = md(text); return log.innerHTML; }, text); }
test('GFM: emphasis, nested lists, quotes, aligned tables and tasks', async () => {
  await render('*Warm intros* y **fuerte** y ~~viejo~~\n\n> cita\n\n- padre\n  - hijo\n\n- [x] listo\n\n| Nombre | Valor |\n| --- | ---: |\n| A | 12 |');
  for (const selector of ['em', 'strong', 'del', 'blockquote', 'ul ul', 'input:checked:disabled', '.chat-table table']) assert.equal(await page.locator('#log ' + selector).count(), 1, selector);
  assert.equal(await page.locator('#log td[align="right"]').textContent(), '12');
});
test('URLs and Markdown links preserve punctuation and query parameters', async () => {
  await render('http://127.0.0.1:8777 — dashboard\n\n[sitio](https://example.com/?a=1&b=2)\n\n(https://example.com/a(b)).');
  assert.equal(await page.locator('a').count(), 3);
  assert.equal(await page.locator('a').nth(0).getAttribute('href'), 'http://127.0.0.1:8777');
  assert.equal(await page.locator('a').nth(1).getAttribute('href'), 'https://example.com/?a=1&b=2');
  assert.equal(await page.locator('a').nth(2).getAttribute('href'), 'https://example.com/a(b)');
  assert.equal(await page.locator('a').nth(0).getAttribute('rel'), 'noopener noreferrer');
});
test('files retain line/column, normalize workspace paths and avoid nested links', async () => {
  await render('`src/app.js:12:3`, README.md y [**archivo**](workspace/src/app.js#L8). `C:\\projects\\demo\\src\\app.js`');
  assert.equal(await page.locator('[data-chat-file]').count(), 4);
  assert.equal(await page.locator('a a').count(), 0);
  await page.locator('a').first().click();
  assert.deepEqual(await page.evaluate(() => window.opened), ['src/app.js', null, { line: 12, column: 3 }]);
  await page.locator('a').nth(2).click();
  assert.deepEqual(await page.evaluate(() => window.opened), ['src/app.js', null, { line: 8, column: 1 }]);
});
test('fenced code copies exactly and displays its language', async () => {
  const code = 'const x = "<hello>";\nhttp://localhost:8777 README.md';
  const html = await render('```js\n' + code + '\n```');
  assert.equal(await page.getByRole('button', { name: 'Copiar código' }).count(), 1, html);
  assert.equal(await page.locator('pre code').textContent(), code);
  assert.equal(await page.locator('pre a').count(), 0);
  assert.equal(await page.locator('.chat-code-bar span').textContent(), 'js');
  // Exercise the HTTP fallback without modifying the system clipboard.
  await page.evaluate(() => { document.execCommand = () => { window.copied = document.activeElement.value; return true; }; });
  await page.getByRole('button', { name: 'Copiar código' }).click();
  assert.equal(await page.evaluate(() => window.copied), code);
  assert.equal(await page.locator('[data-copy-code]').textContent(), 'Copiado');
});
test('commands, traversal, raw HTML and executable links stay inert', async () => {
  await render('`python server.py` y `../secret.json`\n\n[click](javascript:alert(1))\n\n<img src=x onerror=alert(1)>\n\n<script>alert(1)</script>\n\n<button data-copy-code onclick="alert(1)">fake</button>');
  assert.equal(await page.locator('#log a, #log img, #log script, #log button').count(), 0);
  assert.match(await page.locator('#log').textContent(), /<img/);
});
test('mobile scrolls wide tables and code inside the message', async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  await render('| A | B | C | D | E |\n|---|---|---|---|---|\n| 1 | 2 | 3 | 4 | 5 |\n\n```txt\n' + 'x'.repeat(200) + '\n```');
  const sizes = await page.evaluate(() => ({ width: innerWidth, body: document.documentElement.scrollWidth, table: document.querySelector('.chat-table').scrollWidth, tableBox: document.querySelector('.chat-table').clientWidth }));
  assert.ok(sizes.body <= sizes.width, JSON.stringify(sizes));
  assert.ok(sizes.table > sizes.tableBox, JSON.stringify(sizes));
  await page.setViewportSize({ width: 1280, height: 800 });
});
test('editor jumps to line/column and clamps out-of-range positions', async () => {
  const source = fs.readFileSync(path.join(root, 'js/editor.js'), 'utf8');
  const fn = source.slice(source.indexOf('function edGoTo('), source.indexOf('function edStash('));
  await page.addScriptTag({ content: 'const eta = document.querySelector("#eta"); function edSync() {}\n' + fn });
  const result = await page.evaluate(() => {
    eta.value = 'first\nsecond\nthird'; edGoTo(2, 3);
    const offset = eta.selectionStart; edGoTo(999, 999);
    return { offset, end: eta.selectionStart, length: eta.value.length };
  });
  assert.equal(result.offset, 8); assert.equal(result.end, result.length);
});
