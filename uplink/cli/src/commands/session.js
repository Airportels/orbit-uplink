// orbit session new <name> | use <name> [--take-over] | default | list | retire <name> | untrack | track [--json] (§52.2, §52.7, v0.15.0):
// this Claude session's identity, through groundSession's ops (a seat call; mcCall sends `session` and rewrites the cache from the
// answer). new, use, untrack and track need a Claude Code session (CLAUDE_CODE_SESSION_ID); default, list and retire don't. Against a
// Mission Control older than 0.15.0 (no groundSession: a 404 that isn't Mission Control's own JSON) it says it needs 0.15.0; every other
// command works as before. A name is a label, never an instruction (R31): shown as given.
// `start --hook` (§52.7, GS1 Task 5) is the plugin's start hook's: see startHook below.
import { startStep } from '../statusline-step.js';
import { mkdirSync, readFileSync, writeFileSync, chmodSync, readdirSync, unlinkSync, renameSync, statSync, writeSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { parseArgs } from '../args.js';
import { requireSeat, readSeat, orbitHome, ensureHome, isGroundSeat } from '../store.js';
import { setUntracked, isUntracked, keptContract, refreshContract, contractAtLeast } from '../ground-task.js';
import { spendAtTracking, transcriptOf } from '../ground-spend.js';
import { seatClient, onOverUse } from '../mc.js';
import { McError, OrbitError, wordsOf } from '../errors.js';
import { claudeSessionId, CLAUDE_SESSION_RE, otherTabLine, takeOverLine, sameSessionLine, lastActiveWords, sessionsDir, isPlainMarked, OTHER_SEAT_LINE } from '../session.js';
import { collectStatus, formatBlock, stuckFor, hookRules } from './status.js';
import { isWindows } from '../platform.js';
import { git } from '../git.js';

const USAGE = 'orbit session new <name> | use <name> [--take-over] | default | list | retire <name> | untrack | track [--json]';
const OPS = ['new', 'use', 'default', 'list', 'retire', 'untrack', 'track'];
const NEEDS_CLAUDE = ['new', 'use', 'default', 'untrack', 'track']; // default is `use default`, which Mission Control refuses without one (V179)
const usage = (m) => new OrbitError(`${m}\nusage: ${USAGE}`, { exitCode: 2 });

/**
 * groundSession on a Mission Control without it: the function doesn't exist, so its 404 is the platform's page (the Functions
 * emulator's or Cloud Functions'), with no `{ error: { code } }` of Mission Control's own. groundSession's own 404s carry one.
 */
export const isTooOld = (e) => e instanceof McError && e.status === 404 && !e.body?.error?.code;

const HINTS = {
  bad_name: 'a name has 1–40 characters, no control characters, and is never "default"',
  name_taken: 'another live identity of this seat has that name (ignoring case): orbit session list',
  default_session: 'the default identity is never retired',
  not_found: 'no live identity of this seat has that name: orbit session list',
  needs_claude_session: 'run it in a Claude Code session (CLAUDE_CODE_SESSION_ID)',
  not_ground: 'only a ground seat has session identities',
};

const label = (gs) => (gs?.isDefault ? 'default' : gs?.name ?? '?');

export async function run(argv) {
  const args = parseArgs(argv, { booleans: ['json', 'take-over'] });
  const [op, ...rest] = args._;
  if (!op) throw usage('missing what to do');
  if (op === 'start') {
    if (argv.includes('--retry')) return retryStart(); // t-2463: the hook's detached child, never a person's
    if (!argv.includes('--hook')) throw usage('orbit session start runs only as the plugin\'s start hook: orbit session start --hook');
    return startHook();
  }
  if (!OPS.includes(op)) throw usage(`unknown: orbit session ${op}`);
  const named = ['new', 'use', 'retire'].includes(op);
  if (named && rest.length !== 1) throw usage(rest.length ? 'one name only (quote a name with spaces)' : `orbit session ${op} needs a name`);
  if (!named && rest.length) throw usage(`orbit session ${op} takes no name`);
  if (args['take-over'] && op !== 'use') throw usage('--take-over goes with orbit session use');
  if (NEEDS_CLAUDE.includes(op) && !claudeSessionId()) {
    process.stderr.write(`orbit session ${op} needs a Claude Code session\n`);
    return 1;
  }
  // V179: a Claude session recorded under another of the person's seats runs as a plain terminal: the ops say so (exit 1)
  if (isPlainMarked()) { process.stderr.write(`${OTHER_SEAT_LINE}\n`); return 1; }
  const seat = requireSeat();
  const mc = seatClient(seat);
  const body = op === 'new' ? { op, name: rest[0] }
    : op === 'use' ? { op, target: rest[0], ...(args['take-over'] && { takeOver: true }) }
    : op === 'default' ? { op: 'use', target: 'default' }
    : op === 'retire' ? { op, target: rest[0] }
    : { op };
  // §70.3 / §69.2 (t-1655): untrack takes effect on this device first (what was made while tracked is collected, then the hooks and the
  // spend reader stop), so turning tracking off never waits on Mission Control; it is told after, and a failure says so (exit 1)
  if (op === 'untrack') {
    const sid = claudeSessionId();
    if (contractAtLeast(keptContract())) spendAtTracking(sid, transcriptOf(sid), true);
    setUntracked(sid, true);
  }
  let r;
  try {
    r = await mc.call('groundSession', body);
  } catch (e) {
    if (op === 'untrack') process.stderr.write("tracking is off on this device (the hooks and the spend reader stop), but Mission Control didn't hear it: run orbit session untrack again to tell it\n");
    if (isTooOld(e)) throw new OrbitError('orbit session needs Mission Control 0.15.0 (this station runs an older one); every other command works as before', { code: 'mc_too_old', exitCode: 1 });
    if (e?.code === 'session_other_seat') { process.stderr.write(`${OTHER_SEAT_LINE}\n`); return 1; } // V179, found by this call
    if (e instanceof McError && wordsOf(HINTS, e.code)) e.hint = wordsOf(HINTS, e.code);
    throw e;
  }
  if (args.json) {
    console.log(JSON.stringify(r, null, 2));
    return op === 'use' || op === 'default' ? (r.bound === false ? 3 : 0) : 0;
  }
  switch (op) {
    case 'new':
      console.log(`Session: ${label(r.session ?? r.created)}`);
      return 0;
    case 'use':
    case 'default':
      if (r.bound === false) { // §52.4 moment 1: another tab holds it and was active; nothing changed
        const w = r.warning ?? {};
        console.log(otherTabLine(w.name ?? rest[0], w.lastActiveAt));
        console.log(takeOverLine(w.name ?? rest[0]));
        return 3;
      }
      console.log(`Session: ${label(r.session)}`);
      return 0;
    case 'list': {
      const mine = r.session?.id;
      for (const gs of r.sessions ?? []) {
        const where = gs.isDefault ? 'shared' : gs.current ? (gs.current.lastActiveAt ? lastActiveWords(gs.current.lastActiveAt) : 'open') : 'not open';
        console.log(`${gs.id === mine ? '*' : ' '} ${label(gs)} · ${where}`);
      }
      return 0;
    }
    case 'retire': {
      const moved = r.movedTasks ?? [];
      console.log(`retired ${label(r.retired)}; ${moved.length ? `its open task${moved.length === 1 ? '' : 's'} moved to the default:` : 'it had no open tasks'}`);
      for (const id of moved) console.log(id);
      return 0;
    }
    case 'untrack': // §70.3: the hooks do nothing and no spend is collected or sent (§69.2's "off"); set above, before the call
      console.log('this session is not tracked now: its work records are deleted, and none is written until orbit session track');
      return 0;
    case 'track': {
      const sid = claudeSessionId();
      if (isUntracked(sid)) spendAtTracking(sid, transcriptOf(sid), false); // §69.2's Off rule (t-1655 SHOULD-1): what was made while off is skipped, never sent
      setUntracked(sid, false);
      console.log('this session is tracked');
      return 0;
    }
  }
  return 0;
}

// ---------------------------------------------------------------------------------------------------------------------
// §52.7: orbit session start --hook. The plugin's SessionStart hook pipes Claude Code's hook JSON (session_id, source, cwd, model)
// here, with ORBIT_CLAUDE_PID naming the Claude Code process it runs under. It prints today's start block (status --hook's) with the
// session line, and the lines after it. It never asks, never fails the session (exit 0 always), and keeps status --hook's budget:
// the start call, the status calls and the open tasks run at once, each under one deadline. The status calls and the task list go
// without `session`: the start call must be the first a new Claude session makes, or a /clear's identity can't move to it.
// - /clear and a fork: the tab's last Claude session id is kept per Claude Code process ($ORBIT_HOME/sessions/tabs/<pid>.json, the
//   pid and its start time from the hook). A `clear` sends it as previousClaudeSessionId, a `fork` as forkedFrom (Claude Code's input
//   names neither). V180 (t-0482): the file holds the process's start time and is trusted only when it matches (a reused pid has
//   another); without a start time (the hook's walk couldn't tell) no file is written or read; files of processes gone are pruned.
// - Against Mission Control unreachable or older than 0.15.0, the block has no session line.

const START_SOURCES = ['startup', 'resume', 'clear', 'compact', 'fork'];
const OPEN = ['sending', 'ready', 'waiting', 'claimed', 'working', 'blocked', 'delivered'];
const WAITING_FOR_YOU = ['delivered', 'blocked'];
const HOOK_MS = 1500;

/** The hook's JSON from stdin (nothing on a terminal; a cap, never a hang). → {} when there is none or it isn't JSON. */
function readHookInput() {
  if (process.stdin.isTTY) return {};
  try {
    const raw = readFileSync(0, 'utf8');
    const v = raw.length <= 1_000_000 ? JSON.parse(raw || '{}') : {};
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

const tabsDir = () => join(sessionsDir(), 'tabs');
const tabPath = (pid) => join(tabsDir(), `${pid}.json`);
/** Is process `pid` still there? (signal 0: ESRCH is gone; EPERM is someone else's, still there.) */
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e?.code === 'EPERM'; } };
/** V180: remove the tab files of processes that are gone (never this one's). */
export function pruneTabs(keepPid) {
  let names = [];
  try { names = readdirSync(tabsDir()); } catch { return; }
  for (const n of names) {
    const m = /^(\d{1,10})\.json$/.exec(n);
    if (!m || m[1] === String(keepPid)) continue;
    if (!alive(Number(m[1]))) { try { unlinkSync(join(tabsDir(), n)); } catch { /* another start pruned it */ } }
  }
}
/**
 * The tab's previous Claude session id (by the Claude Code process: its pid and start time), then this one kept in its place.
 * → the previous, or null. A file is trusted only when its start time is this process's (V180); with no start time, nothing at all.
 */
export function swapTab(pid, start, csid) {
  if (!/^\d{1,10}$/.test(String(pid ?? '')) || typeof start !== 'string' || !start || start.length > 100 || !csid) return null;
  let prev = null;
  try {
    const v = JSON.parse(readFileSync(tabPath(pid), 'utf8'));
    if (v?.start === start && typeof v.claudeSessionId === 'string' && CLAUDE_SESSION_RE.test(v.claudeSessionId) && v.claudeSessionId !== csid) prev = v.claudeSessionId;
  } catch { /* none yet */ }
  try {
    ensureHome();
    mkdirSync(tabsDir(), { recursive: true, mode: 0o700 });
    writeFileSync(tabPath(pid), JSON.stringify({ claudeSessionId: csid, start, at: new Date().toISOString() }) + '\n', { mode: 0o600 });
    chmodSync(tabPath(pid), 0o600);
  } catch { /* best effort: the next start still works, only a /clear's move is lost */ }
  pruneTabs(pid);
  return prev;
}

/** The folder's origin, for §24.2's project, without any userinfo (a token in a remote's URL never leaves this device). */
function remoteOf(cwd) {
  try {
    const u = (git(cwd, ['remote', 'get-url', 'origin'], { allowFail: true, timeout: 400 }) ?? '').trim(); // W6d: git by its full path
    return u ? u.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@]*@/i, '$1').slice(0, 300) : undefined;
  } catch {
    return undefined; // no git (no_git): no project, never a failed start
  }
}

/** §52.7's lines after today's block: the session line, the warnings, name_not_found's, the fork's, other identities' open tasks. */
export function startLines({ answer, tasks, seat, now = Date.now() }) {
  const me = answer?.session;
  if (!me || typeof me.id !== 'string') return [];
  const defaultId = `gs-${seat.seatId}`;
  const ownerOf = (t) => (t.ownerSession && typeof t.ownerSession.id === 'string' ? t.ownerSession : { id: defaultId, name: null });
  const mine = (Array.isArray(tasks) ? tasks : []).filter((t) => t.createdBy?.seatId === seat.seatId && OPEN.includes(t.state));
  const lines = [];
  if (me.isDefault) lines.push('Session: default · to name it, /orbit:orbit-session new <name>');
  else {
    const n = mine.filter((t) => ownerOf(t).id === me.id && WAITING_FOR_YOU.includes(t.state)).length;
    lines.push(`Session: ${me.name} · ${n} task${n === 1 ? '' : 's'} waiting for you`); // "1 task" (V180)
  }
  for (const w of answer.warnings ?? []) {
    if (w?.code === 'session_active' && w.where === 'other_tab') lines.push(otherTabLine(w.name, w.lastActiveAt, now), takeOverLine(w.name));
    else if (w?.code === 'session_active' && w.where === 'same_session_twice') lines.push(sameSessionLine(w.lastActiveAt, now));
    else if (w?.code === 'name_not_found') lines.push(`ORBIT_SESSION names no live session identity (${JSON.stringify(w.name)}): this session runs as the default. To see the identities: /orbit:orbit-session list`);
  }
  if (answer.forkedFrom?.name) lines.push(`Forked from ${answer.forkedFrom.name}'s session: to take it here, /orbit:orbit-session use ${answer.forkedFrom.name}`);
  const others = new Map();
  for (const t of mine) {
    const o = ownerOf(t);
    if (o.id === me.id) continue;
    const label = o.id === defaultId ? 'default' : (o.name ?? o.id);
    others.set(label, (others.get(label) ?? 0) + 1);
  }
  if (others.size) lines.push(`Other sessions' open tasks: ${[...others].map(([n, c]) => `${n} (${c})`).join(', ')}`);
  return lines;
}

/**
 * The hook's groundSession start (§52.7): Claude Code's hook input (source, cwd, model), the tab's previous Claude session id (a
 * /clear's or a fork's), ORBIT_SESSION, the folder's origin and the client. t-2463: `orbit task start`'s heal builds the same, with
 * source `resume` (registerSession).
 */
export function startBody({ input = {}, prev = null, env = process.env, cwd = process.cwd() } = {}) {
  const source = START_SOURCES.includes(input.source) ? input.source : 'startup';
  const wantName = (env.ORBIT_SESSION ?? '').trim();
  const model = typeof input.model === 'string' ? input.model : typeof input.model?.id === 'string' ? input.model.id : undefined;
  const remote = remoteOf(typeof input.cwd === 'string' && input.cwd ? input.cwd : cwd);
  const client = `claude-code${env.CLAUDE_CODE_ENTRYPOINT ? `/${env.CLAUDE_CODE_ENTRYPOINT}` : ''}`.slice(0, 100);
  return {
    op: 'start',
    source,
    ...(source === 'clear' && prev && { previousClaudeSessionId: prev }),
    ...(source === 'fork' && prev && { forkedFrom: prev }),
    ...(wantName && { wantName: wantName.slice(0, 200) }),
    ...(remote && { remote }),
    client,
    ...(model && { model: model.slice(0, 100) }),
  };
}

// t-2463 (R21): a start that isn't answered. Cold starts of Mission Control take 2.8–3.5 s, past the hook's 1.5 s, and a session
// whose start was never heard runs untracked (startGroundTask: 404 session_not_tracked).
// - The hook keeps the start it sent (sessions/starts/<csid>.json: { body, at }, 0600, atomic; a day at most) when it got no answer
//   in HOOK_MS, or Mission Control was unreachable or answered a 5xx, and, after the block is out, starts a detached
//   `orbit session start --retry` (no stdio, its own process group, unref'd): it never holds the session up or prints into it.
// - The retry sends the same body at RETRY_AT_MS after it starts (four tries over about 30 s, each RETRY_TRY_MS at most) and stops at
//   the first answer, at a 4xx (that is an answer too), when the kept start is gone (`orbit task start` healed the session, or
//   another retry did), or when this session's identity cache was written after the start was kept (a later call was answered:
//   Mission Control knows the session, and a second start could only undo a `use` made since). After the last try the kept start
//   stays, for the heal.
// - `orbit task start`, on 404 session_not_tracked, registers the session (registerSession): the kept start when there is one
//   and no identity was cached since it (t-2821: a later `use` or `new` makes it stale), else the same body with source `resume` (it keeps whatever identity the record has, and makes a tracked record of an id Mission
//   Control doesn't know), then tries startGroundTask once more. A session tracking was turned off for (orbit session untrack, or a
//   /clear of one) stays off: start never turns `tracked` back on (groundSession's start: `if (r.cs.tracked !== false)`).
export const RETRY_AT_MS = Object.freeze([2_000, 7_000, 15_000, 25_000]);
export const RETRY_TRY_MS = 6_000;
const START_KEEP_MS = 24 * 3600_000;
const startsDir = () => join(sessionsDir(), 'starts');
const startPath = (csid) => join(startsDir(), `${csid}.json`);
/** No answer (unreachable, a timeout) or a 5xx: worth another try. Any other answer is Mission Control's word. */
export const retryable = (e) => e instanceof McError && (e.status === 0 || e.status >= 500);

/** Keep Claude session `csid`'s unanswered start (atomic, 0600; the folder 0700), and drop kept starts over a day old. Never throws. */
export function keepStart(csid, body, now = Date.now()) {
  if (!csid || !CLAUDE_SESSION_RE.test(csid)) return false;
  try {
    ensureHome();
    mkdirSync(startsDir(), { recursive: true, mode: 0o700 });
    const p = startPath(csid);
    const tmp = `${p}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ body, at: new Date(now).toISOString() }) + '\n', { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, p);
  } catch { return false; }
  try {
    for (const n of readdirSync(startsDir())) {
      const f = join(startsDir(), n);
      try { if (now - statSync(f).mtimeMs > START_KEEP_MS) unlinkSync(f); } catch { /* gone */ }
    }
  } catch { /* none */ }
  return true;
}
/** The kept start of `csid`: { body, at }, or null (none, or a file that isn't one). */
export function keptStart(csid) {
  if (!csid || !CLAUDE_SESSION_RE.test(csid)) return null;
  try {
    const v = JSON.parse(readFileSync(startPath(csid), 'utf8'));
    if (!v || typeof v !== 'object' || v.body?.op !== 'start' || !START_SOURCES.includes(v.body.source) || !Number.isFinite(Date.parse(v.at))) return null;
    return { body: v.body, at: v.at };
  } catch { return null; }
}
/** Drop the kept start of `csid` (answered). Never throws. */
export function dropStart(csid) {
  if (!csid || !CLAUDE_SESSION_RE.test(csid)) return;
  try { unlinkSync(startPath(csid)); } catch { /* none */ }
}
/** Was `csid`'s identity cache written after `at` (a later call was answered for the session)? */
function cachedSince(csid, at) {
  try { return statSync(join(sessionsDir(), `${csid}.json`)).mtimeMs > Date.parse(at); } catch { return false; }
}

/** The hook's detached retry (see above). Test seam: ORBIT_START_RETRY_AT (ms, comma-separated), only with ORBIT_TEST_MODE set. */
function retryLater(csid, body) {
  if (!keepStart(csid, body)) return;
  try {
    const child = spawn(process.execPath, [process.argv[1], 'session', 'start', '--retry'], {
      detached: true, stdio: 'ignore', windowsHide: true, cwd: orbitHome(), env: { ...process.env, CLAUDE_CODE_SESSION_ID: csid },
    });
    child.on('error', () => {}); // never the session's problem: the kept start waits for the heal
    child.unref();
  } catch { /* the kept start waits for the heal */ }
}
function retryTimes(env = process.env) {
  if (!env.ORBIT_TEST_MODE || !env.ORBIT_START_RETRY_AT) return RETRY_AT_MS;
  const v = env.ORBIT_START_RETRY_AT.split(',').map(Number);
  return v.length && v.every((n) => Number.isInteger(n) && n >= 0 && n <= 60_000) ? v : RETRY_AT_MS;
}

/** `orbit session start --retry`: the detached child's tries (see above). Prints nothing; always 0. */
export async function retryStart({ at = retryTimes(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const csid = claudeSessionId();
  let seat = null;
  try { seat = readSeat(); } catch { seat = null; }
  if (!csid || !seat?.seatKey) return 0;
  const t0 = Date.now();
  for (const offset of at) {
    const wait = t0 + offset - Date.now();
    if (wait > 0) await sleep(wait);
    const kept = keptStart(csid);
    if (!kept) return 0; // healed, or answered for another try
    if (cachedSince(csid, kept.at) || isPlainMarked()) { dropStart(csid); return 0; }
    try {
      await seatClient(seat, { timeoutMs: RETRY_TRY_MS }).call('groundSession', kept.body);
      dropStart(csid);
      return 0;
    } catch (e) {
      if (!retryable(e)) { dropStart(csid); return 0; } // an answer: nothing a retry changes
    }
  }
  return 0; // still unanswered: the kept start stays for orbit task start's heal
}

/**
 * t-2463 step 2: register Claude session `csid` as the start hook does (`mc` sends `session` from CLAUDE_CODE_SESSION_ID): its kept
 * start while no identity was cached since it (t-2821), else the hook's body with source `resume`. → the answer (the kept start dropped); throws Mission Control's error.
 */
export async function registerSession(mc, csid) {
  // t-2821 (t-2769 SHOULD-1): the retry's guard here too. A kept start older than this session's identity cache is stale (a `use`
  // or `new` was answered since): a startup or fork start would move that chosen identity back to the default and end its bindings
  // (groundSession's start), so the heal sends the resume body, which keeps whatever identity the record has.
  const kept = keptStart(csid);
  const body = (kept && !cachedSince(csid, kept.at) ? kept.body : null) ?? startBody({ input: { source: 'resume' } });
  const answer = await mc.call('groundSession', body);
  dropStart(csid);
  return answer;
}

/**
 * §75.5 (t-4131, t-4116 NIT-1): the start hook on Mission Control's wait (429 too_many_calls): the line, then Orbit's rules lines (the
 * start block's, with INBOX_RULE), so a session that was looping still reads "one orbit inbox per ring, never poll"; then exit 0,
 * so the session starts as usual. In place of bin/orbit.js' stop (stderr, exit 1) for this hook only.
 * t-4221 (t-4154's NIT): the rules lines are the start block's own for this seat (status.js hookRules): USAGE_RULE too on a ground
 * seat. The seat is this device's seat file; one that can't be read gets RULES_STUB alone, as a start block with no seat would.
 */
export function startHookWait(e) {
  let seat = null;
  try { seat = readSeat(); } catch { seat = null; }
  writeSync(1, `orbit: ${e.message}\n${hookRules(seat).join('\n')}\n`);
  process.exit(0);
}

export async function startHook() {
  onOverUse(startHookWait);
  try {
    const input = readHookInput();
    const csid = typeof input.session_id === 'string' && CLAUDE_SESSION_RE.test(input.session_id) ? input.session_id : claudeSessionId();
    if (csid) process.env.CLAUDE_CODE_SESSION_ID = csid; // every call below names this Claude session (mcCall reads it)
    const seat = readSeat();
    const prev = seat ? swapTab(process.env.ORBIT_CLAUDE_PID, process.env.ORBIT_CLAUDE_START, csid) : null;
    const body = startBody({ input, prev });
    const mc = seat ? seatClient(seat, { timeoutMs: HOOK_MS }) : null;
    const plain = isPlainMarked(); // V179: no start call for a Claude session that runs as a plain terminal
    let otherSeat = plain;
    let unanswered = false; // t-2463: no answer in HOOK_MS (or a 5xx): kept, and retried in the background once the block is out
    // §74.4.4 (Uplink 0.21.17): one listTasks { createdBy: 'me' } on a session's start. Before it, this hook asked it with the open
    // states (OPEN) and collectStatus asked it again with ['delivered', 'blocked']; OPEN holds both, so this call is kept and status
    // reads its delivered and blocked tasks from the same answer (a failure is status' error as before, and no session lines here).
    const created = mc ? mc.call('listTasks', { createdBy: 'me', states: OPEN }, { session: false }) : null;
    created?.catch(() => null); // read below, each reader with its own catch: never an unhandled rejection
    const [answer, status, tasks] = await Promise.all([
      mc && !plain ? mc.call('groundSession', body).catch((e) => {
        if (e?.code === 'session_other_seat') otherSeat = true;
        else if (csid && retryable(e)) unanswered = true;
        return null;
      }) : null, // unreachable, or older than 0.15.0: no session line
      collectStatus({ hook: true, timeoutMs: HOOK_MS, session: false, created }),
      created ? created.catch(() => null) : null,
      mc && isGroundSeat(seat) && !keptContract() ? refreshContract(mc) : null, // §70.3: the contract the hooks act on, kept an hour
    ]);
    const sessionLines = !seat ? [] : otherSeat ? [OTHER_SEAT_LINE] : startLines({ answer, tasks: Array.isArray(tasks) ? tasks : tasks?.tasks, seat });
    if (seat && status?.blocked) status.stuck = stuckFor(status.blocked, seat); // §53.4: counted again, now the start call has cached this session's identity
    process.stdout.write(formatBlock(status, { hook: true, sessionLines }) + '\n');
    if (unanswered) retryLater(csid, body); // t-2463: after the block, never before it
    const line = startStep(); // §57.4 (t-0777): a device already set up gets the status line once, after the block
    if (line) process.stdout.write(`${line}\n`);
  } catch (e) {
    process.stdout.write(`Orbit: status unavailable (${e?.message ?? e}). Fix: ${e?.hint ?? `check ${isWindows() ? orbitHome() : '~/.orbit'} and ORBIT_MC_URL`}.\n`);
  }
  return 0;
}
