// orbit task start --title "…" [--space <spaceId>] [--json] | report --did "…" [--did …] [--state …] [--need …] [--next …] [--json] |
// done --did "…" [--did …] [--state …] [--json] | current [--json]   (CONTRACT §70.3, Uplink 0.21.13)
// A tracked ground session's work as ground tasks: one per request (70.1). The session is CLAUDE_CODE_SESSION_ID (set by Claude Code);
// its open task is kept in ground-task.json (src/ground-task.js), which the plugin's hooks read without a network call.
// - start: startGroundTask { title, claudeSessionId, account?, spaceId? } (70.2). t-2463: a 404 session_not_tracked first registers the
//   session as the start hook does (its kept start unless an identity was cached since, else a resume; session.js registerSession) and tries once more: only when
//   that fails too does the path below run. 409 task_open: the session already has one (kept
//   here when it wasn't): `orbit task done` comes first, exit 3. A 400 is the person's input (exit 1). Anything else Mission
//   Control does (unreachable, a 5xx, 404 session_not_tracked, …) is Orbit's fault, and Orbit's fault never stops a person's work
//   (70.3, t-1655 MUST-1): the failure is kept (ground-start-failed.json), the gate lets the work go on for a while (one "hook
//   skipped" a turn, one line why), and the command says so and exits 0. Below 0.21.13 it says Mission Control is too old (exit 1;
//   the hooks do nothing there anyway).
// - report / done: postReport on the open task, progress or final, with the session's pending spend (§69.4: a ground worker's report
//   carries it, counted on the task), the account and the hook-skipped count. A 2xx clears what it carried; done drops the open task.
//   409 task_closed (closed idle, or done elsewhere): the open task is dropped here, exit 1.
// - current: the open task, from the file (no call).
// Every post carries the account's email when .claude.json names one; it is never printed (70.3).
import { readSeat, isGroundSeat } from '../store.js';
import { seatClient } from '../mc.js';
import { McError, OrbitError } from '../errors.js';
import { claudeSessionId, isPlainMarked } from '../session.js';
import { registerSession } from './session.js';
import { openTask, editGroundTasks, patchTurn, accountPart, refreshContract, contractAtLeast, keepContract, GroundStateError, noteStartFailed, clearStartFailed, isUntracked } from '../ground-task.js';
import { transcriptOf, prepareSpend, spendDone, blockSummary } from '../ground-spend.js';

const USAGE = [
  'orbit task start --title "…" [--space <spaceId>] [--json]',
  'orbit task report --did "…" [--did …] [--state …] [--need …] [--next …] [--json]',
  'orbit task done --did "…" [--did …] [--state …] [--json]',
  'orbit task current [--json]',
].join('\n       ');
export const TITLE_MAX = 120;
export const EXIT_TASK_OPEN = 3;
const usage = (msg) => new OrbitError(`${msg}\nusage: ${USAGE}`, { exitCode: 2 });

/** The flags: repeatable --did, single others; `--k=v` too. Unknown flags and stray words are exit 2. */
export function taskArgs(argv, { allowed, booleans = ['json'] }) {
  const out = { did: [], _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { out._.push(a); continue; }
    const eq = a.indexOf('=');
    const key = eq > 0 ? a.slice(2, eq) : a.slice(2);
    if (!allowed.includes(key) && !booleans.includes(key)) throw usage(`unknown option --${key}`);
    if (booleans.includes(key)) { out[key] = true; continue; }
    const val = eq > 0 ? a.slice(eq + 1) : argv[++i];
    if (val === undefined) throw usage(`--${key} needs a value`);
    if (key === 'did') out.did.push(val);
    else if (out[key] !== undefined) throw usage(`--${key} given twice`);
    else out[key] = val;
  }
  return out;
}

function groundSeat() {
  const seat = readSeat();
  if (!seat) throw new OrbitError('this device has no seat', { hint: 'run: orbit setup (or /orbit:orbit-setup in Claude Code)' });
  if (!isGroundSeat(seat)) throw new OrbitError(`this device's seat ${seat.seatId} is an Orbiter's: an Orbiter's work comes as tasks it claims (orbitctl)`);
  return seat;
}
function sessionId() {
  const sid = claudeSessionId();
  if (!sid) throw new OrbitError('orbit task needs a Claude Code session (CLAUDE_CODE_SESSION_ID): run it from the session the work is in');
  return sid;
}
const detailsOf = (e) => (e instanceof McError ? e.body?.error?.details ?? {} : {});
const tooOld = (e) => e instanceof McError && e.status === 404 && !['session_not_tracked', 'not_found'].includes(e.code);

/** Is `e` startGroundTask's 404 session_not_tracked? */
const notTracked = (e) => e instanceof McError && e.status === 404 && e.code === 'session_not_tracked';
/**
 * t-2463 step 2 (R21): on 404 session_not_tracked, register the session as the start hook does (registerSession: the start it kept
 * unanswered, else the hook's body as a resume), then try startGroundTask once more. A session whose tracking is off here (orbit
 * session untrack) or that runs as a plain terminal (V179) isn't registered. → the retry's answer; throws the first error when there
 * is no heal, or when the registration fails, and the retry's error when the retry fails (today's path takes it from there).
 */
async function healThenRetry(e, mc, sid, body) {
  if (!notTracked(e) || isUntracked(sid) || isPlainMarked()) throw e;
  try { await registerSession(mc, sid); } catch { throw e; }
  return mc.call('startGroundTask', body);
}

async function start(args) {
  const title = typeof args.title === 'string' ? args.title.normalize('NFC').trim() : '';
  if (!title) throw usage('--title needs the request in a few words');
  if ([...title].length > TITLE_MAX) throw usage(`--title is at most ${TITLE_MAX} characters`);
  if (args.did.length || args._.length) throw usage('orbit task start takes --title and --space only');
  const seat = groundSeat();
  const sid = sessionId();
  const mc = seatClient(seat);
  const body = { title, claudeSessionId: sid, ...accountPart(), ...(args.space !== undefined && { spaceId: args.space }) };
  let r;
  try {
    r = await mc.call('startGroundTask', body).catch((e) => healThenRetry(e, mc, sid, body));
  } catch (e) {
    if (e instanceof McError && e.status === 409 && e.code === 'task_open') {
      const open = detailsOf(e).taskId;
      let mine = null;
      try { mine = openTask(sid); } catch { mine = null; }
      if (typeof open === 'string' && mine?.taskId !== open) editGroundTasks((all) => { all[sid] = { taskId: open, title: null, startedAt: null, lastReportAt: null }; });
      process.stderr.write(`This session's task ${open ?? mine?.taskId ?? ''} is still open. Continue it, or close it first: orbit task done --did "…", then orbit task start.\n`);
      return EXIT_TASK_OPEN;
    }
    if (tooOld(e)) {
      // t-1720 (SHOULD-A): a 404 with neither code reads as an older Mission Control, but the kept contract may still say 0.21.13
      // (up to an hour): record the failure, so the gate lets the work go on as it says, never refusing Edit, Write or Bash
      noteStartFailed(sid, typeof e.code === 'string' && e.code ? e.code : 'http_404');
      throw new OrbitError('orbit task needs Mission Control 0.21.13 (this station runs an older one): work goes on without ground tasks');
    }
    if (e instanceof McError && e.status === 400) throw e; // the person's input
    // Orbit's fault (70.3, t-1655 MUST-1): the work goes on without a task for now, and the gap is recorded
    const why = !(e instanceof McError) ? 'error' : e.status === 0 ? 'unreachable' : e.code === 'session_not_tracked' ? 'session_not_tracked' : e.status >= 500 ? `http_${e.status}` : String(e.code ?? `http_${e.status}`);
    noteStartFailed(sid, why);
    const words = why === 'session_not_tracked' ? "this Claude session isn't tracked at Mission Control (orbit session track, or a new session, fixes that)"
      : why === 'unreachable' ? 'Mission Control is unreachable' : `Mission Control answered ${why}`;
    if (args.json) console.log(JSON.stringify({ taskId: null, started: false, why }));
    else console.log(`No task started: ${words}. The work goes on without one for now, and the gap is recorded ("hook skipped"); try orbit task start again later.`);
    return 0;
  }
  clearStartFailed(sid);
  keepContract('0.21.13'); // it answered startGroundTask: the hooks may act on this session now
  refreshContract(mc).catch(() => {}); // and the exact one, best effort
  const at = new Date().toISOString();
  editGroundTasks((all) => { all[sid] = { taskId: r.taskId, title, startedAt: at, lastReportAt: null }; });
  if (args.json) console.log(JSON.stringify({ taskId: r.taskId, title }));
  else console.log(`Task ${r.taskId} started: ${title}\nReport with orbit task report --did "…" as you go; orbit task done --did "…" when the request is finished.`);
  return 0;
}

async function post(kind, args) {
  if (!args.did.length || args.did.some((d) => !String(d).trim())) throw usage('--did says what was done (one --did per line)');
  if (args._.length || args.title !== undefined || args.space !== undefined) throw usage(`orbit task ${kind === 'final' ? 'done' : 'report'} takes --did, --state, --need and --next`);
  if (kind === 'final' && (args.need !== undefined || args.next !== undefined)) throw usage('orbit task done takes --did and --state');
  const seat = groundSeat();
  const sid = sessionId();
  let open;
  try { open = openTask(sid); } catch (e) { if (e instanceof GroundStateError) open = null; else throw e; }
  if (!open) throw new OrbitError('no open task in this session: orbit task start --title "…" first');
  const mc = seatClient(seat);
  const contract = await mc.call('whoami', {}, { session: false }).then((w) => { keepContract(w?.contract); return w?.contract; }).catch(() => null);
  const spendOn = contractAtLeast(contract);
  const prep = spendOn ? prepareSpend({ sid, transcript: transcriptOf(sid), waitMs: 10_000 }) : { fields: accountPart() };
  if (prep.unread && prep.unread !== 'no Claude session id') process.stderr.write(`spend: not read (${prep.unread})\n`);
  const body = {
    taskId: open.taskId, seatId: seat.seatId, kind, did: args.did.map(String),
    state: args.state ?? (kind === 'final' ? 'done' : 'working'), need: args.need ?? '', next: args.next ?? '',
    ...prep.fields,
  };
  let res;
  try {
    res = await mc.call('postReport', body);
  } catch (e) {
    spendDone(prep, false);
    if (e instanceof McError && e.status === 409 && e.code === 'task_closed') {
      editGroundTasks((all) => { if (all[sid]?.taskId === open.taskId) delete all[sid]; });
      throw new OrbitError(`task ${open.taskId} is closed (done, or closed after 12 idle hours): orbit task start --title "…" for this request`);
    }
    throw e;
  }
  spendDone(prep, true);
  const at = new Date().toISOString();
  editGroundTasks((all) => {
    if (all[sid]?.taskId !== open.taskId) return;
    if (kind === 'final') delete all[sid];
    else all[sid].lastReportAt = at;
  });
  patchTurn(sid, { reportedAt: at });
  const sent = prep.block ? blockSummary(prep.block) : null;
  if (args.json) console.log(JSON.stringify({ taskId: open.taskId, kind, reportId: res?.reportId ?? res?.id ?? null, ...(sent && { spendSent: sent }) }));
  else console.log(`${kind === 'final' ? `Task ${open.taskId} done` : `Reported on ${open.taskId}`}${sent ? ` (spend: ${sent.calls} call(s), ${sent.total} tokens)` : ''}.`);
  return 0;
}

function current(args) {
  const sid = claudeSessionId();
  let open = null;
  try { open = sid ? openTask(sid) : null; } catch (e) { if (!(e instanceof GroundStateError)) throw e; }
  if (args.json) { console.log(JSON.stringify(open ? { taskId: open.taskId, title: open.title, startedAt: open.startedAt, lastReportAt: open.lastReportAt } : null)); return 0; }
  if (!open) { console.log(sid ? 'No open task in this session: orbit task start --title "…" names the request.' : 'No Claude Code session here (CLAUDE_CODE_SESSION_ID), so no open task.'); return 0; }
  console.log(`Open task: ${open.taskId}${open.title ? ` · ${open.title}` : ''}${open.startedAt ? ` · started ${open.startedAt}` : ''}${open.lastReportAt ? ` · last report ${open.lastReportAt}` : ''}`);
  return 0;
}

export async function run(argv) {
  const [op, ...rest] = argv;
  if (op === 'start') return start(taskArgs(rest, { allowed: ['title', 'space'] }));
  if (op === 'report') return post('progress', taskArgs(rest, { allowed: ['did', 'state', 'need', 'next'] }));
  if (op === 'done') return post('final', taskArgs(rest, { allowed: ['did', 'state'] }));
  if (op === 'current') { const a = taskArgs(rest, { allowed: [] }); if (a._.length) throw usage('orbit task current takes no words'); return current(a); }
  throw usage(op ? `unknown: orbit task ${op}` : 'missing what to do');
}
