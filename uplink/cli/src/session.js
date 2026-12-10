// §52.7 (Uplink 0.15.0): the ground session's identity, as Mission Control issues it (§52.2, §52.3).
// - The Claude session id comes from CLAUDE_CODE_SESSION_ID. One that isn't 8–64 characters of [A-Za-z0-9-] (§52.1's shape, which
//   Mission Control refuses with 400) counts as none: a plain terminal, which runs as the seat's default. It also names the cache
//   file, so nothing else ever reaches the path.
// - The cache: $ORBIT_HOME/sessions/<claudeSessionId>.json holds { id, name } (0600, the folder 0700). Mission Control is the truth:
//   every answer's `session` rewrites it, and a corrupt file, or one an answer contradicts, is replaced, never trusted.
// - V179 (t-0466): a Claude session whose record names another of the person's seats (a re-enrolled device, a resumed session) is
//   marked { plain: true } in its cache once mcCall finds it: from then on its calls go as a plain terminal (the default), and no
//   answer rewrites the mark. OTHER_SEAT_LINE is §52.7's words for it.
// - sessionIn() is the SessionIn every call in §52.3 sends; applySessionOut(out) rewrites the cache and gives the line to print
//   (a notice, or a warning), which mcCall prints once per process.
// - The words (§52.7, exactly) are here, so every command says them the same way.
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync, renameSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { orbitHome, ensureHome } from './store.js';

/** §52.1: a Claude session id is 8–64 characters of [A-Za-z0-9-]. */
export const CLAUDE_SESSION_RE = /^[A-Za-z0-9-]{8,64}$/;
/** §52.1: an identity id (the default `gs-<seatId>`, a named one newId('gs')); a cache naming anything else is corrupt. */
const GS_ID_RE = /^gs-[a-z0-9-]{1,120}$/;

/** §52.3: the calls that take `session`. The seat calls (groundSession included; getTaskDigests: §68.5, Mission Control 0.21.8) and the person calls. */
export const SEAT_SESSION_CALLS = Object.freeze(['createTask', 'closeTask', 'getTask', 'listTasks', 'getResultDownload', 'mintRtdbToken', 'groundSession', 'getTaskDigests']);
export const PERSON_SESSION_CALLS = Object.freeze(['answerItem', 'clearItem', 'listItems', 'unstickTask']); // unstickTask: §53.2 (0.16.0)
export const SESSION_CALLS = Object.freeze([...SEAT_SESSION_CALLS, ...PERSON_SESSION_CALLS]);

/** The Claude Code session this process runs in (CLAUDE_CODE_SESSION_ID), or null: a plain terminal, or an id of another shape. */
export function claudeSessionId(env = process.env) {
  const v = typeof env.CLAUDE_CODE_SESSION_ID === 'string' ? env.CLAUDE_CODE_SESSION_ID.trim() : '';
  return CLAUDE_SESSION_RE.test(v) ? v : null;
}

export const sessionsDir = () => join(orbitHome(), 'sessions');
const bindingPath = (csid) => join(sessionsDir(), `${csid}.json`);

/** §52.7 (V179): a Claude session recorded under another of the person's seats, said once. */
export const OTHER_SEAT_LINE = 'This Claude Code session is recorded under another of your seats (a re-enrolled device?), so it runs as the default without session identities. Start a new session, or /clear, to use them.';

/**
 * The cached { id, name } of Claude session `csid`, { plain: true, id: null, name: null } for one marked a plain terminal (V179), or
 * null: none, or a file that isn't one of those (corrupt: never trusted).
 */
export function readBinding(csid) {
  if (!csid || !CLAUDE_SESSION_RE.test(csid)) return null;
  const p = bindingPath(csid);
  if (!existsSync(p)) return null;
  try {
    const v = JSON.parse(readFileSync(p, 'utf8'));
    if (v && typeof v === 'object' && v.plain === true && Object.keys(v).length === 1) return { plain: true, id: null, name: null };
    if (!v || typeof v !== 'object' || typeof v.id !== 'string' || !GS_ID_RE.test(v.id)) return null;
    if (v.name !== null && typeof v.name !== 'string') return null;
    return { id: v.id, name: v.name };
  } catch {
    return null;
  }
}

/** Write Claude session `csid`'s cache, { id, name } or V179's { plain: true } (atomic, 0600; the folder 0700). → the path. */
export function writeBinding(csid, { id, name, plain = false }) {
  if (!csid || !CLAUDE_SESSION_RE.test(csid)) throw new Error('writeBinding needs a Claude session id');
  ensureHome();
  const dir = sessionsDir();
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const p = bindingPath(csid);
  const tmp = `${p}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(plain ? { plain: true } : { id, name: name ?? null }) + '\n', { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, p);
  return p;
}

/** Remove Claude session `csid`'s cache (a cached id Mission Control doesn't know). */
export function dropBinding(csid) {
  if (!csid || !CLAUDE_SESSION_RE.test(csid)) return;
  const p = bindingPath(csid);
  if (existsSync(p)) unlinkSync(p);
}

/**
 * §52.2 SessionIn: this Claude session and its cached identity. The cached id always goes with it (§52.3's pins, t-0416). A Claude
 * session marked a plain terminal (V179) goes as one: { claudeSessionId: null, id: null }.
 */
export function sessionIn() {
  const csid = claudeSessionId();
  const b = csid ? readBinding(csid) : null;
  if (b?.plain) return { claudeSessionId: null, id: null };
  return { claudeSessionId: csid, id: b?.id ?? null };
}

/** Is this Claude session marked a plain terminal (V179)? */
export const isPlainMarked = () => Boolean(readBinding(claudeSessionId())?.plain);

/** The name this session runs as, from its cache: a named identity's, else "default". */
export function ownName() {
  return readBinding(claudeSessionId())?.name ?? 'default';
}

/**
 * §52.7: an answer's SessionOut rewrites the cache (when this is a Claude session, and only when it differs from the file, which
 * also replaces a corrupt one). → the line to print (the notice, or the warning that another tab held the identity), or null.
 */
export function applySessionOut(out, now = Date.now()) {
  if (!out || typeof out !== 'object' || typeof out.id !== 'string') return null;
  const csid = claudeSessionId();
  if (csid) {
    const want = { id: out.id, name: out.isDefault ? null : (out.name ?? null) };
    const have = readBinding(csid);
    if (!have?.plain && (!have || have.id !== want.id || have.name !== want.name)) writeBinding(csid, want); // V179: the mark stays
  }
  const lines = [];
  if (out.notice?.code === 'identity_moved') lines.push(movedLine(out.notice.name));
  else if (out.notice?.code === 'identity_retired') lines.push(retiredLine(out.notice.name));
  if (out.warning?.code === 'session_active' && out.warning.where === 'other_tab') lines.push(otherTabLine(out.warning.name, out.warning.lastActiveAt, now));
  if (out.warning?.code === 'session_active' && out.warning.where === 'same_session_twice') lines.push(sameSessionLine(out.warning.lastActiveAt, now));
  return lines.length ? lines.join('\n') : null;
}

// ---------------------------------------------------------------------------------------------------------------------
// §52.7's words, exactly.

/** Whole minutes since `iso` (never below 0). */
export function minutesSince(iso, now = Date.now()) {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? Math.max(0, Math.round((now - t) / 60000)) : 0;
}
const minutesAgo = (iso, now) => {
  const n = minutesSince(iso, now);
  return `${n} minute${n === 1 ? '' : 's'} ago`;
};
/** Conflict 2's <when>: a relative time (design 8.6: "last active yesterday"); "not open" with none (§52.8's words). */
export function lastActiveWords(iso, now = Date.now()) {
  if (typeof iso !== 'string' || !Number.isFinite(Date.parse(iso))) return 'not open';
  const m = minutesSince(iso, now);
  if (m < 60) return `last active ${m} minute${m === 1 ? '' : 's'} ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `last active ${h} hour${h === 1 ? '' : 's'} ago`;
  const d = Math.floor(h / 24);
  return d === 1 ? 'last active yesterday' : `last active ${d} days ago`;
}

export const otherTabLine = (name, lastActiveAt, now = Date.now()) =>
  `${name} is active in another session (last active ${minutesAgo(lastActiveAt, now)}). Using one session in two tabs mixes their replies and records. Close the other tab, or use another name.`;
export const takeOverLine = (name) => `To move it here anyway: orbit session use ${name} --take-over`;
export const sameSessionLine = (lastActiveAt, now = Date.now()) =>
  `This session is open in another tab too (last active ${minutesAgo(lastActiveAt, now)}). Close one of them: two tabs as one session mix their replies and records.`;
export const movedLine = (name) => `${name} moved to another tab; this session is now the default.`;
export const retiredLine = (name) => `${name} was retired; this session is now the default.`;

/** A shell word, quoted only when it needs it. */
const shellWord = (w) => (/^[\w@%+=:,./-]+$/.test(w) ? w : `'${String(w).replace(/'/g, `'\\''`)}'`);

/**
 * Conflict 2 (§52.5, §52.7): 409 task_owned_by_session's details → the question, then the two commands (`command` is the one that
 * was run, its words without the flags). The owner's name is null for the default.
 */
export function conflictLines(details, command, now = Date.now()) {
  const owner = details?.name ?? 'the default';
  const own = ownName();
  const cmd = ['orbit', ...command].map(shellWord).join(' ');
  return [
    `${details?.taskId} is ${owner}'s (${lastActiveWords(details?.lastActiveAt, now)}). Handle it as ${owner} here, or move it to this session (${own})?`,
    `  ${cmd} --as-owner${claudeSessionId() && !isPlainMarked() ? '' : ' (needs a Claude Code session)'}`, // §52.7 (V179): refused from a plain terminal
    `  ${cmd} --take-over`,
  ];
}

/** close, pull and answer's two flags (§52.5): --as-owner → as: 'owner', --take-over → takeOver: true; never both (exit 2). */
export function ownerFlags(args) {
  if (args['as-owner'] && args['take-over']) throw Object.assign(new Error('--as-owner or --take-over, not both'), { exitCode: 2 });
  return { ...(args['as-owner'] && { as: 'owner' }), ...(args['take-over'] && { takeOver: true }) };
}

/** Conflict 2's exit code: the user picks one of the two commands. */
export const EXIT_CONFLICT = 3;

/**
 * A 409 task_owned_by_session from close, pull or answer (§52.5) → its question and the two commands printed (stdout; JSON with
 * --json), and exit 3. → the exit code, or null when `e` is anything else. `name` and `argv` are the command as it was run.
 */
export function onConflict(e, name, argv, { json = false } = {}) {
  if (!(e && e.status === 409 && e.code === 'task_owned_by_session')) return null;
  const details = e.body?.error?.details ?? {};
  const lines = conflictLines(details, [name, ...argv.filter((a) => a !== '--as-owner' && a !== '--take-over' && a !== '--json')]);
  if (json) console.log(JSON.stringify({ conflict: 'task_owned_by_session', ...details, question: lines[0], commands: lines.slice(1).map((l) => l.trim()) }, null, 2));
  else for (const l of lines) console.log(l);
  return EXIT_CONFLICT;
}
