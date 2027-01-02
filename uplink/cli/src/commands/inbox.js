// orbit inbox [--json] [--limit N] [--all] [--old] [--fresh] [--fyi] [--no-runs] [--items-limit N] [--station s]: my open items first (CONTRACT §20, v0.8.0:
// listItems with the person token, in Mission Control's order: a blocked task's item, then go and decision, then action, then wake
// and alert; FYIs only with --fyi), then the tasks I created and the tasks assigned to me, newest first, with their latest report.
// Without a sign-in (orbit login) the tasks still show and the items line says why they could not be read. `--json` prints
// { items, handles, more?, tasks } (`items` null and `itemsError` when they could not be read); `tasks` is what `--json` printed
// before §20 (an array).
// §52.7 (v0.15.0): this Claude session's identity's own items and tasks first, then the device's others, each marked [<name>]
// (`[default]` for the default's, when this session runs as a named one). With no named identity in play (one default, or Mission
// Control 0.14.0: no ownerSession), the order and the lines are as before.
// §56.9 R19 (t-1742): a Formation run's tasks are created by the sender's web seat, so a run sent from this device is in neither
// listTasks; its result reaches the person as an FYI. The default view lists those FYIs (one more listItems, of FYIs) as result rows
// before the items, each with its taskId, the run, `orbit pull <taskId>` and the Desk; `--json` adds `results` (null when the items
// can't be read). With --fyi the same FYIs aren't listed again among the items.
// §73.2, §73.7 (Mission Control 0.21.15, t-1801): from 0.21.15 (whoami's `contract`), on a ground seat only (t-2242), one more listTasks { reportedTo: "me" } lists the
// run results whose alsoReportTo is this seat (a run sent from here with its result to this session too): each is a task row ("result
// of run …", side `reported`), with orbit pull and orbit close, and it replaces R19's result row for the same task (`results` leaves it
// out; the FYI isn't listed again among the items). A landing FYI (formation.kind "landed") is listed in the default view as a
// landed row with the repo, the PR, the sha (12), the method and who merged (t-2066, V955: no method words when Mission Control sends
// null, for auto or a person's merge; landed.why when it sends one); `--json` adds `landings` when there is one.
// §74.4 (Uplink 0.21.17): `--no-runs` leaves out the run results and landings and asks for no FYI page (for a session that needs only
// its tasks): a line says they were left out, and `--json` gives `results: null`, `landings: null` and `runs: "skipped"`. A run FYI
// page that fails or passes the client's limit keeps the rows read before it, under the line `run results: not all read (page N:
// <code or timeout>)`; `--json` adds `runsError` ({ page, code }); the exit code stays 0.
// §90.6 (Uplink 0.22.4, t-10255): a task whose digest carries an `error` (from Mission Control 0.24.9, a task the seat may not read), or
// whose getTask fallback failed, prints "(can't be read)" in place of "(no report yet)"; `--json` gives that task `unread: true`, and
// nothing else in it changes.
// §93.13, §93.15 (Uplink 0.23.0, Mission Control 0.25.0, t-14353): each listTasks query stops at the newest 500, or 2,000 when `states`
// names open states only (neither closed nor cancelled), and the bare array can't say it was cut. From 0.25.0 (whoami's contract) a
// query that answers exactly that many rows is named: "tasks assigned to me: only the newest 500 are listed" (cutLines), above the
// tasks; --json adds `cut: [{ list, cap }]` when there is one. `orbit status` says the same of its lists (its lists name open states).
// §68.9 (Uplink 0.24.0, R66-A4a): from 0.25.0 a ground seat, without --all, asks its three lists in one question (listTasks with none of
// assignedTo, createdBy, reportedTo: 93.13), three times: the open states without `delivered`; `delivered` changed in the last 14 days;
// `cancelled` changed in the last 24 h, both reckoned from Mission Control's clock (serverNow: updatedAt is its stamp, so a device whose
// clock runs ahead never leaves a fresh task out). The first is answered before the other two are sent, so a task that is delivered or
// cancelled in between is in one of the answers. A line after the tasks says that older delivered ones weren't asked for (OLD_LINE), and --json gives
// the time as `deliveredSince`. --old puts `delivered` back among the open states (two calls, no line). Mission Control cuts each side
// by itself before it joins them, so 93.15's lines count a side's rows by the rows' own fields. Below 0.25.0, with --all, and for a
// seat that is no ground seat, the calls are as before and --old changes nothing.
// §75.5 (Uplink 0.24.0, R66-A4a): a second run of the same session within a minute, asking the very same, makes no call, prints
// askedLine alone and exits 0 (src/inbox-last.js: what is kept, and what makes a run ask all the same: a ring, `orbit watch` armed, a
// command that changes a task). --fresh asks; --json always asks, and neither reads nor writes what is kept; nor does a seat that is no
// ground seat (its rings are its doorbell's, which never reach this device's files). A run that didn't get
// everything isn't kept, so the next one asks: the items (but for a device with no sign-in), the run results, a task's detail, the
// results reported to this seat, or whoami (without it that list isn't asked for).
import { parseArgs } from '../args.js';
import { readBinding, claudeSessionId, sessionIn } from '../session.js';
import { requireSeat, readPerson, isGroundSeat } from '../store.js';
import { seatClient, personClient, mcBaseUrl, serverNow } from '../mc.js';
import { askedAgo, keepAsked, keyOf, marksNow, startAsking } from '../inbox-last.js';
import { getIdToken } from '../auth.js';
import { stationFor } from './seat.js';
import { formatItems, formatResults, formatLandings, isRunResult, isLanding, listMyItems, listRunFyis, runsErrorLine, withItemHints } from '../items.js';

// §53.3, §53.4, §53.8 (v0.16.0): relayed tasks (Task.relay) come first, marked "relayed from the Console <when>"; run as the identity
// that owns one, the inbox sends unstickTask { action: 'seen' } once for each relay it shows that isn't marked, after printing, and a
// failed seen (any error) changes nothing here and is tried again next run; any other identity sees it marked [<name>] and sends
// nothing. A cancelled task says who cancelled it, when and why (Task.cancel; "cancelled" alone without one), and a recent one (24 h)
// shows without --all, so a `cancelled` ring's task can be read. A task's newest `steer:` note is shown whole (up to 4,007 code points:
// never clipped, V201).
const RECENT_CANCEL_MS = 24 * 60 * 60 * 1000;
const DELIVERED_DAYS = 14; // §68.9 (Uplink 0.24.0)
const DELIVERED_MS = DELIVERED_DAYS * RECENT_CANCEL_MS;
const SEEN_MS = 2000;

// §68.5 (Uplink 0.21.8, t-1346): from Mission Control 0.21.8 (whoami's `contract`, asked beside the two listTasks calls) the listed
// tasks' detail is one getTaskDigests call ({ task, latestReport, notes, steer } each, in the order asked; a task the seat may not read
// is { taskId, error: "not_found" } in its place) in place of one getTask per task; below 0.21.8, or when whoami fails, getTask as
// before. Either way each task shows the same: a task whose detail can't be read shows as it was listed, with no report and no notes.
// Without --all the two listTasks calls name the states the inbox shows (every state but closed: the open ones, delivered among them,
// and cancelled, of which only the last 24 h's stay, as before); with --all they name none, as before.
// §68.9 (Uplink 0.21.9, t-1424): from Mission Control 0.21.9 (whoami's `contract`, now asked first), without --all, the two listTasks
// calls name the open states only, and two more ask { states: ["cancelled"], updatedSince: now − 24 h } (assigned to me, created by
// me), so the inbox no longer reads every cancel ever made; the 24-hour filter on cancel.at stays as it is. Below 0.21.9, or when
// whoami fails, it reads as 0.21.8 does (two calls naming INBOX_STATES); with --all, two calls naming none, as before.
export const DIGESTS_MIN_CONTRACT = '0.21.8';
export const CANCELS_MIN_CONTRACT = '0.21.9';
export const REPORTED_MIN_CONTRACT = '0.21.15'; // §73.2: listTasks { reportedTo: "me" }
export const DIGESTS_MAX = 50; // §68.5: taskIds 1–50, and --limit's default
export const INBOX_STATES = Object.freeze(['sending', 'ready', 'waiting', 'claimed', 'working', 'delivered', 'blocked', 'cancelled']);
/** §68.9: the open states (INBOX_STATES without cancelled), the two listTasks calls' from Mission Control 0.21.9. */
export const OPEN_STATES = Object.freeze(INBOX_STATES.filter((s) => s !== 'cancelled'));
/** Whether version `v` (x.y.z) is `min` or later; anything else is not. */
export const atLeast = (v, min) => {
  if (typeof v !== 'string' || !/^\d+\.\d+\.\d+$/.test(v)) return false;
  const [a, b] = [v.split('.').map(Number), min.split('.').map(Number)];
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return true;
};

export const CUT_MIN_CONTRACT = '0.25.0';
/** 93.13: a listTasks query's cap: 2,000 when `states` names open states only, else 500. Pure. */
export const capOf = (states) => (Array.isArray(states) && states.length > 0 && states.every((x) => !['closed', 'cancelled'].includes(x)) ? 2000 : 500);
/** 93.15's words for one list that has exactly its cap of rows. Pure. */
export const cutLine = ({ list, cap }) => `${list}: only the newest ${cap.toLocaleString('en-US')} are listed`;
/**
 * The cut lists of `answers` (each { list, states, rows }): those with exactly their cap of rows, each list once. `orMore`: at the cap
 * or more, for sideRows' counts of a joined answer (§68.9). A query's own rows go over the cap only where Mission Control cuts none
 * (below 0.25.0; status reads no version), so without it such a list is not named. Pure.
 */
export function cutsOf(answers, { orMore = false } = {}) {
  const out = [];
  for (const a of answers) {
    const cap = capOf(a.states);
    if ((orMore ? a.rows >= cap : a.rows === cap) && !out.some((c) => c.list === a.list)) out.push({ list: a.list, cap });
  }
  return out;
}
/**
 * §68.9 (Uplink 0.24.0): the three sides of one joined answer → [{ list, states, rows }] for cutsOf, `rows` counted by the rows' own
 * fields (a row can count for two sides); `prefix` goes before the lists' names. Pure.
 */
const sideRows = (rows, seatId, states, prefix = '') => [
  ['tasks assigned to me', (t) => t.assignedSeatId === seatId],
  ['tasks I sent', (t) => t.createdBy?.seatId === seatId],
  ['run results reported to me', (t) => t.alsoReportTo?.seatId === seatId],
].map(([list, mine]) => ({ list: `${prefix}${list}`, states, rows: rows.filter(mine).length }));
/** §68.9: the line after the tasks when delivered ones were asked for by time: what was not asked, never that there are any. */
export const OLD_LINE = `delivered tasks with no change in ${DELIVERED_DAYS} days: not listed; orbit inbox --old lists them (--limit <n> for more rows)`;
const rowsIn = (x) => (Array.isArray(x) ? x.length : Array.isArray(x?.tasks) ? x.tasks.length : 0);
const tasksOf = (x) => (Array.isArray(x) ? x : x?.tasks ?? []);
const latest = (reports) => [...(reports ?? [])].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))[0] ?? null;
const when = (iso) => (iso ? iso.replace('T', ' ').slice(0, 16) + 'Z' : '');

/**
 * §68.9 (Uplink 0.24.0): the seat's three lists in one question, from Mission Control 0.25.0 → { lists, cut, deliveredSince } (null with
 * `old`). The open states first, the rest once they are answered: a task that moves on in between is in the later answer.
 */
async function threeLists(mc, seat, { old }) {
  const ago = (ms) => new Date(serverNow() - ms).toISOString(); // Mission Control's clock, as updatedAt
  const open = { states: OPEN_STATES.filter((s) => old || s !== 'delivered') };
  const later = [
    ...(old ? [] : [{ states: ['delivered'], updatedSince: ago(DELIVERED_MS) }]),
    { states: ['cancelled'], updatedSince: ago(RECENT_CANCEL_MS), prefix: 'cancelled ' },
  ];
  const lists = [await mc.call('listTasks', open)];
  lists.push(...(await Promise.all(later.map(({ states, updatedSince }) => mc.call('listTasks', { states, updatedSince }))))); // last: a task's later copy is the one kept
  const cut = cutsOf([open, ...later].flatMap(({ states, prefix }, i) => sideRows(tasksOf(lists[i]), seat.seatId, states, prefix)), { orMore: true });
  return { lists, cut, deliveredSince: old ? null : later[0].updatedSince };
}

/** The lists as they are asked below 0.25.0, with --all, and by a seat that is no ground seat → { lists, cut, lost } (lost: a list failed). */
async function sideLists(mc, seat, { all, contract }) {
  const bounded = !all && atLeast(contract, CANCELS_MIN_CONTRACT); // §68.9
  const states = all ? {} : { states: [...(bounded ? OPEN_STATES : INBOX_STATES)] };
  const since = bounded ? { states: ['cancelled'], updatedSince: new Date(Date.now() - RECENT_CANCEL_MS).toISOString() } : null;
  // §73.2: asked on every read from 0.21.15 (the contract names it beside the two lists), by a ground seat only: alsoReportTo is
  // always { kind: "ground" }, so an Orbiter's seat is never reported to and the call would be a read for nothing (t-2242)
  const reported = isGroundSeat(seat) && atLeast(contract, REPORTED_MIN_CONTRACT);
  let lost = false;
  const lists = await Promise.all([
    mc.call('listTasks', { assignedTo: 'me', ...states }),
    mc.call('listTasks', { createdBy: 'me', ...states }),
    ...(since ? [mc.call('listTasks', { assignedTo: 'me', ...since }), mc.call('listTasks', { createdBy: 'me', ...since })] : []),
    ...(reported ? [mc.call('listTasks', { reportedTo: 'me', ...states }).catch(() => { lost = true; return []; })] : []), // never fails the inbox
  ]);
  // §93.13: which query was cut (exactly its cap of rows), from 0.25.0
  const asked = [['tasks assigned to me', states.states], ['tasks I sent', states.states], ...(since ? [['cancelled tasks assigned to me', since.states], ['cancelled tasks I sent', since.states]] : []), ...(reported ? [['run results reported to me', states.states]] : [])];
  const cut = atLeast(contract, CUT_MIN_CONTRACT) ? cutsOf(asked.map(([list, st], i) => ({ list, states: st, rows: rowsIn(lists[i]) }))) : [];
  return { lists, cut, lost };
}

/**
 * The tasks the inbox lists, newest first, each { task, latestReport, notes, steer?, side, unread? }. Beside the rows (not enumerable):
 * `cut`, the lists Mission Control cut (§93.13); `deliveredSince`, the time delivered tasks were asked from, or null (§68.9); and
 * `whole`, false when something could not be read (§75.5: such a run isn't kept).
 */
export async function fetchInbox(seat, { limit = 50, all = false, old = false, short = false } = {}) {
  const mc = seatClient(seat);
  // §68.5 and §68.9: which way to read the tasks and their detail; never fails the inbox (null reads as below 0.21.8)
  const contract = await mc.call('whoami', {}).then((w) => w?.contract ?? null, () => null);
  const joined = !all && isGroundSeat(seat) && atLeast(contract, CUT_MIN_CONTRACT); // 93.13
  const { lists, cut, deliveredSince = null, lost = false } = await (joined ? threeLists(mc, seat, { old }) : sideLists(mc, seat, { all, contract }));
  const byId = new Map();
  for (const t of lists.flatMap(tasksOf)) byId.set(t.id, t);
  let tasks = [...byId.values()].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : a.id < b.id ? 1 : -1));
  const recentCancel = (t) => t.state === 'cancelled' && Date.now() - Date.parse(t.cancel?.at ?? '') <= RECENT_CANCEL_MS; // §53.8
  if (!all) tasks = tasks.filter((t) => t.state !== 'closed' && (t.state !== 'cancelled' || recentCancel(t)));
  tasks = tasks.slice(0, limit);
  const details = atLeast(contract, DIGESTS_MIN_CONTRACT) ? await digestsOf(mc, tasks, { short }) : await viaGetTask(mc, tasks);
  const rows = tasks.map((t, i) => {
    const d = details[i];
    const side = t.createdBy?.seatId === seat.seatId ? 'created' : t.assignedSeatId !== seat.seatId && t.alsoReportTo?.seatId === seat.seatId ? 'reported' : 'assigned'; // §73.2: a run's result
    return { task: d?.task ?? t, latestReport: d?.latestReport ?? null, notes: d?.notes ?? 0, ...(d?.steer && { steer: d.steer }), side, ...(d === UNREAD && { unread: true }) }; // §90.6
  });
  const whole = contract !== null && !lost && !rows.some((r) => r.unread);
  for (const [k, value] of Object.entries({ cut, deliveredSince, whole })) Object.defineProperty(rows, k, { value, enumerable: false }); // not rows
  return rows;
}

/** A getTask answer as a digest (§68.5's shape): its newest report, how many notes, its newest `steer: ` note. */
const fromTask = (d) => ({
  task: d?.task ?? null,
  latestReport: latest(d?.reports),
  notes: d?.notes?.length ?? 0,
  steer: [...(d?.notes ?? [])].filter((n) => typeof n?.body === 'string' && n.body.startsWith('steer: ')).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))[0] ?? null,
});

/**
 * §90.6 (Uplink 0.22.4, t-10255): the detail of a task that can't be read (its digest carries an `error`, or its getTask failed): the
 * row says "(can't be read)" in place of "(no report yet)", and `--json` gives the task `unread: true`. One value, so a check is `===`.
 */
const UNREAD = Object.freeze({ unread: true });

/** Each task's getTask answer as a digest, UNREAD where getTask failed: the inbox before 0.21.8, and a refused digest chunk's fallback. */
const viaGetTask = (mc, tasks) => Promise.all(tasks.map((t) => mc.call('getTask', { taskId: t.id }).then(fromTask, () => UNREAD)));

/**
 * §68.5: the tasks' digests in their order, DIGESTS_MAX a call (one call for --limit's default), each UNREAD where Mission Control
 * answered { taskId, error } (§90.6) and null where it answered nothing for it. A chunk Mission Control refused (a system slot's 403 system_slot, a 5xx) is read
 * task by task with getTask instead, so its rows look as they did before 0.21.8 (t-1371 N5).
 */
async function digestsOf(mc, tasks, { short = false } = {}) {
  const out = [];
  for (let i = 0; i < tasks.length; i += DIGESTS_MAX) {
    const part = tasks.slice(i, i + DIGESTS_MAX);
    const r = await mc.call('getTaskDigests', { taskIds: part.map((t) => t.id), ...(short && { short: true }) }).then((x) => x, () => null);
    if (r === null) { out.push(...(await viaGetTask(mc, part))); continue; }
    const digests = Array.isArray(r?.digests) ? r.digests : [];
    part.forEach((t, j) => { const d = digests[j]; out.push(d?.error ? UNREAD : d && d.task?.id === t.id ? d : null); });
  }
  return out;
}

/**
 * The person's open items (one page, Mission Control's order) → { items, handles, more, results, landings, runsError? }, or
 * { items: null, error } when there is no sign-in or the call failed: the tasks still show. §74.4.1: `runs` false reads no run FYI
 * (results and landings null, `runs: "skipped"`); §74.4.2: `runsError` ({ page, code }) when a run FYI page failed.
 */
export async function fetchItems(args, { fyi = false, limit = 50, runs = true } = {}) {
  const skipped = runs ? {} : { runs: 'skipped' };
  const person = readPerson();
  if (!person) return { items: null, error: { code: 'not_signed_in', message: 'no person sign-in on this device', hint: 'run: orbit login' }, ...skipped };
  try {
    const stationId = stationFor(args, person);
    const mc = personClient(await getIdToken());
    const [r, fyis] = await Promise.all([
      listMyItems(mc, stationId, { fyi, limit }),
      runs ? listRunFyis(mc, stationId).catch(() => null) : null, // §56.9 R19, §73.7: never fails the items; §74.4.1: none with --no-runs
    ]);
    return { items: r.items ?? [], handles: r.handles ?? {}, more: Boolean(r.next), results: fyis?.results ?? null, landings: fyis?.landings ?? null, ...(fyis?.error && { runsError: fyis.error }), ...(runs && !fyis && { runsLost: true }), ...skipped };
  } catch (e) {
    withItemHints(e);
    return { items: null, error: { code: e.code ?? 'error', message: e.message, ...(e.hint && { hint: e.hint }) }, ...skipped };
  }
}

/**
 * §52.7: who this session runs as (its cache, written by the calls just made), and each task's and item's owner when it isn't that.
 * → { tasks, items, taskMark(t), itemMark(it) }: own first, then the others, each group in its order; a mark is '' or '[<name>] '.
 */
export function bySession(tasks, items, seat, me = readBinding(claudeSessionId())) {
  const defaultId = `gs-${seat.seatId}`;
  const myId = me?.id ?? defaultId;
  const ownerById = new Map();
  for (const { task: t } of tasks) {
    if (t.createdBy?.seatId !== seat.seatId && t.alsoReportTo?.seatId !== seat.seatId) continue; // a task of another seat's (§73.2: a result reported here is this seat's)
    const o = t.ownerSession && typeof t.ownerSession.id === 'string' ? t.ownerSession : { id: defaultId, name: null };
    ownerById.set(t.id, o);
  }
  const markOf = (taskId) => {
    const o = taskId ? ownerById.get(taskId) : null;
    return o && o.id !== myId ? `[${o.id === defaultId ? 'default' : (o.name ?? o.id)}] ` : '';
  };
  const taskMark = (t) => markOf(t.id);
  const itemMark = (it) => markOf(it.taskId);
  const ownFirst = (xs, mark) => [...xs.filter((x) => !mark(x)), ...xs.filter((x) => mark(x))];
  const relayedFirst = (xs) => [...xs.filter((i) => isRelayed(i.task)), ...xs.filter((i) => !isRelayed(i.task))]; // §53.4
  return { tasks: relayedFirst(ownFirst(tasks, (i) => taskMark(i.task))), items: items ? ownFirst(items, itemMark) : items, taskMark, itemMark, myId };
}

/** §53.3: a task relayed from the Console and still blocked. */
export const isRelayed = (t) => t?.state === 'blocked' && !!t.relay && typeof t.relay.at === 'string';

/** §53.8: a cancelled task's words: "cancelled (<by>) <when>: <reason>", ": <reason>" left out when null; "cancelled" without Task.cancel. */
export function cancelWords(t) {
  const c = t?.cancel;
  if (!c || typeof c.at !== 'string') return 'cancelled';
  return `cancelled (${c.by ?? '?'}) ${when(c.at)}${c.reason ? `: ${c.reason}` : ''}`;
}

/**
 * §53.3: unstickTask { action: 'seen' } once for each relay shown that isn't marked yet, only for the relays this session's identity
 * owns (`mark` empty); never fails or holds the inbox (each under SEEN_MS, errors swallowed: the next run tries again, nothing is
 * asked). A plain terminal names this seat's default identity, so Mission Control can place it on this seat. → how many were sent.
 */
export async function markSeen(tasks, { mark, seat, mc, claude = claudeSessionId() }) {
  const due = tasks.filter((i) => isRelayed(i.task) && !i.task.relay.seen && !mark(i.task));
  await Promise.all(due.map((i) => mc.call('unstickTask', {
    taskId: i.task.id,
    action: 'seen',
    ...(!claude && { session: { claudeSessionId: null, id: `gs-${seat.seatId}` } }),
  }, { timeoutMs: SEEN_MS }).catch(() => null)));
  return due.length;
}

export function formatInbox(items, seat, { mark = () => '', fyiOf = null } = {}) {
  if (!items.length) return `inbox empty for ${seat.seatId} (no open tasks created by or assigned to me)`;
  const lines = [];
  for (const { task: t, latestReport: r, notes, side, steer, unread } of items) {
    const who = side === 'created' ? `→ ${t.assignedSeatId}` : side === 'reported' ? '← the run' : `← ${t.createdBy?.seatId ?? '?'}`;
    const what = side === 'reported' || t.kind === 'formation' ? `result of run ${t.formation?.runId ?? '?'}${t.repo ? ` (${t.repo})` : ''}` : t.kind === 'norepo' ? 'no repo' : `project ${t.project?.name} (${t.project?.mode ?? 'full'})`;
    lines.push(`${mark(t)}${t.id}  ${t.state.padEnd(9)}  ${who}  ${what}  "${t.title}"  ${when(t.updatedAt)}${notes ? `  ${notes} note${notes === 1 ? '' : 's'}` : ''}${t.after?.taskId && t.state !== 'waiting' ? `  after ${t.after.taskId}` : ''}`);
    if (side === 'reported') lines.push(t.state === 'delivered' ? `        the run's result: orbit pull ${t.id} brings the work home; orbit close ${t.id} accepts it (or the Desk)${fyiOf?.(t.id) ? `; its FYI: orbit clear ${fyiOf(t.id)}` : ''}` : `        the run's result (${t.state})${t.state === 'closed' ? ': accepted' : t.state === 'cancelled' ? '' : ': a changes round is on it'}`); // §73.2
    if (isRelayed(t)) lines.push(`        relayed from the Console ${when(t.relay.at)}${t.relay.seen ? ' (picked up)' : ''}: orbit steer ${t.id} "…" or orbit cancel ${t.id}`); // §53.4
    if (t.state === 'cancelled') lines.push(`        ${cancelWords(t)}`); // §53.8
    if (t.state === 'waiting') lines.push(`        waiting on ${t.after?.taskId ?? '?'}; it starts when that task delivers${t.after?.auto ? ' (stacked by Mission Control: the same folders)' : ''}`);
    else if (t.state === 'sending') lines.push(`        in.bundle not confirmed (an interrupted send): orbit send --resume ${t.id}${t.kind === 'ownrepo' ? ' --repo <path>' : ''}`);
    else if (r) {
      const did = (r.did ?? []).slice(-2).join('; ');
      lines.push(`        ${r.kind} by ${r.seatId} ${when(r.createdAt)}${r.state ? ` · state: ${r.state}` : ''}${did ? ` · did: ${did}` : ''}${r.need ? ` · need: ${r.need}` : ''}${r.next ? ` · next: ${r.next}` : ''}${r.links?.pr ? ` · pr ${r.links.pr}` : ''}${r.links?.branch ? ` · branch ${r.links.branch}` : ''}`);
    } else lines.push(unread ? "        (can't be read)" : '        (no report yet)'); // §90.6
    if (steer) lines.push(`        ${steer.body.slice(0, 5)} (${when(steer.createdAt)}): ${steer.body.slice(7)}`); // the whole note: never clipped (V201)
  }
  return lines.join('\n');
}

/** §74.4.1: the line `orbit inbox --no-runs` prints where the run rows would be. */
export const RUNS_SKIPPED_LINE = 'run results and landings: left out (--no-runs); orbit inbox without it lists them';

/** §75.5: what a run prints in place of the inbox when this session (any of its agents: they share its id) asked the same `n` seconds ago. Never that nothing is new. */
export const askedLine = (n) => `Nothing asked: this session (or another of its agents) read its inbox ${n} s ago, and no orbit watch on this device got a ring since. If one is armed, wait for its ring; if not, arm it and, after its armed line, run orbit inbox once. orbit inbox --fresh asks now.`;

/**
 * §75.5: the key of this run's question as `session` (§52.3's SessionIn) asks it, with the marks as they were before its first call
 * (marksNow), or null when it can't be told (the run asks).
 */
function questionKey(args, seat, session, marks) {
  try {
    return keyOf([mcBaseUrl(), seat.seatId, readPerson()?.uid, args.station, session.claudeSessionId, session.id, Boolean(args.all), Boolean(args.old), Boolean(args.fyi), args.runs !== false, args.limit, args['items-limit'], marks]);
  } catch {
    return null;
  }
}

const num = (v, dflt) => (v !== undefined && v !== true ? Number(v) : dflt);

export async function run(argv) {
  const args = parseArgs(argv, { booleans: ['json', 'all', 'old', 'fresh', 'fyi', 'runs'] });
  const runs = args.runs !== false; // §74.4.1: --no-runs
  const seat = requireSeat();
  const itemsLimit = num(args['items-limit'], 50);
  if (!Number.isInteger(itemsLimit) || itemsLimit < 1 || itemsLimit > 100) throw Object.assign(new Error('--items-limit must be an integer from 1 to 100'), { exitCode: 2 });
  // §75.5: a second run within a minute asks nothing
  const session = args.json ? null : sessionIn();
  // only a ground seat's runs are kept: an Orbiter is rung by its doorbell (a GitHub comment), which never marks this device
  const kept = !args.json && isGroundSeat(seat);
  const marks = kept ? marksNow() : null; // read once: a mark during this run changes the next run's key
  const key = kept ? questionKey(args, seat, session, marks) : null;
  const ago = key && !args.fresh ? askedAgo(key) : null;
  if (ago !== null) {
    console.log(askedLine(ago));
    return 0;
  }
  const askedAt = key ? startAsking() : null; // before the first call: a ring while this run reads is later than it
  const [fetched, items] = await Promise.all([
    fetchInbox(seat, { limit: num(args.limit, 50), all: Boolean(args.all), old: Boolean(args.old), short: !args.json }), // §68.5 (R66-U2B): only --json prints the briefs
    fetchItems(args, { fyi: Boolean(args.fyi), limit: itemsLimit, runs }),
  ]);
  const order = bySession(fetched, items.items, seat); // §52.7
  const tasks = order.tasks;
  if (items.items) items.items = order.items;
  // §73.2: a result listed as a task here (reportedTo) replaces R19's result row for the same task
  const reportedIds = new Set(tasks.filter((i) => i.side === 'reported').map((i) => i.task.id));
  const allResults = items.results ?? [];
  const resultFyi = new Map(allResults.map((r) => [r.taskId, r.itemId]));
  if (items.results) items.results = items.results.filter((r) => !reportedIds.has(r.taskId));
  if (args.json) {
    console.log(JSON.stringify({
      items: items.items,
      ...(items.items ? { handles: items.handles, ...(items.more && { more: true }) } : { itemsError: items.error }),
      results: items.results ?? null, // §56.9 R19
      ...(runs ? items.landings?.length && { landings: items.landings } : { landings: null, runs: 'skipped' }), // §73.7: only when there is one; §74.4.1
      ...(items.runsError && { runsError: items.runsError }), // §74.4.2
      ...(fetched.cut?.length && { cut: fetched.cut }), // §93.13
      ...(fetched.deliveredSince && { deliveredSince: fetched.deliveredSince }), // §68.9
      tasks: tasks.map((i) => ({ ...i.task, latestReport: i.latestReport, side: i.side, notes: i.notes, ...(i.steer && { steer: i.steer.body.slice(7) }), ...(i.unread && { unread: true }) })), // §90.6
    }, null, 2));
    await seenAfter(tasks, order, seat);
    return 0;
  }
  const results = items.results ?? [];
  const landings = items.landings ?? [];
  const shown = new Set([...allResults, ...landings].map((r) => r.itemId)); // §56.9 R19, §73: a result or landed row (or a reported task) isn't listed again among the FYIs
  const out = [
    ...(runs ? [] : [RUNS_SKIPPED_LINE, '']), // §74.4.1
    ...(items.runsError ? [runsErrorLine(items.runsError)] : []), // §74.4.2: above the rows read before the failed page
    ...formatResults(results), ...(results.length ? [''] : []), ...formatLandings(landings), ...(landings.length || items.runsError ? [''] : []),
  ];
  out.push(...(items.items
    ? formatItems(items.items.filter((it) => !((isRunResult(it) || isLanding(it)) && shown.has(it.id))), { more: items.more, fyi: Boolean(args.fyi), mark: order.itemMark })
    : [`items: not shown (${items.error.message})${items.error.hint ? `; ${items.error.hint}` : ''}`]));
  out.push('', 'tasks:', ...(fetched.cut ?? []).map(cutLine), formatInbox(tasks, seat, { mark: (t) => order.taskMark(t), fyiOf: (id) => resultFyi.get(id) ?? null }), ...(fetched.deliveredSince ? [OLD_LINE] : [])); // §68.9
  console.log(out.join('\n'));
  if (key && fetched.whole && (items.items || items.error.code === 'not_signed_in') && !items.runsError && !items.runsLost) {
    // the first answer names a new Claude session's Orbit session: the next run asks as that one; one that changed since isn't kept
    const next = sessionIn();
    if (session.id === null || session.id === next.id) keepAsked(session.id === next.id ? key : questionKey(args, seat, next, marks), askedAt);
  }
  await seenAfter(tasks, order, seat); // §53.3: after the output, so it never holds it
  return 0;
}

/** §53.3's picked-up mark, after the inbox is printed: only with a sign-in, never an error. */
async function seenAfter(tasks, order, seat) {
  if (!tasks.some((i) => isRelayed(i.task))) return;
  try {
    if (!readPerson()) return;
    await markSeen(tasks, { mark: (t) => order.taskMark(t), seat, mc: personClient(await getIdToken()) });
  } catch { /* the next run tries again */ }
}
