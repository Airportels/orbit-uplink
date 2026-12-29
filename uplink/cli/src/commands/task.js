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
//   the hooks do nothing there anyway). §93.15 (Uplink 0.23.0, t-14353): it prints the answer's readableBy.words when there are
//   any (Mission Control 0.25.0: who can read the task), and --json carries readableBy.
// - report / done: postReport on the open task, progress or final, with the session's pending spend (§69.4: a ground worker's report
//   carries it, counted on the task), the account and the hook-skipped count. A 2xx clears what it carried; done drops the open task.
//   409 task_closed (closed idle, or done elsewhere): the open task is dropped here, exit 1.
// - current: the open task, from the file (no call).
// Every post carries the account's email when .claude.json names one; it is never printed (70.3).
// §93.15 (Uplink 0.23.0, Mission Control 0.25.0, t-14353): three reads and a setting, all with --json:
// - list (--space <id> | --shared) [--states a,b] [--limit n] [--cursor c] [--station s]: listStationTasks with the person's sign-in, as
//   `orbit stations` (93.7): a space's tasks, or the tasks shared with them. A row they may not read is Mission Control's HiddenTask
//   (93.4): its fixed title ("Secret task", "Private task"), marked; an older one of their crew's its title only. A page can be short:
//   `next` goes on (--cursor), never the number of rows.
// - show <taskId>: this device's getTask (a seat call), whatever its version: the task, its brief, its newest report, its notes.
// - reading <taskId | runId> (--default | --share <handles> | --only <handles> | --secret) [--station s]: setReading (93.5). --default
//   is the space's rule with nobody named; --share the space's and the people named; --only you and the people named; --secret you
//   alone. It prints readableBy.words, or what readableBy holds when the answer has none (the owner's row 5).
// list and reading read Mission Control's version first (getStation's contract, a person call): below 0.25.0 they say so, exit 2
// mc_too_old, and send nothing more (an older listStationTasks ignores spaceId and shared, and lists another page).
import { readSeat, isGroundSeat, requireSeat, requirePerson } from '../store.js';
import { seatClient, personClient, noTaskError } from '../mc.js';
import { McError, OrbitError } from '../errors.js';
import { claudeSessionId, isPlainMarked } from '../session.js';
import { registerSession } from './session.js';
import { openTask, editGroundTasks, patchTurn, accountPart, refreshContract, contractAtLeast, keepContract, GroundStateError, noteStartFailed, clearStartFailed, isUntracked } from '../ground-task.js';
import { transcriptOf, prepareSpend, spendDone, blockSummary } from '../ground-spend.js';
import { getIdToken } from '../auth.js';
import { stationFor } from './seat.js';
import { atLeast } from './inbox.js';
import { shown } from './runs.js';

const USAGE = [
  'orbit task start --title "…" [--space <spaceId>] [--json]',
  'orbit task report --did "…" [--did …] [--state …] [--need …] [--next …] [--json]',
  'orbit task done --did "…" [--did …] [--state …] [--json]',
  'orbit task current [--json]',
  'orbit task list (--space <id> | --shared) [--states a,b] [--limit n] [--cursor c] [--station s] [--json]',
  'orbit task show <taskId> [--json]',
  'orbit task reading <taskId | runId> (--default | --share <handles> | --only <handles> | --secret) [--station s] [--json]',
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
  const words = r?.readableBy && typeof r.readableBy === 'object' && typeof r.readableBy.words === 'string' && r.readableBy.words.trim() ? r.readableBy.words.trim() : null; // §93.15
  if (args.json) console.log(JSON.stringify({ taskId: r.taskId, title, ...(r?.readableBy && typeof r.readableBy === 'object' && { readableBy: r.readableBy }) }));
  else console.log(`Task ${r.taskId} started: ${title}${words ? `\n${words}` : ''}\nReport with orbit task report --did "…" as you go; orbit task done --did "…" when the request is finished.`);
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

// ── §93.15 (Uplink 0.23.0, t-14353): orbit task list | show | reading ──
export const READING_MIN_CONTRACT = '0.25.0';
/** 93.15: list's and reading's refusal below 0.25.0. */
export const READING_TOO_OLD = (what, contract) => `orbit task ${what} needs Mission Control ${READING_MIN_CONTRACT} or later (this station runs ${contract ?? 'one that names no contract'})`;
/** 93.7: listStationTasks' limit. */
const LIST_LIMIT_MAX = 100;
const when = (iso) => (typeof iso === 'string' && iso ? `${iso.replace('T', ' ').slice(0, 16)}Z` : '');

/** The person's client and station, from the sign-in (as orbit stations). */
async function personFor(args) {
  const person = requirePerson();
  const stationId = stationFor(args, person);
  return { person, stationId, mc: personClient(await getIdToken()) };
}
/** Mission Control's version (getStation's contract, the person-side whoami); below 0.25.0 exit 2 mc_too_old, before anything else. */
async function needReading(mc, stationId, what) {
  let contract;
  try {
    const g = await mc.call('getStation', { stationId });
    contract = typeof g?.contract === 'string' ? g.contract : null;
  } catch (e) {
    if (e instanceof McError) e.message = `orbit task ${what}: Mission Control's version couldn't be read, so nothing was asked (${e.message})`;
    throw e;
  }
  if (!atLeast(contract, READING_MIN_CONTRACT)) throw new OrbitError(READING_TOO_OLD(what, contract), { code: 'mc_too_old', exitCode: 2 });
  return contract;
}

/** 93.4: a row's title and its mark. A HiddenTask's fixed title says it can't be read; an older one of their crew's is its title only. */
export function rowTitle(t) {
  if (t?.hidden === 'old') return `"${shown(t.title)}"  [an older task: its title only]`;
  if (typeof t?.hidden === 'string' && t.hidden) return `${shown(t.title || (t.hidden === 'secret' ? 'Secret task' : 'Private task'))}  [you can't read it]`;
  return `"${shown(t?.title)}"`;
}
/** One listStationTasks row in one line: id, state, its sender, its Orbiter, the title, the last change. Pure. */
export function taskRow(t, { handles = {}, orbiterNames = {} } = {}) {
  const uid = t?.createdBy?.personUid;
  const from = typeof uid === 'string' && handles[uid] ? `@${handles[uid]}` : (t?.createdBy?.seatId ?? '?');
  const to = t?.assignedSeatId ? (orbiterNames[t.assignedSeatId] ? `${shown(orbiterNames[t.assignedSeatId])} (${t.assignedSeatId})` : t.assignedSeatId) : 'no Orbiter';
  return `${t?.id}  ${String(t?.state ?? '?').padEnd(9)}  ${from} → ${to}  ${rowTitle(t)}  ${when(t?.updatedAt)}`;
}
/** The list's lines: a heading, a row a task, and how to go on when there is a next page. Pure. */
export function listLines(res, { space, shared, args }) {
  const tasks = Array.isArray(res?.tasks) ? res.tasks : [];
  const what = shared ? 'tasks shared with you' : `tasks in ${space}`;
  if (!tasks.length) return [res?.next ? `no ${what} on this page` : `no ${what}${args.states ? ` in ${args.states}` : ''}`, ...(res?.next ? [moreLine(res.next, { space, shared, args })] : [])];
  return [`${what} (${tasks.length}${res?.next ? '+' : ''}), newest first:`, ...tasks.map((t) => `  ${taskRow(t, res)}`), ...(res?.next ? [moreLine(res.next, { space, shared, args })] : [])];
}
const moreLine = (next, { space, shared, args }) => `more: orbit task list ${shared ? '--shared' : `--space ${space}`}${args.states ? ` --states ${args.states}` : ''}${args.limit ? ` --limit ${args.limit}` : ''}${args.station ? ` --station ${args.station}` : ''} --cursor ${next}`;

async function list(args) {
  const u = (m) => new OrbitError(`${m}\nusage: orbit task list (--space <id> | --shared) [--states a,b] [--limit n] [--cursor c] [--station s] [--json]`, { exitCode: 2 });
  if (args._.length || args.did.length) throw u('orbit task list takes no words');
  const shared = args.shared === true;
  const space = args.space;
  if (shared === (space !== undefined)) throw u('give one of --space <id> and --shared');
  if (space !== undefined && !String(space).trim()) throw u('--space needs a space id (orbit stations lists them)');
  let states;
  if (args.states !== undefined) {
    states = [...new Set(String(args.states).split(',').map((x) => x.trim()).filter(Boolean))];
    if (!states.length) throw u('--states needs a comma list of states, like ready,working');
  }
  let limit;
  if (args.limit !== undefined) {
    limit = Number(args.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > LIST_LIMIT_MAX) throw u(`--limit is a whole number from 1 to ${LIST_LIMIT_MAX}`);
  }
  const { stationId, mc } = await personFor(args);
  await needReading(mc, stationId, 'list');
  const body = { stationId, ...(shared ? { shared: true } : { spaceId: String(space).trim() }), ...(states && { states }), ...(limit !== undefined && { limit }), ...(args.cursor !== undefined && { cursor: String(args.cursor) }) };
  const res = await mc.call('listStationTasks', body);
  if (args.json) { console.log(JSON.stringify(res)); return 0; }
  console.log(listLines(res, { space: body.spaceId, shared, args }).join('\n'));
  return 0;
}

/** getTask's answer in lines: the task, where it goes, its brief, its newest report, its notes; a short answer's state and sentence. Pure. */
export function showLines(d) {
  const t = d?.task ?? {};
  if (typeof d?.short === 'string') return [`${t.id} · ${t.state ?? '?'}${t.assignedSeatId ? ` · ${t.assignedSeatId}` : ''}`, d.short];
  const where = t.kind === 'formation' || t.formation ? `run ${t.formation?.runId ?? '?'} (${t.formation?.part ?? 'a step'})` : typeof t.repo === 'string' && t.repo ? `repo ${t.repo}${t.repoBranch ? ` (branch ${t.repoBranch})` : ''}` : t.kind === 'ownrepo' ? `project ${t.project?.name ?? '?'}` : t.kind === 'norepo' ? 'no repo' : (t.kind ?? '?');
  const lines = [`${t.id} ${rowTitle(t)} · ${t.state ?? '?'} · ${where}`];
  lines.push(`from ${t.createdBy?.seatId ?? '?'} → ${t.assignedSeatId ?? 'no Orbiter'}${t.spaceId ? ` · space ${t.spaceId}` : ''} · updated ${when(t.updatedAt)}`);
  if (typeof t.brief === 'string' && t.brief.trim()) lines.push('brief:', ...t.brief.trimEnd().split('\n').map((l) => `  ${shown(l)}`));
  const reports = Array.isArray(d?.reports) ? d.reports : [];
  const r = [...reports].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))[0];
  if (r) {
    const did = (r.did ?? []).slice(-2).map(shown).join('; ');
    lines.push(`newest report (${reports.length} in all): ${r.kind} by ${r.seatId} ${when(r.createdAt)}${r.state ? ` · state: ${r.state}` : ''}${did ? ` · did: ${did}` : ''}${r.need ? ` · need: ${shown(r.need)}` : ''}`);
  } else lines.push('no report yet');
  const notes = Array.isArray(d?.notes) ? d.notes.length : 0;
  if (notes) lines.push(`${notes} note${notes === 1 ? '' : 's'}`);
  return lines;
}

async function show(args) {
  if (args._.length !== 1 || args.did.length) throw usage('orbit task show takes one task id');
  const taskId = String(args._[0]);
  const mc = seatClient(requireSeat());
  let d;
  try {
    d = await mc.call('getTask', { taskId });
  } catch (e) {
    throw noTaskError(e, taskId);
  }
  if (args.json) { console.log(JSON.stringify(d)); return 0; }
  console.log(showLines(d).join('\n'));
  return 0;
}

/** readableBy in lines when it has no words (the owner's setReading by row 5): who can read it, as its fields say. Pure. */
export function readableLines(rb) {
  if (!rb || typeof rb !== 'object') return [];
  const kind = rb.reading === 'named' ? 'only its sender and the people named' : rb.reading === 'space' ? `its sender${rb.space?.kind === 'team' ? `, the ${rb.crewCount ?? 0} in ${rb.space?.name ?? rb.space?.id}` : ''}${(rb.readers ?? []).length ? ', and the people named' : ''}` : 'as before 0.25.0';
  return [
    `who can read it: ${kind}`,
    ...((rb.readers ?? []).length ? [`named: ${rb.readers.map((x) => `@${x}`).join(', ')}`] : []),
    ...(rb.reviewer ? [`its reviewer: @${rb.reviewer}`] : []),
    ...(rb.wide ? ['and whoever may see all the work in Orbit'] : []),
  ];
}

async function readingCmd(args) {
  const U = 'orbit task reading <taskId | runId> (--default | --share <handles> | --only <handles> | --secret) [--station s] [--json]';
  const u = (m) => new OrbitError(`${m}\nusage: ${U}`, { exitCode: 2 });
  if (args._.length !== 1 || args.did.length) throw u('orbit task reading takes one task id or run id');
  const id = String(args._[0]);
  const isRun = /^run-[A-Za-z0-9_-]+$/.test(id);
  if (!isRun && !/^t-\d+$/.test(id)) throw u(`${id} isn't a task id (t-12) nor a run id (run-…)`);
  const given = [...(args.default === true ? ['--default'] : []), ...(args.secret === true ? ['--secret'] : []), ...['only', 'share'].filter((f) => args[f] !== undefined).map((f) => `--${f}`)];
  if (!given.length) throw u('say who may read it: --default, --share <handles>, --only <handles> or --secret');
  if (given.length > 1) throw u(`give one of --default, --share, --only and --secret, not ${given.join(' and ')}`);
  let part;
  if (given[0] === '--default') part = { reading: 'space' };
  else {
    const { readingOf } = await import('./send.js');
    part = readingOf({ secret: args.secret, only: args.only, share: args.share }, U).part;
  }
  const { stationId, mc } = await personFor(args);
  await needReading(mc, stationId, 'reading');
  let res;
  try {
    res = await mc.call('setReading', { stationId, ...(isRun ? { runId: id } : { taskId: id }), ...part });
  } catch (e) {
    if (!(e instanceof McError)) throw e;
    const d = e.details ?? {};
    if (e.code === 'not_found') throw new OrbitError(`There's no ${isRun ? 'run' : 'task'} ${id} you can set: it isn't there, or you didn't send it. [not_found]`, { code: 'not_found', exitCode: 1 });
    if (e.code === 'formation_task') e.hint = `who may read a run's steps and result is the run's: orbit task reading ${typeof d.runId === 'string' ? d.runId : '<runId>'} ${given[0]}${part.readers ? ` ${part.readers.join(',')}` : ''}`;
    else if (e.code === 'reading_fixed') e.hint = 'an update, install, removal or service task keeps its own rule';
    else if (e.code === 'bad_readers') {
      const hs = Array.isArray(d.handles) ? d.handles.filter((x) => typeof x === 'string') : [];
      e.hint = hs.length ? `${hs.map((x) => `@${x}`).join(', ')} ${hs.length === 1 ? "isn't" : "aren't"} in this station: name people who are` : 'name at most 20 people who are in this station, by their handles';
    }
    throw e;
  }
  if (args.json) { console.log(JSON.stringify(res)); return 0; }
  const rb = res?.readableBy;
  const words = rb && typeof rb.words === 'string' && rb.words.trim() ? rb.words.trim() : null;
  console.log([`${id}: set.`, ...(words ? [words] : readableLines(rb))].join('\n'));
  return 0;
}

export async function run(argv) {
  const [op, ...rest] = argv;
  if (op === 'list') return list(taskArgs(rest, { allowed: ['space', 'states', 'limit', 'cursor', 'station'], booleans: ['json', 'shared'] }));
  if (op === 'show') return show(taskArgs(rest, { allowed: [] }));
  if (op === 'reading') return readingCmd(taskArgs(rest, { allowed: ['only', 'share', 'station'], booleans: ['json', 'secret', 'default'] }));
  if (op === 'start') return start(taskArgs(rest, { allowed: ['title', 'space'] }));
  if (op === 'report') return post('progress', taskArgs(rest, { allowed: ['did', 'state', 'need', 'next'] }));
  if (op === 'done') return post('final', taskArgs(rest, { allowed: ['did', 'state'] }));
  if (op === 'current') { const a = taskArgs(rest, { allowed: [] }); if (a._.length) throw usage('orbit task current takes no words'); return current(a); }
  throw usage(op ? `unknown: orbit task ${op}` : 'missing what to do');
}
