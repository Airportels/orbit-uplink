// §70.3 (Uplink 0.21.13): a ground session's local records, read by the hooks without a network call. All in the Orbit home, each
// file written whole (write, then rename), never printed:
// - ground-task.json { <claudeSessionId>: { taskId, title, startedAt, lastReportAt } }: the session's open ground task (orbit task
//   start writes it, orbit task done removes it), under ground-task.lock.
// - ground-turns/<claudeSessionId>.json { promptAt, gated, reportedAt, held }: the turn the Stop hook judges. The prompt hook starts
//   a turn; the gate marks a gated tool used; orbit task report / done mark a report; the Stop hook marks the one hold.
// - hook-skipped.json { count }: §70.3's "hook skipped", a hook that couldn't read its state; the next post sends it (hookSkipped)
//   and takes what it sent off on a 2xx.
// - ground-start-failed.json { <claudeSessionId>: { at, why } }: orbit task start that Mission Control couldn't answer (unreachable,
//   a 5xx, 404 session_not_tracked: Orbit's fault, never the person's). For START_FAILED_TTL_MS the gate lets the work go on with no
//   open task, counts one "hook skipped" a turn and says one line why (70.3, t-1655 MUST-1); a later start that works clears it.
// - untracked.json { <claudeSessionId>: { at } }: orbit session untrack's sessions (track removes one). Tracking off: every hook does
//   nothing, and the session's spend is neither collected nor sent (§69.2).
// - mc-contract.json { contract, at }: Mission Control's contract as whoami last said (at most an hour old for the hooks to act on;
//   the session start hook, orbit task start and the status line's sender refresh it). Below 0.21.13 (or unknown) the hooks do
//   nothing: a gate that asks for orbit task start against a Mission Control that can't start one would stop the person's work.
// The account (70.3): oauthAccount.emailAddress from <CLAUDE_CONFIG_DIR, else the home folder>/.claude.json, sent with
// startGroundTask, every report and postGroundUsage; unreadable: sent without it; never printed.
import { existsSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { orbitHome } from './store.js';
import { writeJsonAtomic, readJsonSoft } from './usage.js';
import { takeLockFile } from './lockfile.js';
import { CLAUDE_SESSION_RE } from './session.js';
import { SPEND_MIN } from './spend.js';

export const groundPaths = {
  tasks: () => join(orbitHome(), 'ground-task.json'),
  lock: () => join(orbitHome(), 'ground-task.lock'),
  turns: () => join(orbitHome(), 'ground-turns'),
  turn: (sid) => join(orbitHome(), 'ground-turns', `${sid}.json`),
  skipped: () => join(orbitHome(), 'hook-skipped.json'),
  untracked: () => join(orbitHome(), 'untracked.json'),
  startFailed: () => join(orbitHome(), 'ground-start-failed.json'),
  contract: () => join(orbitHome(), 'mc-contract.json'),
};
export const CONTRACT_TTL_MS = 3600_000;
/** How long a failed orbit task start lets the gate pass (then it asks for orbit task start again, which may fail again). */
export const START_FAILED_TTL_MS = 15 * 60_000;
/** §70.2's account rule: 3–254 characters with exactly one "@". */
export const isEmail = (e) => typeof e === 'string' && e.length >= 3 && e.length <= 254 && e.split('@').length === 2;
export const isSessionId = (s) => typeof s === 'string' && CLAUDE_SESSION_RE.test(s);

/** A ground state file that exists but isn't a JSON object: the hooks fail open on it (70.3). */
export class GroundStateError extends Error {}

/** The file's object; missing → {}; unreadable or not an object → GroundStateError. */
function readStrict(p) {
  let raw;
  try {
    raw = readFileSync(p, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return {};
    throw new GroundStateError(`${p}: ${e.code ?? e.message}`);
  }
  let v;
  try { v = JSON.parse(raw); } catch { throw new GroundStateError(`${p} is not JSON`); }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new GroundStateError(`${p} is not an object`);
  return v;
}

// ── the open task ──
/** Every session's open task (GroundStateError when the file is unreadable). */
export const readGroundTasks = () => readStrict(groundPaths.tasks());
/** Session `sid`'s open task { taskId, title, startedAt, lastReportAt }, or null (GroundStateError when unreadable). */
export function openTask(sid) {
  const all = isSessionId(sid) ? readGroundTasks() : null;
  const e = all && Object.hasOwn(all, sid) ? all[sid] : null; // §89.1: its own key only
  return e && typeof e === 'object' && typeof e.taskId === 'string' ? e : null;
}
/** Change the file under its lock: `fn(all)` edits the object in place. → true, or false when the lock is busy past 3 s. */
export function editGroundTasks(fn) {
  const lock = takeLockFile(groundPaths.lock(), { waitMs: 3000 });
  if (!lock.release) return false;
  try {
    let all;
    try { all = readGroundTasks(); } catch { all = {}; } // an unreadable file is replaced whole: the open task is Mission Control's
    fn(all);
    writeJsonAtomic(groundPaths.tasks(), all);
    return true;
  } finally {
    lock.release();
  }
}

// ── the turn ──
export function readTurn(sid) {
  return isSessionId(sid) ? readStrict(groundPaths.turn(sid)) : {};
}
export function writeTurn(sid, turn) {
  if (!isSessionId(sid)) return;
  mkdirSync(groundPaths.turns(), { recursive: true, mode: 0o700 });
  writeJsonAtomic(groundPaths.turn(sid), turn);
}
/** Merge `patch` into session `sid`'s turn (an unreadable one is replaced). Never throws. */
export function patchTurn(sid, patch) {
  try {
    let t;
    try { t = readTurn(sid); } catch { t = {}; }
    writeTurn(sid, { ...t, ...patch });
  } catch { /* best effort */ }
}

// ── hook skipped ──
export function readHookSkipped() {
  const n = readJsonSoft(groundPaths.skipped())?.count;
  return Number.isInteger(n) && n > 0 ? Math.min(n, 10_000) : 0;
}
/** One more "hook skipped" (70.3). Never throws. */
export function bumpHookSkipped() {
  try {
    const lock = takeLockFile(`${groundPaths.skipped()}.lock`, { waitMs: 500 });
    try { writeJsonAtomic(groundPaths.skipped(), { count: Math.min(readHookSkipped() + 1, 10_000), at: new Date().toISOString() }); } finally { lock.release?.(); }
  } catch { /* nothing to record it in */ }
}
/** After a 2xx that carried `sent`: take that many off (more may have been counted meanwhile). Never throws. */
export function takeHookSkipped(sent) {
  if (!sent) return;
  try {
    const lock = takeLockFile(`${groundPaths.skipped()}.lock`, { waitMs: 1000 });
    try {
      const left = Math.max(0, readHookSkipped() - sent);
      if (left) writeJsonAtomic(groundPaths.skipped(), { count: left, at: new Date().toISOString() });
      else if (existsSync(groundPaths.skipped())) unlinkSync(groundPaths.skipped());
    } finally { lock.release?.(); }
  } catch { /* sent again next time: an overcount of a gap, never a lost one */ }
}

// ── a start Mission Control couldn't answer (70.3: failing open) ──
/** Record that orbit task start failed for session `sid` (`why`: a short code, never text from the person). Never throws. */
export function noteStartFailed(sid, why, nowMs = Date.now()) {
  if (!isSessionId(sid)) return;
  try {
    const v = readJsonSoft(groundPaths.startFailed()) ?? {};
    for (const [k, e] of Object.entries(v)) if (!(nowMs - Date.parse(e?.at) < START_FAILED_TTL_MS)) delete v[k]; // the stale ones go
    v[sid] = { at: new Date(nowMs).toISOString(), why: String(why).slice(0, 60) };
    writeJsonAtomic(groundPaths.startFailed(), v);
  } catch { /* best effort: without it the gate asks for orbit task start again */ }
}
/** Session `sid`'s failed start ({ at, why }) while under START_FAILED_TTL_MS old, else null. Never throws. */
export function startFailedOf(sid, nowMs = Date.now()) {
  const v = isSessionId(sid) ? readJsonSoft(groundPaths.startFailed()) : null;
  const e = v && typeof v === 'object' && Object.hasOwn(v, sid) ? v[sid] : null; // §89.1: its own key only
  const at = Date.parse(e?.at);
  return e && at <= nowMs + 5000 && nowMs - at < START_FAILED_TTL_MS ? { at: e.at, why: typeof e.why === 'string' ? e.why : 'unknown' } : null;
}
/** A start that worked: the session's failed start goes. Never throws. */
export function clearStartFailed(sid) {
  try {
    const v = readJsonSoft(groundPaths.startFailed());
    if (!v || typeof sid !== 'string' || !Object.hasOwn(v, sid)) return; // t-7462: its own key only
    delete v[sid];
    writeJsonAtomic(groundPaths.startFailed(), v);
  } catch { /* best effort */ }
}

// ── tracking ──
/** Is session `sid` untracked (orbit session untrack)? An unreadable record reads as tracked. */
export function isUntracked(sid) {
  const v = readJsonSoft(groundPaths.untracked());
  return Boolean(isSessionId(sid) && v && Object.hasOwn(v, sid) && v[sid]); // t-7462: its own key only (a session id may be `constructor`)
}
/** Record orbit session untrack (`off` true) or track (false) for session `sid`. Never throws. */
export function setUntracked(sid, off) {
  if (!isSessionId(sid)) return;
  try {
    const v = readJsonSoft(groundPaths.untracked()) ?? {};
    if (off) v[sid] = { at: new Date().toISOString() };
    else delete v[sid];
    writeJsonAtomic(groundPaths.untracked(), v);
  } catch { /* best effort */ }
}

// ── the account ──
/** The Claude account's email (70.3), or null. Never printed, never thrown. */
export function accountEmail(env = process.env) {
  try {
    const dir = env.CLAUDE_CONFIG_DIR || homedir();
    const v = JSON.parse(readFileSync(join(dir, '.claude.json'), 'utf8'));
    const e = v?.oauthAccount?.emailAddress;
    return isEmail(e) ? e : null;
  } catch {
    return null;
  }
}
/** `{ account: { email } }` to spread into a call's body, or {}. */
export const accountPart = (env = process.env) => { const e = accountEmail(env); return e ? { account: { email: e } } : {}; };

// ── Mission Control's contract ──
/** The kept contract when it is under `ttlMs` old, else null. */
export function keptContract(nowMs = Date.now(), ttlMs = CONTRACT_TTL_MS) {
  const v = readJsonSoft(groundPaths.contract());
  const at = Date.parse(v?.at);
  return typeof v?.contract === 'string' && at <= nowMs + 5000 && nowMs - at < ttlMs ? v.contract : null;
}
export function keepContract(contract) {
  if (typeof contract !== 'string' || !/^\d+\.\d+\.\d+/.test(contract)) return;
  try { writeJsonAtomic(groundPaths.contract(), { contract, at: new Date().toISOString() }); } catch { /* best effort */ }
}
const ver = (v) => String(v).split(/[.-]/).slice(0, 3).map((n) => Number.parseInt(n, 10) || 0);
export function contractAtLeast(contract, min = SPEND_MIN) {
  if (typeof contract !== 'string') return false;
  const a = ver(contract);
  const b = ver(min);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return true;
}
/** whoami's contract through `client` (a seat client), kept; null when the call fails. */
export async function refreshContract(client) {
  try {
    const who = await client.call('whoami', {}, { session: false });
    keepContract(who?.contract);
    return typeof who?.contract === 'string' ? who.contract : null;
  } catch {
    return null;
  }
}
/** The kept contract, else whoami's. */
export async function contractOf(client) {
  return keptContract() ?? (await refreshContract(client));
}
