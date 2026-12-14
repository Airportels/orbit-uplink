// §57.4 (Uplink 0.19.0; t-0777, t-0804): Orbit as Claude Code's status-line command, in the person's user settings file
// (`~/.claude/settings.json`, or `settings.json` under CLAUDE_CONFIG_DIR when that is set):
// `statusLine: { "type": "command", "command": "<orbit> statusline" }`.
// - Only `command` changes: the entry's other keys (`padding`, `refreshInterval`) stay. A status line already there is kept: its
//   command is saved in Orbit's own record (statusline.json's `kept`) and `orbit statusline` runs it. Orbit never wraps itself: an
//   entry whose command is already an `orbit … statusline` is Orbit's, however often setup runs.
// - An entry that isn't a command with a string (another type, no command) is left alone, with `why`.
// - t-2821 (t-2769 SHOULD-2): an existing file keeps every byte but the values Orbit sets: the change is made in its text (a value
//   replaced, a key added after the last one of its object, a key removed with its comma), in the file's own indent, key separator and
//   line ends, and checked (the edited text must parse to the settings meant). Only when it can't be (an object on the way that holds a
//   key twice, an object that both loses and gains a key, more than one key removed) is the file rewritten whole, after a copy of it as
//   it was is kept in backups/ (settings-<the path>-<hash>.before-reformat.json); the answer's `reformatted` names that copy, and the
//   step's note says so (REFORMAT_WORDS).
// - The file is written atomically (a temporary file beside the target, renamed over it, and removed on any failure),
//   with every other key as it was, its mode, its indent and its line ends kept, and a leading byte-order mark ignored (and kept). A
//   symlinked file stays a symlink: its target is rewritten. A missing file is created (its folder too). A file that isn't valid JSON
//   (an empty one included), isn't an object, belongs to another user, has more than one name (a hard link: t-0811, replacing it would
//   split it from its other name, and writing it in place could leave it cut short on a full disk), or can't be written (no write
//   permission, or a file with no write bit, which counts as read-only even for root) is left untouched, with `why` in one line. A temporary file a killed run left beside
//   it (`settings.json.orbit-<pid>.tmp`) or in backups/ is swept once it is over an hour old.
// - The backup is in Orbit's own folder (backups/, 0700; the file 0600), named after the settings file's path (a short hash of the
//   path always added, so two paths never share one), never beside the settings file: that file may hold the person's tokens, and its
//   folder (or a symlink's target's) may be a git checkout. A backup holding a command of the person's own is never overwritten; any
//   other backup (none, unreadable, no statusLine, Orbit's) is replaced when the file now holds a command that isn't Orbit's.
// - The backup's command is used only when the record doesn't know (t-0811: recordKnows) whether the person had a line of their own:
//   it has no `kept`, or it is marked `keptUnknown` (lost, or never finished). A record that knows they have none (`kept` null) never
//   brings an old one back: someone who removed their own line stays without it, in `orbit statusline`, `on` and `off` alike.
// - Orbit's own record, statusline.json in Orbit's folder (0600, atomic): { on, kept, settingsPath, changedAt, offAt?, notice?,
//   unfinished?, skipped?, keptUnknown?, unknownKeptSaid? }. `on` false is `orbit statusline off`, remembered: a later setup or update
//   leaves it off. `notice` is "due" after the step made Orbit the status line (not when it only brought Orbit's own command up to
//   date), until the plugin's start hook (or the CLI's own start step) has said its one line (then "shown"). `skipped` ({ reason:
//   "no-statusline" | "unusable", why?, at }) records a step that ran and changed nothing, so the start hook doesn't try it again
//   (hasRecord).
// - The record before the file (t-0804): under the lock the record is written first, marked `unfinished` (with on, kept and the
//   notice), then the settings file, then the mark is cleared. A record that can't be written leaves the settings untouched; a
//   settings write that fails turns the record into a skip (from a record that was itself unfinished: what was there before it, with
//   no `on`, `kept` or notice of its own, plus the skip; t-0811). An unfinished record isn't a record (hasRecord): the next start finishes
//   it, so a run killed between the two never loses the kept command.
// - One lock (statusline.lock in Orbit's folder: lockfile.js) covers reading the settings, writing them and the record (turnOn,
//   turnOff, recordSkip), so two runs at once can't lose the kept command. A kept command is never replaced by none while the entry is
//   already Orbit's.
// Every function takes the settings path: no test ever touches the person's real file.
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, writeFileSync, accessSync, constants, unlinkSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { ensureHome, orbitHome } from './store.js';
import { readJsonSoft, writeJsonAtomic, TMP_STALE_MS } from './usage.js';
import { takeLockFile } from './lockfile.js';

/** Test seams: the process' user id (null where there is none, as on Windows); `staged(tmp)`, run once the temporary file is written. */
export const seams = { getuid: () => (typeof process.getuid === 'function' ? process.getuid() : null), staged: null };

/** The person's Claude Code user settings file: CLAUDE_CONFIG_DIR's settings.json when that is set, else ~/.claude/settings.json. */
export function userSettingsPath(env = process.env) {
  const dir = typeof env.CLAUDE_CONFIG_DIR === 'string' && env.CLAUDE_CONFIG_DIR.trim() ? env.CLAUDE_CONFIG_DIR : join(homedir(), '.claude');
  return join(dir, 'settings.json');
}

/** Is `cmd` Orbit's own status-line command (any `orbit`, `orbit.js` or `orbit.cmd` path, quoted or not, then `statusline`)? */
export function isOrbitCommand(cmd) {
  return typeof cmd === 'string' && /(^|[\s/\\'"])orbit(\.js|\.cmd|\.mjs)?['"]?\s+statusline(\s|$)/.test(cmd);
}

// ── Orbit's record ──
export const statePath = () => join(orbitHome(), 'statusline.json');
/** statusline.json, or {} when there is none (or it isn't an object). */
export function readState() {
  return readJsonSoft(statePath()) ?? {};
}
/** Merge `patch` into statusline.json (atomic, 0600); a key set to undefined is removed. */
export function writeState(patch) {
  const next = { ...readState(), ...patch };
  writeJsonAtomic(statePath(), next);
  return next;
}
/**
 * Has the status-line step left a record here (set, turned off, or skipped)? The start hook runs the step only when it hasn't. An
 * unfinished record (a run killed between the record and the settings file) isn't one: the next start finishes it.
 */
export const hasRecord = (state) => !!state && !state.unfinished && (state.on === true || state.on === false || (!!state.skipped && typeof state.skipped === 'object'));

/**
 * §57.4 (t-0804, t-0811): does the record know whether the person has a status line of their own? It does when it holds their command,
 * or a `kept` key not marked `keptUnknown` (null: they have none). Only when it doesn't is the backup's command used.
 */
export const recordKnows = (state) => !!state && (typeof state.kept === 'string' || (Object.hasOwn(state, 'kept') && !state.keptUnknown));
/** The person's own command for `state` and `settingsPath`: the record's when it knows (a string, or null for none), else the backup's. */
export function keptFor(state, settingsPath) {
  return recordKnows(state) ? (typeof state.kept === 'string' && state.kept ? state.kept : null) : keptFromBackup(settingsPath);
}

// ── the lock ──
const lockPath = () => join(orbitHome(), 'statusline.lock');
/** The answer's `why` when another Orbit run holds the lock past the wait. */
export const BUSY_WHY = "another Orbit run is changing Claude Code's settings right now";
/**
 * Run `fn` under the lock (waiting up to `waitMs`). → fn's value; { busy: true } when another run holds it; { busy: true, why } (and
 * `folder` when a folder is at the lock's path) when the lock can't be had at all. `onStale`: lockfile.js' test seam.
 */
export function withLock(fn, { waitMs = 12_000, onStale } = {}) {
  ensureHome();
  const l = takeLockFile(lockPath(), { waitMs, onStale });
  if (!l.release) return { busy: true, ...(l.why && { why: l.why }), ...(l.folder && { folder: true }) };
  try { return fn(); } finally { l.release(); }
}
/** withLock, or `fn` alone when the lock can't exist (no run can hold it then). Only for a record of a skip. → fn's value, or null. */
function withLockOrAlone(fn, opts) {
  try {
    const out = withLock(fn, opts);
    return out && out.busy && out.why ? fn() : out;
  } catch {
    return null;
  }
}

// ── the backup ──
/** The backup of `settingsPath` in Orbit's folder: backups/settings-<the path, made a file name>-<12 hex of its sha256>.json. */
export function backupPath(settingsPath) {
  const path = String(settingsPath);
  let slug = path.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[_.]+/, '');
  if (slug.length > 100) slug = slug.slice(-100);
  return join(orbitHome(), 'backups', `settings-${slug}-${createHash('sha256').update(path).digest('hex').slice(0, 12)}.json`);
}
/** The backup, read: { kind: "none" } (no backup), { kind: "unreadable" } (not a JSON object), or { kind: "file", entry } (its statusLine). */
function readBackup(settingsPath) {
  try {
    const p = backupPath(settingsPath);
    if (!existsSync(p)) return { kind: 'none' };
    const v = JSON.parse(stripBom(readFileSync(p, 'utf8')));
    return v && typeof v === 'object' && !Array.isArray(v) ? { kind: 'file', entry: v.statusLine ?? null } : { kind: 'unreadable' };
  } catch {
    return { kind: 'unreadable' };
  }
}
/** Is `entry` a status line of the person's own: a command entry with a command that isn't Orbit's? */
const personsEntry = (entry) => !!entry && typeof entry === 'object' && entry.type === 'command' && typeof entry.command === 'string' && !!entry.command && !isOrbitCommand(entry.command);
/** The person's own command in the backup (a command entry that isn't Orbit's), else null. */
export function keptFromBackup(settingsPath) {
  const b = readBackup(settingsPath);
  return b.kind === 'file' && personsEntry(b.entry) ? b.entry.command : null;
}
/** Does the backup know whether the person had a status line of their own (a readable backup whose line, if any, isn't Orbit's)? */
export function backupKnows(settingsPath) {
  const b = readBackup(settingsPath);
  return b.kind === 'file' && !(b.entry && typeof b.entry === 'object' && isOrbitCommand(b.entry.command));
}
/**
 * Save `text` (the settings file as it is now) as the backup. A backup holding a command of the person's own is never overwritten;
 * any other (none, unreadable, no statusLine, Orbit's) is replaced when there is none yet or `text` holds a command that isn't
 * Orbit's (t-0804: so a status line the person set after Orbit's first backup is the one a lost record comes back from).
 */
function saveBackup(settingsPath, text) {
  const b = readBackup(settingsPath);
  if (b.kind === 'file' && personsEntry(b.entry)) return; // the person's own: never overwritten
  if (b.kind !== 'none') {
    let now = null;
    try { now = JSON.parse(stripBom(text))?.statusLine ?? null; } catch { now = null; }
    if (!personsEntry(now)) return;
  }
  const p = backupPath(settingsPath);
  mkdirSync(dirname(p), { recursive: true, mode: 0o700 });
  const tmp = `${p}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, text, { mode: 0o600 });
    try { chmodSync(tmp, 0o600); } catch { /* win32 */ }
    renameSync(tmp, p);
  } catch (e) {
    try { unlinkSync(tmp); } catch { /* gone */ }
    throw e;
  }
}

/** Sweep the temporary files a killed run left: `<settings file>.orbit-<pid>.tmp` beside `target`, and backups/*.tmp. Never throws. */
export function sweepSettingsTmp(target, nowMs = Date.now()) {
  const base = basename(target);
  const sweep = (dir, keep) => {
    try {
      for (const f of readdirSync(dir)) {
        if (!keep(f)) continue;
        const p = join(dir, f);
        try { const st = statSync(p); if (st.isFile() && nowMs - st.mtimeMs > TMP_STALE_MS) unlinkSync(p); } catch { /* gone */ }
      }
    } catch { /* no folder */ }
  };
  sweep(dirname(target), (f) => f.startsWith(`${base}.orbit-`) && /^\d+\.tmp$/.test(f.slice(base.length + 7)));
  sweep(join(orbitHome(), 'backups'), (f) => /^settings-.*\.json\.\d+\.tmp$/.test(f));
}

// ── the file ──
const stripBom = (t) => (t.charCodeAt(0) === 0xfeff ? t.slice(1) : t);
/** The file to read and write for `settingsPath`: a symlink's target (which may not exist yet), else the path itself. */
function targetOf(settingsPath) {
  try {
    if (lstatSync(settingsPath).isSymbolicLink()) {
      try { return realpathSync(settingsPath); } catch { return null; } // a dangling link: its target can't be told safely
    }
  } catch { /* missing */ }
  return settingsPath;
}

/** Can `p` (an existing file) be written? Its write bits (none: read-only, even for root) and the process' own access. */
function writableFile(p) {
  try {
    if ((statSync(p).mode & 0o222) === 0) return false;
    accessSync(p, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/** The file's own format: a byte-order mark, the indent of its first indented line (else 2 spaces), CRLF or LF, a final newline. */
export function formatOf(text) {
  const bom = text.charCodeAt(0) === 0xfeff;
  const body = bom ? text.slice(1) : text;
  const m = /\r?\n([ \t]+)\S/.exec(body);
  const indent = m && m[1].length <= 10 ? m[1] : 2;
  return { bom, indent, eol: /\r\n/.test(body) ? '\r\n' : '\n', finalNewline: /\n$/.test(body) };
}
const NEW_FORMAT = { bom: false, indent: 2, eol: '\n', finalNewline: true };
function render(settings, f) {
  let out = JSON.stringify(settings, null, f.indent);
  if (f.eol !== '\n') out = out.replace(/\n/g, f.eol);
  return `${f.bom ? '\uFEFF' : ''}${out}${f.finalNewline ? f.eol : ''}`;
}

// ── t-2821: the change made in the file's text ──
/** Where a rewrite keeps the file as it was (Orbit's backups/, beside the status line's backup). */
export const reformatBackupPath = (settingsPath) => backupPath(settingsPath).replace(/\.json$/, '.before-reformat.json');
/** The note's words when a settings file had to be rewritten whole. */
export const REFORMAT_WORDS = (settingsPath, copy) => `${basename(settingsPath)} was reformatted; the old file is at ${copy}`;

class NoTextEdit extends Error {}
const SCALAR_RE = /-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/y;
/** `body` (JSON text, no BOM) as a tree of offsets: { type, s, e, members?: [{ key, ks, ke, v }] }. Throws NoTextEdit on anything else. */
function jsonTree(body) {
  let i = 0;
  const no = () => { throw new NoTextEdit('json'); };
  const ws = () => { while (i < body.length && (body[i] === ' ' || body[i] === '\t' || body[i] === '\n' || body[i] === '\r')) i += 1; };
  const str = () => {
    const s = i;
    if (body[i] !== '"') no();
    i += 1;
    while (i < body.length) {
      if (body[i] === '\\') { i += 2; continue; }
      if (body[i] === '"') { i += 1; return { s, e: i, text: JSON.parse(body.slice(s, i)) }; }
      i += 1;
    }
    return no();
  };
  const value = () => {
    ws();
    const s = i;
    const c = body[i];
    if (c === '{') {
      i += 1;
      const members = [];
      ws();
      if (body[i] === '}') { i += 1; return { type: 'object', s, e: i, members }; }
      for (;;) {
        ws();
        const k = str();
        ws();
        if (body[i] !== ':') no();
        i += 1;
        const v = value();
        members.push({ key: k.text, ks: k.s, ke: k.e, v });
        ws();
        if (body[i] === ',') { i += 1; continue; }
        if (body[i] === '}') { i += 1; return { type: 'object', s, e: i, members }; }
        no();
      }
    }
    if (c === '[') {
      i += 1;
      ws();
      if (body[i] === ']') { i += 1; return { type: 'array', s, e: i }; }
      for (;;) {
        value();
        ws();
        if (body[i] === ',') { i += 1; continue; }
        if (body[i] === ']') { i += 1; return { type: 'array', s, e: i }; }
        no();
      }
    }
    if (c === '"') { str(); return { type: 'scalar', s, e: i }; }
    SCALAR_RE.lastIndex = i;
    const m = SCALAR_RE.exec(body);
    if (!m) no();
    i += m[0].length;
    return { type: 'scalar', s, e: i };
  };
  const root = value();
  ws();
  if (i !== body.length) no();
  return root;
}
const isPlain = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * `text` (the file as it is) with only what differs between `before` and `after` (both its parsed settings) changed in place. → the
 * new text; throws NoTextEdit when the change can't be made that way (the caller then rewrites the file whole, after a backup).
 */
export function editText(text, before, after, f = formatOf(text)) {
  const bom = text.charCodeAt(0) === 0xfeff ? '\uFEFF' : '';
  const body = bom ? text.slice(1) : text;
  const root = jsonTree(body);
  if (root.type !== 'object' || !isPlain(before) || !isPlain(after)) throw new NoTextEdit('root');
  const unit = typeof f.indent === 'number' ? ' '.repeat(f.indent) : f.indent;
  const lineIndent = (at) => { const ls = body.lastIndexOf('\n', at - 1) + 1; const pre = body.slice(ls, at); return /^[ \t]*$/.test(pre) ? pre : null; };
  // a value as text: one line inside an object written on one line, else JSON.stringify's lines under `indent`, in the file's line ends
  const valueText = (v, indent, inline) => (inline ? JSON.stringify(v) : JSON.stringify(v, null, unit).replace(/\n/g, `${f.eol}${indent}`));
  const ops = [];
  const plan = (node, was, now, depth) => {
    const keys = node.members.map((m) => m.key);
    if (new Set(keys).size !== keys.length) throw new NoTextEdit('a key twice');
    // t-2910 (t-2834 NIT-3): a root `{}` is written multi-line (it has no line of its own to follow)
    const inline = !(depth === 0 && !node.members.length) && !body.slice(node.s, node.e).includes('\n');
    const last = node.members.at(-1);
    const memberIndent = last ? (lineIndent(last.ks) ?? unit.repeat(depth + 1)) : unit.repeat(depth + 1);
    const sep = last ? body.slice(last.ke, last.v.s) : ': ';
    // inline: the file's own `,` or `, ` (between its last two members; with one, `, ` when it opens with `{ `)
    const between = node.members.length > 1 ? body.slice(node.members.at(-2).v.e, last.ks) : body[node.s + 1] === ' ' ? ', ' : ',';
    const comma = /^[ \t]*,[ \t]*$/.test(between) ? between.trimStart() : ',';
    const gone = node.members.filter((m) => !Object.hasOwn(now, m.key));
    const added = Object.keys(now).filter((k) => !keys.includes(k));
    if (gone.length > 1 || (gone.length && added.length)) throw new NoTextEdit('removed and added');
    for (const m of node.members) {
      if (!Object.hasOwn(now, m.key) || isDeepStrictEqual(was[m.key], now[m.key])) continue;
      if (isPlain(was[m.key]) && isPlain(now[m.key]) && m.v.type === 'object') { plan(m.v, was[m.key], now[m.key], depth + 1); continue; }
      ops.push({ s: m.v.s, e: m.v.e, text: valueText(now[m.key], lineIndent(m.ks) ?? unit.repeat(depth + 1), inline) });
    }
    if (gone.length) {
      const at = node.members.indexOf(gone[0]);
      if (node.members.length === 1) ops.push({ s: node.s, e: node.e, text: '{}' });
      else if (at === 0) ops.push({ s: gone[0].ks, e: node.members[1].ks, text: '' });
      else ops.push({ s: node.members[at - 1].v.e, e: gone[0].v.e, text: '' });
    }
    if (added.length) {
      const pairs = added.map((k) => `${JSON.stringify(k)}${sep}${valueText(now[k], memberIndent, inline)}`);
      if (!last) {
        const close = unit.repeat(depth);
        ops.push({ s: node.s, e: node.e, text: inline && depth > 0 ? `{ ${pairs.join(', ')} }` : `{${f.eol}${pairs.map((p) => `${memberIndent}${p}`).join(`,${f.eol}`)}${f.eol}${close}}` });
      } else {
        ops.push({ s: last.v.e, e: last.v.e, text: inline ? pairs.map((p) => `${comma}${p}`).join('') : pairs.map((p) => `,${f.eol}${memberIndent}${p}`).join('') });
      }
    }
  };
  plan(root, before, after, 0);
  let out = body;
  for (const o of ops.sort((a, b) => b.s - a.s)) out = `${out.slice(0, o.s)}${o.text}${out.slice(o.e)}`;
  let parsed;
  try { parsed = JSON.parse(out); } catch { throw new NoTextEdit('check'); }
  if (!isDeepStrictEqual(parsed, after)) throw new NoTextEdit('check');
  return `${bom}${out}`;
}

/** Keep `text` (the file as it was) as `copy`, 0600 in backups/ (0700), before a rewrite. Throws on a failure (then nothing is written). */
function keepBeforeReformat(copy, text) {
  mkdirSync(dirname(copy), { recursive: true, mode: 0o700 });
  const tmp = `${copy}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, text, { mode: 0o600 });
    try { chmodSync(tmp, 0o600); } catch { /* win32 */ }
    renameSync(tmp, copy);
  } catch (e) {
    try { unlinkSync(tmp); } catch { /* gone */ }
    throw e;
  }
}

/** Read and parse the settings at `target`. → { settings, exists, text, format } or { why }. */
function readSettings(target, shown) {
  if (!existsSync(target)) return { settings: {}, exists: false, text: null, format: NEW_FORMAT };
  let text;
  try { text = readFileSync(target, 'utf8'); } catch (e) { return { why: `${shown} can't be read (${e.code ?? e.message})` }; }
  const body = stripBom(text);
  if (!body.trim()) return { why: `${shown} is empty, not JSON: it was left as it is` };
  let v;
  try { v = JSON.parse(body); } catch { return { why: `${shown} isn't valid JSON: it was left as it is` }; }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { why: `${shown} isn't a JSON object: it was left as it is` };
  return { settings: v, exists: true, text, format: formatOf(text) };
}

/**
 * Write `settings` to `target`, after the backup (Orbit's folder) of the old file, atomically (a temporary file renamed over it,
 * removed on any failure), its mode kept. t-2821: an existing file is changed in its text (editText), every other byte kept; only when
 * that can't be done is it rewritten whole, after a copy of it as it was (`reformatted`: that copy's path). A file of another user's, or
 * one with more than one name (a hard link), is left untouched. → { why } on a failure, { reformatted } after a rewrite, else {}.
 */
function writeSettings(settingsPath, target, r, settings, shown) {
  let tmp = null;
  try {
    sweepSettingsTmp(target);
    let mode = 0o644;
    let text = null;
    let reformatted = null;
    if (r.exists) {
      const st = statSync(target);
      const uid = seams.getuid();
      if (typeof uid === 'number' && st.uid !== uid) return { why: `${shown} belongs to another user: it was left as it is` };
      if (st.nlink > 1) return { why: `${shown} has another name (a hard link), so Orbit left it as it is` };
      if (!writableFile(target)) return { why: `${shown} is read-only: it was left as it is` };
      saveBackup(settingsPath, r.text);
      mode = st.mode & 0o777;
      try {
        text = editText(r.text, JSON.parse(stripBom(r.text)), settings, r.format);
      } catch (e) {
        if (!(e instanceof NoTextEdit)) throw e;
        reformatted = reformatBackupPath(settingsPath);
        keepBeforeReformat(reformatted, r.text);
      }
    } else {
      mkdirSync(dirname(target), { recursive: true });
    }
    if (text === null) text = render(settings, r.format);
    tmp = `${target}.orbit-${process.pid}.tmp`;
    writeFileSync(tmp, text, { mode });
    try { chmodSync(tmp, mode); } catch { /* win32 */ }
    if (seams.staged) seams.staged(tmp);
    renameSync(tmp, target);
    tmp = null;
    return reformatted ? { reformatted } : {};
  } catch (e) {
    return { why: `${shown} can't be written (${e.code ?? e.message}): it was left as it is` };
  } finally {
    if (tmp) { try { unlinkSync(tmp); } catch { /* never made */ } }
  }
}

/**
 * t-2463 (plugin auto-update): another change to the same user settings file, through the same rules (the lock, the file's own
 * format, the backup in Orbit's folder, an atomic write, and a file it can't use left untouched). `change(settings)` edits the parsed
 * object in place and returns { write: true, ... } to have it written, or anything else to leave the file as it is; its value comes
 * back (without `write`). → that value; { why } when the file can't be used or written; { busy: true } when another run holds the lock.
 */
export function editSettings(settingsPath, change, { waitMs } = {}) {
  return withLock(() => {
    const target = targetOf(settingsPath);
    if (!target) return { why: `${settingsPath} is a link to nowhere: it was left as it is` };
    const r = readSettings(target, settingsPath);
    if (r.why) return { why: r.why };
    const { write, ...out } = change(r.settings) ?? {};
    if (!write) return out;
    const w = writeSettings(settingsPath, target, r, r.settings, settingsPath);
    return w.why ? { why: w.why } : { ...out, ...(w.reformatted && { reformatted: w.reformatted }) };
  }, { waitMs });
}

/**
 * Make Orbit the status-line command in `settingsPath`. → { changed, kept, wasOrbits, why? }:
 * - no `statusLine`: one is added, `{ type: "command", command: orbitCommand }`; kept null;
 * - a command entry with another command: that command is kept (returned, for statusline.json) and replaced, the entry's other keys
 *   as they were;
 * - an entry that is Orbit's already (wasOrbits): nothing changes when its command is `orbitCommand`; another `orbit … statusline` (a
 *   moved CLI) is brought to `orbitCommand`. Never a wrap. `kept` is then `keptBefore` when the record knows (a string, or null:
 *   none), and the backup's own command only when it doesn't (`keptBefore` undefined; t-0811);
 * - anything else (not a command with a string; a file it can't use): nothing changes, and `why` says so in one line.
 * `beforeWrite({ kept, wasOrbits })` runs once the change is decided and before the file is written (turnOn writes the record
 * there); when it throws the file is left untouched and `why` says the record can't be written (`record: true`). `hooks.afterRecord`
 * (tests) runs after it.
 * The caller holds the lock (turnOn); a test may call this alone.
 */
export function installStatusline({ settingsPath, orbitCommand, keptBefore, beforeWrite, hooks = {} }) {
  const shown = settingsPath;
  const target = targetOf(settingsPath);
  if (!target) return { changed: false, kept: null, wasOrbits: false, why: `${shown} is a link to nowhere: it was left as it is` };
  const r = readSettings(target, shown);
  if (r.why) return { changed: false, kept: null, wasOrbits: false, why: r.why };
  const settings = r.settings;
  const cur = settings.statusLine;
  let kept = null;
  let wasOrbits = false;
  if (cur === undefined || cur === null) {
    settings.statusLine = { type: 'command', command: orbitCommand };
  } else if (typeof cur === 'object' && !Array.isArray(cur) && cur.type === 'command' && typeof cur.command === 'string') {
    if (isOrbitCommand(cur.command)) {
      wasOrbits = true;
      kept = keptBefore === undefined ? keptFromBackup(settingsPath) : keptBefore;
      if (cur.command === orbitCommand) return { changed: false, kept, wasOrbits };
      settings.statusLine = { ...cur, command: orbitCommand };
    } else {
      kept = cur.command;
      settings.statusLine = { ...cur, command: orbitCommand };
    }
  } else {
    return { changed: false, kept: null, wasOrbits: false, why: `${shown}'s statusLine isn't a command with a string, so Orbit left it as it is` };
  }
  if (beforeWrite) {
    try {
      beforeWrite({ kept, wasOrbits });
    } catch (e) {
      return { changed: false, kept: null, wasOrbits, record: true, why: `Orbit's record ${statePath()} can't be written (${e.code ?? e.message}), so ${shown} was left as it is` };
    }
    hooks.afterRecord?.(); // a test's kill between the record and the file
  }
  const w = writeSettings(settingsPath, target, r, settings, shown);
  if (w.why) return { changed: false, kept: null, wasOrbits, why: w.why };
  return { changed: true, kept, wasOrbits, ...(w.reformatted && { reformatted: w.reformatted }) };
}

/**
 * Put the person's own status line back in `settingsPath`: when the entry is Orbit's, its command becomes `kept` (the record's, else
 * else the backup's, by default: keptFor), the other keys as they are; with nothing kept, the `statusLine` key is removed. An entry that isn't
 * Orbit's is left alone. → { changed, restored: string | null, why?, orbits? } (`orbits`: the file can't be written and still names
 * Orbit's command). The caller holds the lock (turnOff); a test may call this alone.
 */
export function removeStatusline({ settingsPath, kept = keptFor(readState(), settingsPath) }) {
  const shown = settingsPath;
  const target = targetOf(settingsPath);
  if (!target) return { changed: false, restored: null, why: `${shown} is a link to nowhere: it was left as it is` };
  const r = readSettings(target, shown);
  if (r.why) return { changed: false, restored: null, why: r.why };
  if (!r.exists) return { changed: false, restored: null };
  const settings = r.settings;
  const cur = settings.statusLine;
  if (!cur || typeof cur !== 'object' || !isOrbitCommand(cur.command)) return { changed: false, restored: null };
  let restored = null;
  if (typeof kept === 'string' && kept) {
    settings.statusLine = { ...cur, command: kept };
    restored = kept;
  } else {
    delete settings.statusLine;
  }
  const w = writeSettings(settingsPath, target, r, settings, shown);
  if (w.why) return { changed: false, restored: null, why: w.why, orbits: true }; // the file still names Orbit's command
  return { changed: true, restored, ...(w.reformatted && { reformatted: w.reformatted }) };
}

/** §57.4 (t-0804): the one line when the entry is Orbit's and nothing of Orbit's knows whether the person had a status line of their own. */
export const unknownKeptLine = (settingsPath) => `Orbit can't tell whether you had a status line of your own before Orbit's; if you had, set it again in ${settingsPath}, then run \`orbit statusline on\`.`;

/**
 * Set Orbit's status line; the caller holds the lock and passes the record it read (`state`). The record first, marked unfinished,
 * then the file, then the mark cleared (see the header). `notice` ("due" or none) is recorded only when the entry wasn't Orbit's
 * before. `askUnknown`: when the entry is Orbit's and neither the record nor a backup knows of a command of the person's, the answer
 * says so (`sayUnknown`) once, recorded. `hooks` (tests): afterRecord and afterFile run between the steps (a throw there is a kill).
 * → installStatusline's answer with the recorded kept command, `noticeDue` (the record's notice is "due" now) and `sayUnknown`.
 */
function setLine({ settingsPath, orbitCommand, state, notice, by, askUnknown = false, hooks = {} }) {
  const now = new Date().toISOString();
  let wrote = false;
  const backupKnew = backupKnows(settingsPath); // before this run's own backup
  const r = installStatusline({
    settingsPath, orbitCommand, keptBefore: recordKnows(state) ? (state.kept ?? null) : undefined, hooks,
    beforeWrite: (plan) => {
      writeState({ on: true, kept: plan.kept, settingsPath, unfinished: now, changedAt: now, skipped: undefined, offAt: undefined, ...(by && { by }),
        ...(notice && !plan.wasOrbits && { notice, noticeShownAt: undefined }) });
      wrote = true;
    },
  });
  if (r.why) {
    // a settings write that failed: the record becomes a skip (what it was, with the skip); a record that couldn't be written: nothing
    // (t-0811) a record it started from that was itself unfinished: none of that record's own (on, kept, the notice), only the rest
    if (!wrote) return r;
    const before = state.unfinished ? { ...state, on: undefined, kept: undefined, notice: undefined, noticeShownAt: undefined, changedAt: undefined, by: undefined } : state;
    writeJsonAtomic(statePath(), { ...before, unfinished: undefined, skipped: { reason: 'unusable', why: r.why, at: now, ...(by && { by }) } });
    return { ...r, skipRecorded: true };
  }
  if (wrote) hooks.afterFile?.();
  const kept = r.kept;
  const unknown = r.wasOrbits && typeof kept !== 'string' && !recordKnows(state) && !backupKnew;
  const sayUnknown = askUnknown && unknown && !state.unknownKeptSaid;
  const next = writeState({ on: true, kept, settingsPath, unfinished: undefined, skipped: undefined, offAt: undefined, ...(by && { by }),
    keptUnknown: unknown || undefined, ...(sayUnknown && { unknownKeptSaid: now }) });
  return { ...r, kept, noticeDue: next.notice === 'due', sayUnknown };
}

/**
 * Turn Orbit's status line on, under the lock (setLine: the record, then the file). `notice` "due" (setup's step) is recorded when
 * Orbit became the status line. `respectOff` (setup's step): a record that says off (`orbit statusline off`, read under the lock)
 * leaves everything as it is (`off: true`); `orbit statusline on` doesn't pass it, and so turns it back on. A file it can't use
 * changes nothing (the caller records the skip: recordSkip). → setLine's answer, or { why, busy, lock: true } when the lock wasn't had
 * (`busy` false when no run can take it: a folder at its path).
 */
export function turnOn({ settingsPath, orbitCommand, notice, respectOff = false, askUnknown = false, by, waitMs, hooks }) {
  const out = withLock(() => {
    const state = readState();
    if (respectOff && state.on === false) return { changed: false, kept: state.kept ?? null, wasOrbits: false, off: true };
    return setLine({ settingsPath, orbitCommand, state, notice, by, askUnknown, hooks });
  }, { waitMs });
  return out.busy ? { changed: false, kept: null, wasOrbits: false, why: out.why ?? BUSY_WHY, busy: !out.why, lock: true } : out;
}

/**
 * `orbit statusline off`, under the lock: the person's own line back (or the key removed), remembered (an unfinished record is
 * finished as off). → removeStatusline's answer, or { why, busy }.
 */
export function turnOff({ settingsPath, waitMs }) {
  const out = withLock(() => {
    const state = readState();
    const r = removeStatusline({ settingsPath, kept: keptFor(state, settingsPath) });
    writeState({ on: false, offAt: new Date().toISOString(), settingsPath, unfinished: undefined });
    return r;
  }, { waitMs });
  return out.busy ? { changed: false, restored: null, why: out.why ?? BUSY_WHY, busy: !out.why, lock: true } : out;
}

/**
 * Record a step that ran and changed nothing (`reason` "no-statusline" or "unusable", with `why`), under the lock (alone when no run
 * can take it), so the start hook doesn't try again. Never throws.
 */
export function recordSkip({ reason, why, settingsPath, waitMs, by }) {
  return withLockOrAlone(() => writeState({ skipped: { reason, ...(why && { why }), at: new Date().toISOString(), ...(by && { by }) }, unfinished: undefined, ...(settingsPath && { settingsPath }) }), { waitMs });
}

/** setLine for the start step (statusline-step.js), with the lock already held. */
export { setLine as setLineLocked };

/** The `statusLine` entry in `settingsPath` now, or null (missing, unreadable, none). */
export function currentEntry(settingsPath) {
  const target = targetOf(settingsPath);
  if (!target) return null;
  const r = readSettings(target, settingsPath);
  return r.why || !r.exists ? null : r.settings.statusLine ?? null;
}
