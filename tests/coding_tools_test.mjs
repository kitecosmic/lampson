// Real filesystem and separate backend processes, all in an isolated temporary workspace.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'lampson-coding-tools-'));
const workspace = path.join(sandbox, 'workspace'); fs.mkdirSync(workspace);
const helper = path.join(root, 'lib/tools/fs-native.js');
const file = p => path.join(workspace, p);
function put(p, content) { fs.mkdirSync(path.dirname(file(p)), { recursive: true }); fs.writeFileSync(file(p), content); }
function get(p) { return fs.readFileSync(file(p), 'utf8'); }
let checks = 0;
function check(value, message) { assert.ok(value, message); checks++; }
function call(op, args = {}, owner = 'a') {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [helper], { cwd: sandbox, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', b => { out += b; }); child.stderr.on('data', b => { err += b; }); child.on('error', reject);
    child.on('close', () => { try { const result = JSON.parse(out); if (result.ok) resolve(result); else { const e = new Error(result.error); e.changes = result.changes; reject(e); } } catch (e) { reject(new Error(e.message + (err ? '\n' + err.slice(-2000) : ''))); } });
    child.stdin.end(JSON.stringify({ op, owner, ...args, ...(args.path ? { path: 'workspace/' + args.path } : {}) }) + '\n');
  });
}
const read = (p, args = {}, owner = 'a') => call('read', { path: p, ...args }, owner);
const write = (p, content, owner = 'a') => call('write', { path: p, content }, owner);
const edit = (p, before, after, extra = {}, owner = 'a') => call('edit', { path: p, old_string: before, new_string: after, ...extra }, owner);
async function refuses(fn, code) { await assert.rejects(fn, new RegExp(code)); checks++; }
try {
  put('observed.txt', 'first\nimportant unseen content\nthird\n');
  await refuses(() => write('observed.txt', 'oops'), 'FS_NOT_OBSERVED');
  const first = await read('observed.txt', { limit: 1 });
  check(first.text.includes('1: first') && first.text.includes('offset=2'), 'numbered partial read includes exact continuation');
  await refuses(() => write('observed.txt', 'oops'), 'FS_PARTIAL_READ');
  await refuses(() => edit('observed.txt', 'unseen', 'lost'), 'FS_UNSEEN_REGION');
  await refuses(() => write('observed.txt', 'oops', 'b'), 'FS_NOT_OBSERVED');
  await read('observed.txt', { offset: 2 });
  await write('observed.txt', 'complete\n'); check(get('observed.txt') === 'complete\n', 'contiguous pages authorize complete overwrite');
  put('region.txt', 'one\ntwo\n'); await read('region.txt', { limit: 1 });
  await edit('region.txt', 'one', 'ONE'); check(get('region.txt') === 'ONE\ntwo\n', 'partial observation authorizes a targeted edit');
  await refuses(() => write('region.txt', 'replacement'), 'FS_PARTIAL_READ');
  await read('region.txt'); put('region.txt', 'external change\n');
  await refuses(() => edit('region.txt', 'external', 'lost'), 'FS_STALE_VERSION');
  put('edit.txt', 'same same'); await read('edit.txt');
  await refuses(() => edit('edit.txt', '', 'X', { replace_all: true }), 'FS_EMPTY_SEARCH');
  await refuses(() => edit('edit.txt', 'same', 'same'), 'FS_NO_CHANGE');
  await refuses(() => edit('edit.txt', 'same', 'changed'), 'FS_AMBIGUOUS_EDIT');
  check(get('edit.txt') === 'same same', 'all invalid edits leave bytes unchanged');
  await edit('edit.txt', 'same', 'changed', { replace_all: true }); check(get('edit.txt') === 'changed changed', 'valid edit works after failure and releases its lock');
  put('mixed.txt', '\ufefffirst\r\nsecond\nthird\r\n'); await read('mixed.txt');
  await edit('mixed.txt', 'first\nsecond', 'uno\ndos');
  check(get('mixed.txt') === '\ufeffuno\r\ndos\nthird\r\n', 'BOM and mixed line endings survive LF-based editing');
  await edit('mixed.txt', '\r\n', '\n', { replace_all: true });
  check(get('mixed.txt') === '\ufeffuno\ndos\nthird\n', 'intentional line-ending edit changes exact bytes');
  put('long.txt', 'a'.repeat(4500) + 'TAIL');
  const long = await read('long.txt'); check(long.text.includes('column=2001') && !long.text.includes('TAIL'), 'long-line output has column continuation');
  await refuses(() => edit('long.txt', 'TAIL', 'END'), 'FS_UNSEEN_REGION');
  await read('long.txt', { column: 2001 }); await read('long.txt', { column: 4001 });
  await write('long.txt', 'fully observed\n'); check(get('long.txt') === 'fully observed\n', 'column pages merge complete coverage');
  put('unicode.txt', 'a'.repeat(1999) + '🙂' + 'TAIL');
  const unicode = await read('unicode.txt');
  check(unicode.text.includes('column=2000') && !unicode.text.includes('\ufffd'), 'long-line continuation never splits a Unicode surrogate pair');
  check((await read('unicode.txt', { column: 2000 })).text.includes('🙂TAIL'), 'Unicode continuation retrieves the whole character');
  await refuses(() => read('long.txt', { offset: 0 }), 'FS_INVALID_ARGUMENT');
  await refuses(() => read('long.txt', { limit: 2001 }), 'FS_INVALID_ARGUMENT');
  put('binary.dat', Buffer.from([0xff, 0x00, 0x10]));
  await refuses(() => read('binary.dat'), 'FS_BINARY');
  put('concurrent.txt', 'old\n'); await read('concurrent.txt', {}, 'a'); await read('concurrent.txt', {}, 'b');
  const race = await Promise.allSettled([edit('concurrent.txt', 'old', 'one', {}, 'a'), edit('concurrent.txt', 'old', 'two', {}, 'b')]);
  check(race.filter(r => r.status === 'fulfilled').length === 1 && race.some(r => r.status === 'rejected' && /FS_STALE_VERSION/.test(r.reason.message)), 'independent processes serialize and reject the stale competing edit');
  put('src/a/b/c/d/e/f/g/h/i/deep.ts', 'DEEP\n');
  check((await call('find', { path: '.', pattern: 'src/**/*.ts' })).text.includes('deep.ts'), 'glob reaches directories beyond the old depth-eight limit');
  put('src/unit-1.ts', 'needle\ncontext\n'); put('src/unit-2.ts', 'other\n');
  check((await call('find', { path: 'src', pattern: 'unit-[12].t?' })).text.includes('unit-2.ts'), 'glob supports character classes and question marks');
  for (let i = 0; i < 510; i++) put('many/f' + String(i).padStart(3, '0') + '.ts', 'needle\n');
  const found = await call('find', { path: 'many', pattern: '*.ts' });
  check(found.text.split('\n').filter(l => l.startsWith('many/')).length === 500 && found.text.includes('offset=500'), 'find enforces the advertised cap and offers continuation');
  check((await call('find', { path: 'many', pattern: '*.ts', offset: 500 })).text.split('\n').filter(l => l.startsWith('many/')).length === 10, 'find continuation retrieves remaining results');
  put('node_modules/hidden.ts', 'needle');
  check(!(await call('find', { path: '.', pattern: '*.ts' })).text.includes('hidden.ts'), 'dependency directories are omitted by default');
  check((await call('find', { path: '.', pattern: 'hidden.ts', include_ignored: true })).text.includes('hidden.ts'), 'explicit search can include ignored directories');
  const searched = await call('grep', { path: 'src', pattern: 'NEEDLE', glob: '**/*.ts', regex: false, ignore_case: true, context: 1 });
  check(searched.text.includes('unit-1.ts:1: needle') && searched.text.includes('unit-1.ts:2: context'), 'grep filters paths, case and neighboring context');
  const matches = await call('grep', { path: 'many', pattern: 'needle', limit: 2 });
  check(matches.text.includes('offset=2') && matches.text.split('\n').filter(l => l.startsWith('many/')).length === 2, 'grep continuation has an exact bounded page');
  await refuses(() => call('grep', { path: '.', pattern: '[' }), 'SEARCH_INVALID_PATTERN');
  try {
    fs.mkdirSync(file('private')); put('private/data.txt', 'secret'); fs.mkdirSync(file('allowed'));
    fs.symlinkSync(file('private'), file('allowed/link'), process.platform === 'win32' ? 'junction' : 'dir');
    await refuses(() => read('allowed/link/data.txt', { scopes: ['allowed/**'] }), 'FS_SCOPE_DENIED');
    const outside = path.join(sandbox, 'outside'); fs.mkdirSync(outside); fs.writeFileSync(path.join(outside, 'outside.txt'), 'outside');
    fs.symlinkSync(outside, file('escape'), process.platform === 'win32' ? 'junction' : 'dir');
    await refuses(() => read('escape/outside.txt'), 'FS_OUTSIDE_WORKSPACE');
  } catch (e) { if (!['EPERM', 'EACCES'].includes(e.code)) throw e; }
  put('patch/a.txt', 'alpha\n'); put('patch/b.txt', 'beta\n'); put('patch/d.txt', 'delete me\n');
  for (const p of ['a', 'b', 'd']) await read('patch/' + p + '.txt');
  await call('patch', { patch_text: '*** Begin Patch\n*** Update File: patch/a.txt\n@@\n-alpha\n+ALPHA\n*** Update File: patch/b.txt\n*** Move to: patch/moved.txt\n@@\n-beta\n+BETA\n*** Add File: patch/new.txt\n+new\n*** Delete File: patch/d.txt\n*** End Patch' });
  check(get('patch/a.txt') === 'ALPHA\n' && get('patch/moved.txt') === 'BETA\n' && get('patch/new.txt') === 'new\n' && !fs.existsSync(file('patch/b.txt')) && !fs.existsSync(file('patch/d.txt')), 'one patch adds, edits, deletes and moves files');
  put('patch/fail.txt', 'unchanged\n'); await read('patch/fail.txt');
  await refuses(() => call('patch', { patch_text: '*** Begin Patch\n*** Update File: patch/fail.txt\n@@\n-unchanged\n+CHANGED\n*** Update File: patch/missing.txt\n@@\n-no\n+yes\n*** End Patch' }), 'FS_NOT_FOUND');
  check(get('patch/fail.txt') === 'unchanged\n', 'a later validation failure prevents every earlier publication');
  put('patch/hunks.txt', 'first\nmiddle\nlast\n'); await read('patch/hunks.txt');
  await call('patch', { patch_text: '*** Begin Patch\n*** Update File: patch/hunks.txt\n@@\n-first\n+last\n@@\n-last\n+FINAL\n*** End Patch' });
  check(get('patch/hunks.txt') === 'last\nmiddle\nFINAL\n', 'multiple hunks match the original snapshot rather than earlier replacements');
  await refuses(() => call('patch', { patch_text: '*** Begin Patch\n*** Add File: ../escape.txt\n+bad\n*** End Patch' }), 'FS_INVALID_PATH');
  const syntax = await write('invalid.json', '{ broken'); check(syntax.text.includes('New syntax diagnostics') && get('invalid.json') === '{ broken', 'new JSON syntax error is reported after an applied write');
  await write('valid.py', 'def broken(:\n'); check(get('valid.py').startsWith('def broken'), 'syntax checking never reverts the requested write');
  check((await write('valid.py', 'value = 1\n')).text.startsWith('wrote'), 'a later write can repair a syntax error');
  const noNew = await write('invalid.json', '{ broken '); check(!noNew.text.includes('New syntax diagnostics'), 'unchanged pre-existing parser error is not repeated');
  await write('parse-only.py', 'open("' + file('must-not-execute').replaceAll('\\', '/') + '", "w").write("bad")\n');
  check(!fs.existsSync(file('must-not-execute')), 'syntax checking does not execute project code');
  check(fs.readdirSync(path.join(sandbox, '.lampson/tool-state/locks')).length === 0, 'all operation locks are released');
  console.log(`coding_tools_test: ${checks} checks passed; isolated workspace: ${sandbox}`);
} catch (e) { console.error(e.stack); console.error('Fixture: ' + sandbox); process.exitCode = 1; }
