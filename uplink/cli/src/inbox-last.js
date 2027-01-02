// §75.5 (Uplink 0.24.0, R66-A4a): when this session last read its inbox, so that a second `orbit inbox` within INBOX_WAIT_S asks
// nothing and says so in one line. The rule above all: somebody who waits for a report never misses one. Whatever is missing, broken,
// from the future or can't be read here means "ask", with no error and no word; the short line never says that nothing is new.
//
// $ORBIT_HOME/inbox-last/ (0700; made by a run before its first call; each file 0600, written whole under a temporary name in the
// folder, then renamed):
// - s-<CLAUDE_CODE_SESSION_ID>.json, or p-<parent process id>.json in a plain terminal (none when that id is 1 or less: such a run
//   always asks): { format: 1, key, askedAt }. `key` is a sha256 of all that makes it the same question (keyOf); `askedAt` is the time
//   before the run's first call (ms). Nothing else: no task, title, brief, report, name or seat key, so nothing stays on the disk that
//   the seat may no longer read. Files untouched for a day go when one is written.
// - again.json { at } (ms): "ask again", for every session of this computer (askAgain). Written by `orbit watch` when it starts
//   (bin/orbit.js: an inbox run while it arms asks), when it is armed and at a ring, each before its line is printed, and by bin/orbit.js after send, answer, clear, close, steer and cancel. When it can't
//   be written, the kept files are deleted instead. No folder, no mark: no run is kept or under way (a refused send writes nothing, 91.3).
// A watch started before this version knows nothing of again.json: `seenAt` in last-ring.json and last-ring/*.json, which every version
// writes at a ring, counts as a mark too. A run is answered short only when the newest mark is earlier than its `askedAt`, and when
// the marks are as they were when that run began (marksNow, part of the key): a clock set back can't hide a mark.
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { orbitHome } from './store.js';
import { claudeSessionId } from './session.js';
import { writeJsonAtomic, readJsonSoft } from './usage.js';

/** How long a read of the inbox holds, in seconds. */
export const INBOX_WAIT_S = 60;
/** The seconds in force: ORBIT_TEST_INBOX_WAIT_S (a whole number) when ORBIT_TEST_MODE is set (tests only, TESTING.md), as watchFloorS. */
export const inboxWaitS = (env = process.env) => (env.ORBIT_TEST_MODE && /^\d+$/.test(env.ORBIT_TEST_INBOX_WAIT_S ?? '') ? Number(env.ORBIT_TEST_INBOX_WAIT_S) : INBOX_WAIT_S);

const FORMAT = 1;
const DAY_MS = 24 * 60 * 60 * 1000;
const dir = () => join(orbitHome(), 'inbox-last');
const againPath = () => join(dir(), 'again.json');
const isKept = (name) => name !== 'again.json'; // a session's file, or what is left of a write that failed

/** This session's file name, or null when it has none. Pure. */
export const keptName = (csid = claudeSessionId(), ppid = process.ppid) => (csid ? `s-${csid}.json` : ppid > 1 ? `p-${ppid}.json` : null);

/** The question's hash: `parts` in their order (a missing one is null). Pure. */
export const keyOf = (parts) => createHash('sha256').update(JSON.stringify(parts.map((p) => p ?? null))).digest('hex');

/** The time a mark's file names: -Infinity with no file; Infinity (later than any run) when it can't be read or holds no time. */
function markAt(p, timeOf) {
  try {
    const t = timeOf(JSON.parse(readFileSync(p, 'utf8')));
    return Number.isFinite(t) ? t : Infinity;
  } catch (e) {
    return e.code === 'ENOENT' ? -Infinity : Infinity;
  }
}

/** The newest mark there is (ms). */
function newestMark() {
  const seenAt = (v) => Date.parse(v.seenAt);
  const rings = join(orbitHome(), 'last-ring');
  let names;
  try { names = readdirSync(rings).filter((f) => f.endsWith('.json')); } catch (e) { if (e.code !== 'ENOENT') return Infinity; names = []; }
  return Math.max(markAt(againPath(), (v) => v.at), markAt(join(orbitHome(), 'last-ring.json'), seenAt), ...names.map((f) => markAt(join(rings, f), seenAt)));
}

/**
 * The marks as they are now, for the question's key (keyOf): their times as written, or what stands in their place (null: no file;
 * 'x': unreadable). A mark written after a run began changes the key even when its time is earlier than that run's (a clock set back),
 * so the next run asks. Times and identity file names only: nothing of a task. Read once, before the run's first call.
 */
export function marksNow() {
  const raw = (p, field) => {
    try {
      const v = JSON.parse(readFileSync(p, 'utf8'));
      return v && typeof v === 'object' ? (v[field] ?? 'x') : 'x';
    } catch (e) {
      return e.code === 'ENOENT' ? null : 'x';
    }
  };
  const rings = join(orbitHome(), 'last-ring');
  let names;
  try { names = readdirSync(rings).filter((f) => f.endsWith('.json')).sort(); } catch (e) { names = e.code === 'ENOENT' ? [] : ['x']; }
  return [raw(againPath(), 'at'), raw(join(orbitHome(), 'last-ring.json'), 'seenAt'), ...names.map((f) => [f, raw(join(rings, f), 'seenAt')])];
}

/** How many whole seconds ago this session asked the very question `key`, when that still holds; null: ask. The marks are read last. */
export function askedAgo(key, now = Date.now()) {
  const name = keptName();
  const v = name && readJsonSoft(join(dir(), name));
  if (!v || v.format !== FORMAT || v.key !== key || !Number.isFinite(v.askedAt)) return null;
  const ago = now - v.askedAt;
  if (ago < 0 || ago >= inboxWaitS() * 1000 || newestMark() >= v.askedAt) return null;
  return Math.floor(ago / 1000);
}

/**
 * The askedAt of this session's kept read while it can still answer a run short (within INBOX_WAIT_S, not from the future), else
 * null. `orbit watch` listens from it (src/commands/watch.js): a session arms its watch as a background command and runs the inbox at
 * once, before the watch is armed, so that run can be answered short; a report that came after the kept read then still rings.
 */
export function heldFrom(now = Date.now()) {
  const name = keptName();
  const v = name && readJsonSoft(join(dir(), name));
  if (!v || v.format !== FORMAT || !Number.isFinite(v.askedAt)) return null;
  const ago = now - v.askedAt;
  return ago >= 0 && ago < inboxWaitS() * 1000 ? v.askedAt : null;
}

/** A run begins: the folder is there before its first call, so a mark during it finds it → the time (`askedAt`). Never an error. */
export function startAsking() {
  try {
    if (keptName()) mkdirSync(dir(), { recursive: true, mode: 0o700 });
    chmodSync(dir(), 0o700);
  } catch { /* not kept, or win32 */ }
  return Date.now();
}
/** Delete the kept files that `due(path)` picks; one that can't be deleted is emptied (an empty one means "ask"). */
function drop(due) {
  let names = [];
  try { names = readdirSync(dir()).filter(isKept); } catch { /* none */ }
  for (const p of names.map((f) => join(dir(), f))) {
    try {
      if (due(p)) unlinkSync(p);
    } catch (e) {
      if (e?.code === 'ENOENT') continue; // another run took it away first: writing would leave an empty file behind
      try { writeFileSync(p, ''); } catch { /* gone, or no file */ }
    }
  }
}

/** Keep that this session asked the question `key` at `askedAt` (startAsking's); never an error (the next run asks). */
export function keepAsked(key, askedAt) {
  const name = keptName();
  if (!name) return;
  try {
    drop((p) => Date.now() - statSync(p).mtimeMs > DAY_MS);
    writeJsonAtomic(join(dir(), name), { format: FORMAT, key, askedAt });
  } catch { /* the next run asks */ }
}

/** The mark "ask again", now, for every session of this computer; never an error. */
export function askAgain() {
  if (!existsSync(dir())) return;
  const mark = { at: Date.now() };
  try {
    writeJsonAtomic(againPath(), mark);
  } catch {
    try { writeFileSync(againPath(), JSON.stringify(mark), { mode: 0o600 }); } catch { drop(() => true); } // win32: a rename over a file that is being read can fail
  }
}
