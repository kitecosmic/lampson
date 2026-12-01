// Fixed filesystem backend. No shell, project imports or dynamically evaluated code.
// The Synsema wrappers supply trusted owner/scope information separately from model arguments.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { TextDecoder } = require('node:util');
const { spawnSync } = require('node:child_process');
const ROOT = fs.realpathSync(path.resolve('workspace'));
const STATE = path.resolve('.lampson', 'tool-state');
const MAX_FILE = 32 * 1024 * 1024;
const MAX_TEXT = 30000;
const ignored = new Set(['.git', 'node_modules', '.synsema', '.lampson', 'target', 'dist', 'build', 'coverage', '__pycache__', '.venv', '.next', '.netlify', '.cache', '.turbo']);
const digest = s => crypto.createHash('sha256').update(s).digest('hex');
const canonicalKey = p => process.platform === 'win32' ? p.toLowerCase() : p;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
function fail(code, message) { const e = new Error(message); e.code = code; throw e; }
function within(root, target) { const r = path.relative(root, target); return !r.startsWith('..' + path.sep) && r !== '..' && !path.isAbsolute(r); }
function canonical(p) {
  if (fs.existsSync(p)) return fs.realpathSync(p);
  const parent = path.dirname(p);
  if (parent === p) return p;
  return path.join(canonical(parent), path.basename(p));
}
function shown(p) { const spill = path.resolve('.lampson/spill'); if (within(spill, p)) return '.lampson/spill/' + path.relative(spill, p).split(path.sep).join('/'); return path.relative(ROOT, p).split(path.sep).join('/') || '.'; }
function target(raw, scopes, readOnly = false) {
  if (typeof raw !== 'string' || !raw.trim()) fail('FS_INVALID_PATH', 'path must be a non-empty string');
  if (raw.split(/[\\/]/).some(s => s === '..' || /[. ]$/.test(s) && s !== '.' || /[:]/.test(s) && !/^[a-z]:$/i.test(s) || /~\d/.test(s))) fail('FS_INVALID_PATH', 'Use a plain workspace-relative path, without parent traversal or Windows aliases.');
  const lexical = path.resolve(raw), real = canonical(lexical);
  const spill = fs.existsSync(path.resolve('.lampson/spill')) ? fs.realpathSync(path.resolve('.lampson/spill')) : path.resolve('.lampson/spill');
  if (!within(ROOT, real) && !(readOnly && within(spill, real))) fail('FS_OUTSIDE_WORKSPACE', 'path escapes the workspace through a link: ' + raw);
  if (Array.isArray(scopes) && scopes.length) {
    const allowed = scopes.some(p => {
      const recursive = p === '*' || p === '**' || /\/\*\*?$/.test(p);
      const prefix = p === '*' || p === '**' ? 'workspace' : 'workspace/' + p.replace(/\/\*\*?$/, '');
      const base = canonical(path.resolve(prefix));
      return recursive ? within(base, real) : canonicalKey(base) === canonicalKey(real);
    });
    if (!allowed) fail('FS_SCOPE_DENIED', 'canonical target is outside this tool\'s allowed paths: ' + shown(real));
  }
  return real;
}
function readText(file) {
  const info = fs.statSync(file);
  if (!info.isFile()) fail('FS_NOT_FILE', 'not a regular file: ' + shown(file));
  if (info.size > MAX_FILE) fail('FS_TOO_LARGE', 'file exceeds the 32 MiB text-tool limit; narrow the search or use a streaming command: ' + shown(file));
  const bytes = fs.readFileSync(file);
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { fail('FS_BINARY', 'not valid UTF-8 text; use an appropriate binary/image tool: ' + shown(file)); }
  if (text.includes('\0')) fail('FS_BINARY', 'binary content is not editable as text: ' + shown(file));
  return { text, version: digest(bytes), mode: info.mode };
}
function validText(text) {
  if (typeof text !== 'string' || text.includes('\0') || Buffer.from(text).toString('utf8') !== text) fail('FS_INVALID_TEXT', 'text must be valid Unicode without NUL bytes');
  return text;
}
function statePath(owner, file) {
  if (typeof owner !== 'string' || !owner) fail('FS_OWNER_REQUIRED', 'a trusted tool owner is required');
  return path.join(STATE, 'observations', digest(owner), digest(canonicalKey(file)) + '.json');
}
function observation(owner, file) { try { return JSON.parse(fs.readFileSync(statePath(owner, file), 'utf8')); } catch { return null; } }
function mergeRanges(ranges) {
  const result = [];
  for (const r of ranges.sort((a, b) => a[0] - b[0])) {
    const last = result[result.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]); else result.push([...r]);
  }
  return result;
}
function remember(owner, file, content, ranges, full = false) {
  const version = digest(Buffer.from(content));
  const prior = observation(owner, file);
  const merged = mergeRanges([...(prior?.version === version ? prior.ranges : []), ...ranges]);
  const all = full || content.length === 0 || merged.length === 1 && merged[0][0] === 0 && merged[0][1] >= content.length;
  const dest = statePath(owner, file); fs.mkdirSync(path.dirname(dest), { recursive: true });
  atomicWrite(dest, JSON.stringify({ version, full: all, ranges: merged }), 0o600);
}
function guard(owner, file, original, full = false, regions = []) {
  const seen = observation(owner, file);
  if (!seen) fail('FS_NOT_OBSERVED', 'requires reading "' + shown(file) + '" first in this agent/session: call read, then retry.');
  if (seen.version !== original.version) fail('FS_STALE_VERSION', '"' + shown(file) + '" changed on disk since you read it: read it again and merge the changes before retrying.');
  if (full && !seen.full) fail('FS_PARTIAL_READ', 'whole-file overwrite/delete/move requires a complete current read of "' + shown(file) + '". Read every page, or use edit/patch for the region you saw.');
  if (!seen.full && regions.some(([a, b]) => !seen.ranges.some(([x, y]) => x <= a && y >= b))) fail('FS_UNSEEN_REGION', 'the edit touches unread or truncated content in "' + shown(file) + '"; read that region first.');
  return seen;
}
function atomicWrite(file, content, mode) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = path.join(path.dirname(file), '.lampson-write-' + crypto.randomUUID());
  let fd;
  try {
    fd = fs.openSync(temp, 'wx', mode || 0o600);
    fs.writeFileSync(fd, content); fs.fsyncSync(fd); fs.closeSync(fd); fd = undefined;
    fs.chmodSync(temp, mode || (0o666 & ~process.umask()));
    fs.renameSync(temp, file);
  } finally { if (fd !== undefined) fs.closeSync(fd); try { fs.unlinkSync(temp); } catch {} }
}
async function locks(files, fn) {
  const held = [], start = Date.now();
  fs.mkdirSync(path.join(STATE, 'locks'), { recursive: true });
  try {
    for (const file of [...new Set(files.map(canonicalKey))].sort()) {
      const lock = path.join(STATE, 'locks', digest(file) + '.lock');
      const token = crypto.randomUUID();
      while (true) {
        try {
          const fd = fs.openSync(lock, 'wx', 0o600);
          fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, token })); fs.closeSync(fd);
          held.push({ lock, token }); break;
        } catch (e) {
          if (e.code !== 'EEXIST') throw e;
          try {
            const owner = JSON.parse(fs.readFileSync(lock, 'utf8'));
            try { process.kill(owner.pid, 0); }
            catch (alive) { if (alive.code === 'ESRCH') { fs.unlinkSync(lock); continue; } }
          } catch { try { if (Date.now() - fs.statSync(lock).mtimeMs > 30000) fs.unlinkSync(lock); } catch {} }
          if (Date.now() - start > 10000) fail('FS_LOCK_TIMEOUT', 'another mutation owns ' + shown(file) + '; wait for it to finish, then read the current file.');
          await sleep(15);
        }
      }
    }
    return await fn();
  } finally {
    for (const { lock, token } of held.reverse()) {
      try { if (JSON.parse(fs.readFileSync(lock, 'utf8')).token === token) fs.unlinkSync(lock); } catch {}
    }
  }
}
function assertVersion(file, original) {
  if (!within(ROOT, canonical(file)) && !within(path.resolve('.lampson/spill'), canonical(file))) fail('FS_OUTSIDE_WORKSPACE', 'target moved outside the workspace before publication');
  const current = fs.existsSync(file) ? readText(file).version : null;
  if (current !== (original?.version || null)) fail('FS_STALE_VERSION', 'target changed before publication: ' + shown(file) + '; read it again.');
}
function linesOf(text) {
  const lines = []; let start = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const rx = /\r\n|\n|\r/g; let m;
  while ((m = rx.exec(text))) { lines.push({ start, end: m.index, next: rx.lastIndex, eol: m[0] }); start = rx.lastIndex; }
  if (start < text.length || !lines.length) lines.push({ start, end: text.length, next: text.length, eol: '' });
  return lines;
}
function integer(value, fallback, min, max, name) {
  if (value === undefined || value === null) return fallback;
  if (!Number.isInteger(value) || value < min || value > max) fail('FS_INVALID_ARGUMENT', name + ' must be an integer between ' + min + ' and ' + max);
  return value;
}
async function read(request) {
  const file = target(request.path, request.scopes, true);
  return locks([file], () => {
    const original = readText(file), lines = linesOf(original.text);
    const offset = integer(request.offset, 1, 1, Number.MAX_SAFE_INTEGER, 'offset');
    const limit = integer(request.limit, 2000, 1, 2000, 'limit');
    const column = integer(request.column, 1, 1, Number.MAX_SAFE_INTEGER, 'column');
    if (offset > lines.length + 1) fail('FS_INVALID_RANGE', 'offset exceeds the ' + lines.length + ' lines in ' + shown(file));
    const out = [], ranges = []; let used = 0, next = null;
    for (let i = offset - 1; i < Math.min(lines.length, offset - 1 + limit); i++) {
      const l = lines[i], from = l.start + (i === offset - 1 ? column - 1 : 0);
      if (from > l.end) fail('FS_INVALID_RANGE', 'column exceeds the length of line ' + (i + 1));
      const length = Math.min(2000, l.end - from, MAX_TEXT - used - 100);
      if (length <= 0 && l.end > from) { next = { offset: i + 1, column: from - l.start + 1 }; break; }
      if (from > l.start && /[\udc00-\udfff]/.test(original.text[from] || '') && /[\ud800-\udbff]/.test(original.text[from - 1])) fail('FS_INVALID_RANGE', 'column splits a Unicode character; follow the returned continuation column');
      let end = from + Math.max(0, length);
      if (end < l.end && /[\udc00-\udfff]/.test(original.text[end]) && /[\ud800-\udbff]/.test(original.text[end - 1])) end--;
      if (end === from && l.end > from) { next = { offset: i + 1, column: from - l.start + 1 }; break; }
      const prefix = i + 1 + (from > l.start ? ':' + (from - l.start + 1) : '') + ': ';
      out.push(prefix + original.text.slice(from, end)); used += prefix.length + length + 1;
      ranges.push([from === 1 && i === 0 && original.text.charCodeAt(0) === 0xfeff ? 0 : from, end === l.end ? l.next : end]);
      if (end < l.end) { next = { offset: i + 1, column: end - l.start + 1 }; break; }
      if (i + 1 < lines.length) next = { offset: i + 2, column: 1 }; else next = null;
    }
    assertVersion(file, original);
    remember(request.owner, file, original.text, ranges);
    const header = shown(file) + ' · ' + lines.length + ' lines · showing from line ' + offset + (column > 1 ? ', column ' + column : '');
    return { text: header + '\n' + out.join('\n') + (next ? '\n[More content: read(path=' + JSON.stringify(shown(file)) + ', offset=' + next.offset + ', column=' + next.column + ')]' : '\n[End of file]') };
  });
}
function editText(source, oldString, newString, all) {
  if (typeof oldString !== 'string' || !oldString.length) fail('FS_EMPTY_SEARCH', 'old_string must not be empty; use write to create a file.');
  if (typeof newString !== 'string') fail('FS_INVALID_ARGUMENT', 'new_string must be text');
  validText(oldString); validText(newString);
  if (oldString === newString) fail('FS_NO_CHANGE', 'old_string and new_string are identical; no changes applied.');
  const endingsOnly = oldString.replace(/\r/g, '') === newString.replace(/\r/g, '');
  const view = endingsOnly ? source : source.replace(/\r\n/g, '\n');
  const needle = endingsOnly ? oldString : oldString.replace(/\r\n/g, '\n');
  const replacement = endingsOnly ? newString : newString.replace(/\r\n/g, '\n');
  const positions = []; let at = 0;
  while ((at = view.indexOf(needle, at)) >= 0) { positions.push(at); at += needle.length; }
  if (!positions.length) fail('FS_EDIT_NOT_FOUND', 'old_string not found; read the current file and copy a unique region (LF and CRLF are equivalent).');
  if (positions.length > 1 && !all) fail('FS_AMBIGUOUS_EDIT', 'old_string appears ' + positions.length + ' times; include surrounding lines or set replace_all=true.');
  const offsets = [];
  if (!endingsOnly) for (let i = 0, p = 0; i < source.length; i++, p++) { offsets[p] = i; if (source[i] === '\r' && source[i + 1] === '\n') i++; }
  offsets[view.length] = source.length;
  const regions = positions.map(p => [endingsOnly ? p : offsets[p], endingsOnly ? p + needle.length : offsets[p + needle.length]]);
  let after = source;
  for (const [a, b] of [...regions].reverse()) {
    let value = replacement;
    if (!endingsOnly) {
      const endings = source.slice(a, b).match(/\r?\n/g) || [];
      const fallback = endings[0] || (source.includes('\r\n') ? '\r\n' : '\n'); let n = 0;
      value = replacement.replace(/\n/g, () => endings[n++] || fallback);
    }
    after = after.slice(0, a) + value + after.slice(b);
  }
  if (after === source) fail('FS_NO_CHANGE', 'the edit leaves the file unchanged; no changes applied.');
  return { after, regions, replacements: regions.length };
}
function withBom(original, text) { return original?.text.startsWith('\ufeff') && !text.startsWith('\ufeff') ? '\ufeff' + text : text; }
function preserveEndings(original, text) {
  const endings = original.match(/\r?\n/g) || [];
  if (!endings.length) return text;
  let i = 0;
  return text.replace(/\r\n/g, '\n').replace(/\n/g, () => endings[i++] || endings[0]);
}
async function mutate(request) {
  const file = target(request.path, request.scopes);
  return locks([file], () => {
    const exists = fs.existsSync(file), original = exists ? readText(file) : null;
    let after, count = 0;
    if (request.op === 'edit') {
      if (!original) fail('FS_NOT_FOUND', 'file not found: ' + shown(file));
      guard(request.owner, file, original);
      const edit = editText(original.text, request.old_string, request.new_string, request.replace_all === true);
      guard(request.owner, file, original, false, edit.regions);
      after = edit.after; count = edit.replacements;
    } else {
      if (typeof request.content !== 'string') fail('FS_INVALID_ARGUMENT', 'content must be text');
      validText(request.content);
      if (original) guard(request.owner, file, original, true);
      after = withBom(original, original ? preserveEndings(original.text, request.content) : request.content);
      if (after === original?.text) fail('FS_NO_CHANGE', 'content is unchanged; no write needed.');
    }
    const diagnostics = syntaxDelta(file, original?.text, after, !request.scopes?.length);
    assertVersion(file, original);
    atomicWrite(file, after, original?.mode);
    // Targeted changes do not turn previously unread regions into a full-read baseline.
    const wasFull = !original || observation(request.owner, file)?.full;
    remember(request.owner, file, after, [], wasFull);
    const text = request.op === 'edit' ? 'edited ' + shown(file) + ': ' + count + ' replacement(s)' : 'wrote ' + after.length + ' chars to ' + shown(file);
    return { text: text + diagnostics, changes: [change(file, original?.text || '', after)] };
  });
}
function change(file, before, after) {
  const truncated = before.length + after.length > 160000;
  const preview = s => truncated && s.length > 80000 ? s.slice(0, 80000) + '\n[diff preview truncated]' : s;
  const a = before.replace(/\r\n/g, '\n').split('\n'), b = after.replace(/\r\n/g, '\n').split('\n');
  let prefix = 0, suffix = 0;
  while (prefix < Math.min(a.length, b.length) && a[prefix] === b[prefix]) prefix++;
  while (suffix < Math.min(a.length, b.length) - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix++;
  const start = Math.max(0, prefix - 2);
  const unified = ['--- ' + shown(file), '+++ ' + shown(file), '@@ -' + (start + 1) + ',' + (a.length - start - Math.max(0, suffix - 2)) + ' +' + (start + 1) + ',' + (b.length - start - Math.max(0, suffix - 2)) + ' @@', ...a.slice(start, prefix).map(l => ' ' + l), ...a.slice(prefix, a.length - suffix).map(l => '-' + l), ...b.slice(prefix, b.length - suffix).map(l => '+' + l), ...a.slice(a.length - suffix, a.length - Math.max(0, suffix - 2)).map(l => ' ' + l)].join('\n');
  return { path: shown(file), old: preview(before), new: preview(after), diff: unified.slice(0, 30000) + (unified.length > 30000 ? '\n[diff preview truncated]' : ''), truncated: truncated || unified.length > 30000 };
}
function parsePatch(text) {
  if (typeof text !== 'string' || text.length > 2 * 1024 * 1024) fail('PATCH_INVALID', 'patch_text must be text of at most 2 MiB');
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  while (lines.at(-1) === '') lines.pop();
  if (lines.shift() !== '*** Begin Patch' || lines.pop() !== '*** End Patch') fail('PATCH_INVALID', 'use *** Begin Patch and *** End Patch markers');
  const operations = []; let i = 0;
  while (i < lines.length) {
    const header = /^\*\*\* (Add|Update|Delete) File: (.+)$/.exec(lines[i++]);
    if (!header) fail('PATCH_INVALID', 'expected an Add/Update/Delete File header');
    const op = { kind: header[1], path: header[2].trim(), chunks: [] };
    if (op.kind === 'Add') {
      const content = [];
      while (i < lines.length && !lines[i].startsWith('*** ')) { if (!lines[i].startsWith('+')) fail('PATCH_INVALID', 'new file lines must start with +'); content.push(lines[i++].slice(1)); }
      op.content = validText(content.length ? content.join('\n') + '\n' : '');
    } else if (op.kind === 'Update') {
      if (lines[i]?.startsWith('*** Move to: ')) op.move = lines[i++].slice(13).trim();
      while (i < lines.length && !/^\*\*\* (Add|Update|Delete) File: /.test(lines[i])) {
        if (!lines[i].startsWith('@@')) fail('PATCH_INVALID', 'update hunks must start with @@');
        i++; const before = [], after = []; let eof = false;
        while (i < lines.length && !lines[i].startsWith('@@') && !/^\*\*\* (Add|Update|Delete) File: /.test(lines[i])) {
          const line = lines[i++];
          if (line === '*** End of File') { eof = true; break; }
          if (![' ', '+', '-'].includes(line[0])) fail('PATCH_INVALID', 'hunk lines must start with space, + or -');
          if (line[0] !== '+') before.push(line.slice(1));
          if (line[0] !== '-') after.push(line.slice(1));
        }
        if (!before.length) fail('PATCH_INVALID', 'an update needs existing context; use Add File for a new file');
        op.chunks.push({ before: before.join('\n'), after: after.join('\n'), eof });
      }
      if (!op.chunks.length && !op.move) fail('PATCH_INVALID', 'update contains no hunks');
    }
    operations.push(op);
    if (operations.length > 100) fail('PATCH_INVALID', 'split patches with more than 100 files');
  }
  if (!operations.length) fail('PATCH_INVALID', 'patch contains no operations');
  return operations;
}
async function patch(request) {
  const operations = parsePatch(request.patch_text), paths = new Set();
  for (const op of operations) {
    // Header paths are workspace-relative, unlike the wrapper's already-rooted single-file paths.
    op.file = target('workspace/' + op.path, request.scopes);
    if (op.move) op.destination = target('workspace/' + op.move, request.scopes);
    for (const p of [op.file, op.destination].filter(Boolean)) {
      if (paths.has(canonicalKey(p))) fail('PATCH_INVALID', 'a patch cannot target the same canonical path twice: ' + shown(p));
      paths.add(canonicalKey(p));
    }
  }
  return locks([...paths], () => {
    const plan = [];
    for (const op of operations) {
      const exists = fs.existsSync(op.file), original = exists ? readText(op.file) : null;
      if (op.kind === 'Add') {
        if (exists) fail('FS_EXISTS', 'Add File refuses to overwrite ' + shown(op.file));
        plan.push({ ...op, original, after: op.content }); continue;
      }
      if (!original) fail('FS_NOT_FOUND', 'file not found: ' + shown(op.file));
      guard(request.owner, op.file, original, op.kind === 'Delete' || !!op.move);
      if (op.destination && fs.existsSync(op.destination)) fail('FS_EXISTS', 'move destination already exists: ' + shown(op.destination));
      let after = original.text;
      const edits = [];
      for (const chunk of op.chunks) {
        const basis = editText(original.text, chunk.before, chunk.after, false);
        guard(request.owner, op.file, original, false, basis.regions);
        if (chunk.eof) {
          const end = basis.regions[0][1];
          if (original.text.slice(end).replace(/[\r\n]/g, '') !== '') fail('PATCH_INVALID', 'End of File context is not at EOF');
        }
        const [a, b] = basis.regions[0];
        edits.push({ a, b, replacement: basis.after.slice(a, basis.after.length - (original.text.length - b)) });
      }
      edits.sort((a, b) => a.a - b.a);
      if (edits.some((e, i) => i > 0 && e.a < edits[i - 1].b)) fail('PATCH_INVALID', 'hunks overlap; combine them into one context block');
      for (const e of edits.reverse()) after = after.slice(0, e.a) + e.replacement + after.slice(e.b);
      plan.push({ ...op, original, after });
    }
    // Validation is complete before the first publication, including every version guard.
    for (const op of plan) { assertVersion(op.file, op.original); if (op.destination) assertVersion(op.destination, null); }
    const applied = [], changes = [], diagnostics = [];
    try {
      for (const op of plan) {
        assertVersion(op.file, op.original);
        if (op.kind === 'Delete') {
          fs.unlinkSync(op.file); changes.push(change(op.file, op.original.text, '')); applied.push(shown(op.file));
        } else {
          const dest = op.destination || op.file;
          diagnostics.push(syntaxDelta(dest, op.original?.text, op.after, !request.scopes?.length));
          if (op.destination) assertVersion(op.destination, null);
          atomicWrite(dest, op.after, op.original?.mode);
          changes.push(change(dest, op.destination ? '' : op.original?.text || '', op.after));
          applied.push(shown(dest));
          remember(request.owner, dest, op.after, [], !op.original || observation(request.owner, op.file)?.full === true);
          if (op.destination) { fs.unlinkSync(op.file); changes.push(change(op.file, op.original.text, '')); }
        }
      }
    } catch (e) { e.message += applied.length ? '; completed before failure: ' + applied.join(', ') : ''; e.changes = changes; throw e; }
    return { text: 'patched ' + plan.length + ' file(s): ' + applied.join(', ') + diagnostics.join(''), changes };
  });
}
function globRegex(pattern) {
  if (typeof pattern !== 'string' || !pattern) fail('SEARCH_INVALID_PATTERN', 'glob pattern must not be empty');
  let out = '^';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '*') {
      if (pattern[i + 1] === '*') { i++; if (pattern[i + 1] === '/') { i++; out += '(?:.*/)?'; } else out += '.*'; }
      else out += '[^/]*';
    } else if (c === '?') out += '[^/]';
    else if (c === '[') { const end = pattern.indexOf(']', i + 1); if (end < 0) fail('SEARCH_INVALID_PATTERN', 'unclosed glob character class'); out += '[' + pattern.slice(i + 1, end).replace(/^!/, '^') + ']'; i = end; }
    else out += c.replace(/[\\^$+?.()|{}]/g, '\\$&');
  }
  try { return new RegExp(out + '$', 'u'); } catch { fail('SEARCH_INVALID_PATTERN', 'invalid glob pattern: ' + pattern); }
}
function matchGlob(pattern, rel) { return globRegex(pattern).test(pattern.includes('/') ? rel : path.posix.basename(rel)); }
function walk(root, includeIgnored) {
  const files = [], visited = new Set(), notices = []; let entries = 0;
  const started = Date.now();
  function scan(dir, prefix, depth) {
    if (depth > 128 || entries > 100000 || Date.now() - started > 10000) { if (!notices.length) notices.push('Search incomplete: traversal budget reached; narrow path.'); return; }
    const key = canonicalKey(fs.realpathSync(dir)); if (visited.has(key)) return; visited.add(key);
    for (const item of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
      entries++; const rel = prefix ? prefix + '/' + item.name : item.name, full = path.join(dir, item.name);
      if (item.name === '.git' || /^\.lampson-(?:write|syntax)-/.test(item.name) || !includeIgnored && ignored.has(item.name)) continue;
      try {
        const actual = canonical(full); if (!within(ROOT, actual)) { notices.push('Skipped link outside workspace: ' + rel); continue; }
        if (fs.statSync(actual).isDirectory()) scan(actual, rel, depth + 1); else files.push({ full: actual, rel });
      } catch (e) { if (!['ENOENT', 'EACCES', 'EPERM'].includes(e.code)) throw e; notices.push('Skipped inaccessible path: ' + rel); }
      if (entries > 100000 || Date.now() - started > 10000) { if (!notices.length) notices.push('Search incomplete: traversal budget reached; narrow path.'); break; }
    }
  }
  if (fs.statSync(root).isFile()) files.push({ full: root, rel: path.basename(root) }); else scan(root, '', 0);
  return { files, notices: [...new Set(notices)].slice(0, 10) };
}
async function search(request) {
  const dir = target(request.path, request.scopes, true);
  if (shown(dir).split('/').includes('.git')) fail('SEARCH_EXCLUDED', 'Git metadata is excluded from recursive searches; read a specific file if needed.');
  const offset = integer(request.offset, 0, 0, Number.MAX_SAFE_INTEGER, 'offset');
  const limit = integer(request.limit, request.op === 'find' ? 500 : 200, 1, request.op === 'find' ? 500 : 1000, 'limit');
  const scanned = walk(dir, request.include_ignored === true);
  let result = [], skipped = 0;
  if (request.op === 'find') {
    const rx = globRegex(request.pattern);
    result = scanned.files.filter(f => rx.test(request.pattern.includes('/') ? f.rel : path.posix.basename(f.rel))).map(f => shown(f.full));
  } else {
    if (typeof request.pattern !== 'string' || !request.pattern) fail('SEARCH_INVALID_PATTERN', 'pattern must not be empty');
    const context = integer(request.context, 0, 0, 10, 'context');
    const raw = rustGrep(dir, request);
    const allowed = new Map(scanned.files.map(f => [canonicalKey(f.full), f]));
    let previousFile = '', previousLines = [];
    for (const match of raw.matches) {
      const full = canonical(path.resolve(match.file)), file = allowed.get(canonicalKey(full));
      if (!file || request.glob && !matchGlob(request.glob, file.rel)) continue;
      target(full, request.scopes, true);
      if (!context) { result.push(shown(full) + ':' + match.line + ': ' + match.text.slice(0, 2000) + (match.text.length >= 2000 ? ' [line truncated; use read with column]' : '')); continue; }
      if (previousFile !== full) { try { previousLines = readText(full).text.replace(/\r\n/g, '\n').split('\n'); previousFile = full; } catch { skipped++; continue; } }
      const i = match.line - 1, a = Math.max(0, i - context), b = Math.min(previousLines.length, i + context + 1);
      result.push(previousLines.slice(a, b).map((s, k) => { const cap = a + k === i ? 2000 : 500; return shown(full) + ':' + (a + k + 1) + ': ' + s.slice(0, cap) + (s.length > cap ? ' [line truncated; use read with column]' : ''); }).join('\n'));
    }
    if (raw.truncated) scanned.notices.push('Search incomplete: raw-output/match budget reached; narrow pattern or path.');
  }
  const page = []; let size = 0, index = offset;
  while (index < result.length && page.length < limit) { const line = result[index]; if (size + line.length > MAX_TEXT && page.length) break; page.push(line); size += line.length + 1; index++; }
  const footer = index < result.length ? '\n[More results: repeat with offset=' + index + ']' : '';
  const notes = [...scanned.notices, ...(skipped ? [skipped + ' binary/large files skipped.'] : [])];
  return { text: (page.length ? page.join('\n') : request.op === 'find' ? 'no files matched ' + request.pattern : 'no matches') + footer + (notes.length ? '\n[' + notes.join(' ') + ']' : '') };
}
function rustGrep(dir, request) {
  const args = ['--json', '--sort', 'path', '--hidden', '--max-filesize', '32M', '--glob', '!**/.git/**'];
  if (request.include_ignored) args.push('--no-ignore');
  else for (const name of ignored) args.push('--glob', '!**/' + name + '/**');
  if (request.regex === false) args.push('-F');
  if (request.ignore_case) args.push('-i');
  args.push('--', request.pattern, dir);
  let r = spawnSync('rg', args, { encoding: 'utf8', windowsHide: true, timeout: 10000, maxBuffer: 20 * 1024 * 1024 });
  if (r.error?.code === 'ENOENT') {
    let pattern = request.pattern, regex = request.regex !== false;
    if (request.ignore_case) { if (!regex) pattern = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); pattern = '(?i)' + pattern; regex = true; }
    r = spawnSync('synsema', ['run', path.join(__dirname, 'search-native.syn')], { encoding: 'utf8', windowsHide: true, timeout: 10000, maxBuffer: 20 * 1024 * 1024, env: { ...process.env, LAMPSON_SEARCH_ARGS: JSON.stringify({ path: dir, pattern, regex }) } });
    if (!r.error && r.status === 0) { try { return JSON.parse(r.stdout); } catch {} }
  } else if (!r.error && (r.status === 0 || r.status === 1)) {
    const matches = [];
    for (const line of r.stdout.split('\n')) {
      if (!line) continue;
      const row = JSON.parse(line); if (row.type !== 'match') continue;
      matches.push({ file: row.data.path.text || Buffer.from(row.data.path.bytes, 'base64').toString(), line: row.data.line_number, text: (row.data.lines.text || Buffer.from(row.data.lines.bytes, 'base64').toString()).replace(/[\r\n]+$/, '') });
    }
    return { matches, truncated: false };
  }
  const message = String(r.stderr || r.error?.message || 'search failed').slice(0, 2000);
  fail(/regex|pattern|parse/i.test(message) ? 'SEARCH_INVALID_PATTERN' : 'SEARCH_FAILED', message);
}
// Syntax checks parse supplied text only. They never import or execute project code.
function syntaxErrors(file, text) {
  if (text === undefined || text === null) return [];
  const ext = path.extname(file).toLowerCase();
  if (ext === '.json') { try { JSON.parse(text.replace(/^\ufeff/, '')); return []; } catch (e) { return [e.message]; } }
  let cmd, args, input = text;
  if (ext === '.py') { cmd = process.env.LAMPSON_PYTHON || 'python'; args = ['-I', '-c', 'import ast,sys,json\ntry: ast.parse(sys.stdin.read()); print("[]")\nexcept SyntaxError as e: print(json.dumps([str(e.msg)+" (line "+str(e.lineno)+")"]))']; }
  else if (ext === '.toml') { cmd = process.env.LAMPSON_PYTHON || 'python'; args = ['-I', '-c', 'import sys,json\ntry:\n import tomllib\n tomllib.loads(sys.stdin.read()); print("[]")\nexcept ImportError: print("[]")\nexcept Exception as e: print(json.dumps([str(e)]))']; }
  else if (ext === '.yaml' || ext === '.yml') { cmd = process.env.LAMPSON_PYTHON || 'python'; args = ['-I', '-c', 'import sys,json\ntry:\n import yaml\n yaml.safe_load(sys.stdin.read()); print("[]")\nexcept ImportError: print("[]")\nexcept Exception as e: print(json.dumps([str(e)]))']; }
  else if (ext === '.syn' || ext === '.fsyn') {
    const temp = path.join(path.dirname(file), '.lampson-syntax-' + crypto.randomUUID() + ext);
    try {
      fs.mkdirSync(path.dirname(temp), { recursive: true }); fs.writeFileSync(temp, text, { flag: 'wx', mode: 0o600 });
      const result = spawnSync('synsema', ['check', temp], { encoding: 'utf8', windowsHide: true, timeout: 3000, maxBuffer: 10000 });
      if (result.error || result.status === 0) return [];
      return [(result.stdout + result.stderr).replaceAll(temp, path.basename(file)).replace(/\.lampson-syntax-[\w-]+\.(?:f?syn)/g, path.basename(file)).slice(0, 2000)];
    } finally { try { fs.unlinkSync(temp); } catch {} }
  }
  else if (['.js', '.mjs', '.cjs'].includes(ext)) { cmd = process.execPath; args = ['--check', '--input-type=' + (ext === '.cjs' ? 'commonjs' : 'module')]; }
  else return [];
  const r = spawnSync(cmd, args, { input, encoding: 'utf8', windowsHide: true, timeout: 3000, maxBuffer: 20000, env: { ...process.env, NODE_OPTIONS: '', PYTHONPATH: '' } });
  if (r.error) return [];
  if (ext === '.js' || ext === '.mjs' || ext === '.cjs') return r.status === 0 ? [] : [(r.stderr || '').replace(/\[stdin\]/g, path.basename(file)).slice(0, 2000)];
  try { return JSON.parse(r.stdout); } catch { return []; }
}
function syntaxDelta(file, before, after, importsAllowed = true) {
  if (!importsAllowed && ['.syn', '.fsyn'].includes(path.extname(file))) return '';
  const baseline = new Set(syntaxErrors(file, before));
  const added = syntaxErrors(file, after).filter(e => !baseline.has(e));
  return added.length ? '\n[New syntax diagnostics — write applied; fix these]\n' + added.map(e => shown(file) + ': ' + e).join('\n').slice(0, 4000) : '';
}

async function dispatch(request) {
  if (request.op === 'identity') return { owner: crypto.randomUUID() };
  if (request.op === 'read') return read(request);
  if (request.op === 'edit' || request.op === 'write') return mutate(request);
  if (request.op === 'find' || request.op === 'grep') return search(request);
  if (request.op === 'inspect') return { paths: request.paths.map(p => shown(target(p, request.scopes))) };
  if (request.op === 'patch') return patch(request);
  fail('FS_INVALID_OPERATION', 'unknown filesystem operation');
}
module.exports = { dispatch, editText, globRegex, extract: readText };
if (require.main === module && process.argv[2] === '--lease') {
  locks(['service:' + String(process.argv[3] || '')], async () => {
    process.stdout.write('ready\n');
    await new Promise(resolve => { process.stdin.once('data', resolve); process.stdin.once('end', resolve); process.stdin.resume(); });
  }).then(() => process.exit(0), e => { process.stderr.write(e.message); process.exit(1); });
} else if (require.main === module) {
  let buffer = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => {
    buffer += chunk; if (buffer.length > 16 * 1024 * 1024) { process.stderr.write('request too large'); process.exit(1); }
    const end = buffer.indexOf('\n'); if (end < 0) return;
    process.stdin.pause();
    Promise.resolve().then(() => dispatch(JSON.parse(buffer.slice(0, end)))).then(result => {
      process.stdout.write(JSON.stringify({ ok: true, ...result }) + '\n', () => process.exit(0));
    }, error => { process.stdout.write(JSON.stringify({ ok: false, error: '[' + (error.code || 'FS_ERROR') + '] ' + error.message, changes: error.changes || [] }) + '\n', () => process.exit(1)); });
  });
}
