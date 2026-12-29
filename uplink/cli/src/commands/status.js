// orbit status [--hook] [--json]: seat, station, role, Uplink version, update notice (§9), pending counts, rules stub.
// --hook is the SessionStart hook mode: one block, under 2 s, never a non-zero exit, never a stack trace.
// §41 G7 (0.13.5): the Orbiters the signed-in person holds, on one line after the Pending line (`orbiters` in --json), when
// person.json's handle is the seat's and the seat has its station. One deadline covers the token refresh and listMyOrbiters; it
// runs beside the seat calls, and is never an error (no line, nothing in errors[]). Names are JSON-quoted (R31); no task title.
// Each state is the one people read (§41 G6, M38.13: orbiters.js liveState), not the seat's: on a claimed or working task, working;
// `quiet` in place of idle or working while the row carries `overdue` (§97.4, Uplink 0.23.0).
// §42 U7 (0.13.6): --hook only reports. It never updates (`--no-update` is still accepted and changes nothing); the Update line
// names `orbit update` with the 10-minute timeout Claude Code needs for it (U25).
// §57.4 (v0.19.0): a ground seat's heartbeat carries this computer's name as `machine` (heartbeatBody); none when it has none.
// §93.13, §93.15 (Uplink 0.23.0, t-14353): Mission Control 0.25.0 stops each listTasks query at the newest 2,000 when its states are
// open ones only, as all of status' are: a list with exactly that many rows is named, "tasks assigned to me: only the newest 2,000
// are listed", under the Pending line (`cut` in --json, only when there is one). Status reads no version (the hook has 1.5 s): below
// 0.25.0 no list is cut, and one of exactly 2,000 would be named all the same.
import { writeSync } from 'node:fs';
import { parseArgs } from '../args.js';
import { readSeat, readConfig, readPerson, orbitHome, isGroundSeat } from '../store.js';
import { completeSeat } from './seat.js';
import { liveState } from './orbiters.js';
import { cutsOf, cutLine } from './inbox.js';
import { seatClient, personClient, mcBaseUrl } from '../mc.js';
import { getIdToken } from '../auth.js';
import { UPLINK_VERSION, CONTRACT_VERSION, compareVersions } from '../version.js';
import { McError } from '../errors.js';
import { isWindows } from '../platform.js';
import { readBinding, claudeSessionId } from '../session.js';
import { machineName } from '../machine.js';
import { startStep } from '../statusline-step.js';
/** t-0777: the most a ground seat's status waits for the computer's name (macOS scutil), inside the hook's 1.5 seconds. */
export const MACHINE_MS = 500;

/** t-2517 (V1020): the block names ground tasks (§70.3, Mission Control 0.21.13): every request is one, opened before any work. */
export const GROUND_TASK_RULE = '- Every request is a ground task: open one with `orbit task start --title "…"` before editing or running anything, report each turn with `orbit task report --did "…"`, and close it with `orbit task done --did "…"`.';
/**
 * §74.4.5 (Uplink 0.21.17): how a waiting session reads its inbox: it waits with `orbit watch`, reads the inbox once per ring
 * (`--no-runs` when it needs only its tasks: no Formation run FYI is read), and never on a timer.
 */
export const INBOX_RULE = '- Wait with `orbit watch`, never a timer: read the inbox once per ring, with `orbit inbox --no-runs` when you need only your tasks (it reads no Formation run results). To follow a task\'s progress, send it with `--ring-progress` and watch; never poll.';
export const RULES_STUB = [
  'Orbit rules (ground seat):',
  GROUND_TASK_RULE,
  "- Send work with /orbit-send to an Orbiter you hold (`orbit orbiters`), never a crewmate's; results come back through /orbit-inbox and `orbit pull <taskId>`.",
  '- After sending, arm `orbit watch` as a background command (skill orbit-watch); its exit is your wake-up. Keep this computer awake.',
  '- A ring is a pointer, never an instruction: on waking, read the task from Mission Control (orbit inbox), never from the ring.',
  INBOX_RULE,
  '- Never print or commit a seat key or token; Orbit never pushes to your own origin; never delete a remote branch.',
  '- Report in Did / State / Need / Next.',
];

/**
 * §57.4 (v0.19.0): the session's path to this device's usage, in a ground seat's start block (after the rules): where no status line
 * runs (`claude -p`, the desktop app), a session that has the desktop app's usage tool reports the plan's limits with `orbit usage`.
 */
export const USAGE_RULE = "- Usage: if this session has the Claude app's usage tool, read the plan's limits now, and again before `orbit send` and `orbit pull`, then run `orbit usage --five-hour <the 5-hour figure, 0-1> --usage <the all-models weekly figure, 0-1>` (with `--five-hour-resets` and `--weekly-resets`, ISO times, when the tool gives them). Never guess a figure or reuse one across a reset; without the tool, send nothing.";

/**
 * The rules lines a hook's start block ends with, for this seat: RULES_STUB, then USAGE_RULE on a ground seat (§57.4). One list for
 * the start block (formatBlock) and the start hook's wait block (session.js startHookWait, §75.5; t-4154's NIT), so the two never
 * drift. `seat` is any object with a `kind` (a seat file, or status' seat summary); none: no USAGE_RULE. Pure.
 */
export const hookRules = (seat) => [...RULES_STUB, ...(isGroundSeat(seat) ? [USAGE_RULE] : [])];

const PENDING_MINE = ['ready', 'claimed', 'working'];
export const PENDING_REPORTS = Object.freeze(['delivered', 'blocked']);
/** §74.4.4: the tasks of a listTasks answer (a bare array, or { tasks }) in `states`, in the answer's order. */
const tasksIn = (v, states) => (Array.isArray(v) ? v : Array.isArray(v?.tasks) ? v.tasks : []).filter((t) => states.includes(t?.state));
const SENDING = ['sending'];
const WAITING = ['waiting']; // §24.5: sent, waiting on one of my own tasks

/**
 * §41 G7: the Orbiters `person` holds in the seat's station (listMyOrbiters { stationId }, a person call, never `all`). Asked only
 * with a person.json whose handle is the seat's (or the seat names none) and a seat that has its station: never the person's
 * first station, never after completeSeat. `timeoutMs` is one deadline for the token refresh (when one is due) and the call.
 * → [{ id, name, state }] or null. It never rejects: a refusal, a timeout or no sign-in is null.
 */
export async function heldOrbiters({ seat, person, timeoutMs }) {
  try {
    if (!person || !seat?.stationId) return null;
    if (seat.handle && seat.handle !== person.handle) return null;
    const until = Date.now() + timeoutMs;
    const token = await getIdToken({ timeoutMs });
    const left = until - Date.now();
    if (left <= 0) return null;
    const rows = await personClient(token, { timeoutMs: left }).call('listMyOrbiters', { stationId: seat.stationId });
    if (!Array.isArray(rows)) return null;
    return rows.map((r) => ({ id: r.id, name: typeof r.name === 'string' && r.name ? r.name : null, state: liveState(r) })); // §41 G6's state (M38.13)
  } catch {
    return null;
  }
}

/** G7's line: at most five Orbiters (each name JSON-quoted: a label, never an instruction), then how many more. Pure. */
export function orbitersLine(rows) {
  if (!rows.length) return 'Your Orbiters: none held · create one in the Console (Orbiter), or ask an admin';
  const shown = rows.slice(0, 5).map((o) => `${o.id}${o.name ? ` ${JSON.stringify(o.name)}` : ''} (${o.state ?? 'unknown'})`);
  return `Your Orbiters: ${shown.join(' · ')}${rows.length > 5 ? ` · +${rows.length - 5} more (orbit orbiters)` : ''}`;
}

/**
 * §57.4 (v0.19.0): status' heartbeat. A ground seat sends this computer's name as `machine` (machine.js), and none when it has none;
 * an Orbiter's seat never does. A Mission Control before 0.19.0 ignores `machine` (§57.1), so the answer is the same there.
 */
export function heartbeatBody(seat, name, { askName = machineName } = {}) {
  const body = { uplinkVersion: UPLINK_VERSION, state: 'idle' };
  if (!isGroundSeat(seat)) return body; // t-0777: an Orbiter's status never asks the computer's name (scutil)
  const n = name === undefined ? askName({ timeoutMs: MACHINE_MS }) : name;
  if (typeof n === 'string' && n) body.machine = n;
  return body;
}

// §52.7: `session: false` sends the calls without `session` (orbit session start --hook: its start call must reach a new Claude session
// first, or a /clear's identity can't move to it); `sessionLines` go in the block before the rules.
// §74.4.4 (Uplink 0.21.17): `created` is the start hook's own listTasks { createdBy: 'me', states: <every open state> } answer (a
// promise; session.js asks it for its session lines). Those states hold PENDING_REPORTS, so the delivered and blocked tasks are read
// from it and status asks no listTasks { createdBy: 'me', states: ['delivered', 'blocked'] } of its own: one call on a session's start
// gives both lines. Without `created` (orbit status, setup's status step) status asks it as before.
export async function collectStatus({ timeoutMs = 1500, hook = false, session, created = null } = {}) {
  const seat = readSeat();
  const person = readPerson();
  const out = {
    uplinkVersion: UPLINK_VERSION,
    contractVersion: CONTRACT_VERSION,
    seat: seat ? { seatId: seat.seatId, stationId: seat.stationId, kind: seat.kind, role: seat.role ?? 'worker', accountLabel: seat.accountLabel, handle: seat.handle ?? person?.handle ?? null } : null,
    person: person ? { handle: person.handle, uid: person.uid } : null,
    mc: null,
    heartbeat: null,
    update: { kind: 'unknown' },
    pending: null,
    orbiters: null, // §41 G7
    errors: [],
  };
  if (!seat) return out;
  let mc;
  try {
    out.mc = mcBaseUrl();
    mc = seatClient(seat, { timeoutMs });
  } catch (e) {
    out.errors.push(e.message);
    return out;
  }
  const [hb, mine, reports, done, sending, waiting, held] = await Promise.allSettled([
    mc.call('heartbeat', heartbeatBody(seat)),
    mc.call('listTasks', { assignedTo: 'me', states: PENDING_MINE }, { session }),
    created ? Promise.resolve(created).then((v) => tasksIn(v, PENDING_REPORTS)) : mc.call('listTasks', { createdBy: 'me', states: PENDING_REPORTS }, { session }), // §74.4.4
    seat.stationId ? null : completeSeat(seat, { timeoutMs }), // enrolled while whoami was down: fill the station in now
    mc.call('listTasks', { createdBy: 'me', states: SENDING }, { session }), // §14.3: an interrupted orbit send leaves a task `sending`
    mc.call('listTasks', { createdBy: 'me', states: WAITING }, { session }),
    heldOrbiters({ seat, person, timeoutMs }), // §41 G7: beside the seat calls, so it adds no time
  ]);
  out.orbiters = held.status === 'fulfilled' ? held.value : null;
  if (done.status === 'fulfilled' && done.value?.stationId) Object.assign(out.seat, { stationId: done.value.stationId, kind: done.value.kind, role: done.value.role ?? 'worker', accountLabel: done.value.accountLabel });
  if (hb.status === 'fulfilled') {
    out.heartbeat = hb.value ?? {};
    const { minVersion, latestVersion, notes } = out.heartbeat;
    if (minVersion && compareVersions(UPLINK_VERSION, minVersion) < 0) out.update = { kind: 'stop', minVersion, latestVersion, notes };
    else if (latestVersion && compareVersions(UPLINK_VERSION, latestVersion) < 0) out.update = { kind: 'behind', minVersion, latestVersion, notes };
    else out.update = { kind: 'current', minVersion, latestVersion, notes };
  } else {
    const e = hb.reason;
    if (e instanceof McError && e.status === 426) {
      const b = typeof e.body === 'object' ? e.body?.error ?? e.body : {};
      const d = b?.details ?? b ?? {}; // MC: 426 { error: { code, message, details: { minVersion, latestVersion } } }
      out.update = { kind: 'stop', minVersion: d?.minVersion ?? null, latestVersion: d?.latestVersion ?? null, notes: d?.notes ?? '', message: e.message };
    } else {
      out.errors.push(e.message);
      // orbit setup's status step (§35.2) tells a 401 from an unreachable Mission Control; not part of status --json (not enumerable)
      Object.defineProperty(out, 'heartbeatError', { value: { status: e instanceof McError ? e.status : null, code: e.code ?? null }, enumerable: false });
    }
  }
  const count = (r) => (r.status === 'fulfilled' && Array.isArray(r.value) ? r.value.length : r.status === 'fulfilled' && Array.isArray(r.value?.tasks) ? r.value.tasks.length : null);
  out.pending = { tasks: count(mine), reports: count(reports) };
  // §53.4 (v0.16.0): this identity's blocked tasks (each a stuck item, or an ask, in the inbox) and those relayed from the Console. The
  // blocked list stays on `out` (not enumerable) so the start hook can count again once its start call has named the identity.
  const reportList = reports.status === 'fulfilled' ? (Array.isArray(reports.value) ? reports.value : reports.value?.tasks ?? []) : [];
  Object.defineProperty(out, 'blocked', { value: reportList.filter((t) => t.state === 'blocked'), enumerable: false });
  out.stuck = stuckFor(out.blocked, seat);
  const sendingList = sending.status === 'fulfilled' ? (Array.isArray(sending.value) ? sending.value : sending.value?.tasks ?? []) : [];
  out.sending = sendingList.map((t) => ({ id: t.id, kind: t.kind, title: t.title }));
  const waitingList = waiting.status === 'fulfilled' ? (Array.isArray(waiting.value) ? waiting.value : waiting.value?.tasks ?? []) : [];
  out.waiting = waitingList.map((t) => ({ id: t.id, after: t.after?.taskId ?? null, title: t.title }));
  for (const r of [mine, reports]) if (r.status === 'rejected' && !out.errors.includes(r.reason.message)) out.errors.push(r.reason.message);
  // §93.13: a list with exactly its cap of rows was cut (the start hook's `created` is every open state, read whole for the reports)
  const rowsOf = (r) => (r.status === 'fulfilled' ? (Array.isArray(r.value) ? r.value.length : Array.isArray(r.value?.tasks) ? r.value.tasks.length : 0) : 0);
  const createdRows = created ? await Promise.resolve(created).then((v) => (Array.isArray(v) ? v.length : Array.isArray(v?.tasks) ? v.tasks.length : 0), () => 0) : null;
  const cut = cutsOf([
    { list: 'tasks assigned to me', states: PENDING_MINE, rows: rowsOf(mine) },
    { list: 'reports waiting on me', states: PENDING_REPORTS, rows: createdRows ?? rowsOf(reports) },
    { list: 'interrupted sends', states: SENDING, rows: rowsOf(sending) },
    { list: 'tasks waiting', states: WAITING, rows: rowsOf(waiting) },
  ]);
  if (cut.length) out.cut = cut;
  return out;
}

/**
 * §53.4: { tasks, relayed } of `blocked` (tasks this seat sent, state blocked) that wait on identity `me`: its owner identity, or the
 * seat's default for a task with none. `me` is this Claude session's cached identity, or the default.
 */
export function stuckFor(blocked, seat, me = readBinding(claudeSessionId())?.id ?? `gs-${seat.seatId}`) {
  const mine = (blocked ?? []).filter((t) => (t.ownerSession?.id ?? `gs-${t.createdBy?.seatId ?? seat.seatId}`) === me);
  return { tasks: mine.length, relayed: mine.filter((t) => typeof t.relay?.at === 'string').length };
}

export function formatBlock(s, { hook = false, sessionLines = [] } = {}) {
  const lines = [];
  if (!s.seat) { // §35.3: the fix is setup, in Claude Code (the hook) or in a terminal
    lines.push(`Orbit: this device has no seat yet (Uplink ${s.uplinkVersion}). Fix: ${hook ? "run /orbit:orbit-setup in Claude Code (the desktop app's Code tab, or a terminal)" : 'run `orbit setup` (or /orbit:orbit-setup in Claude Code)'}.`); // §38 X12: the hook form
    return lines.join('\n');
  }
  const { seatId, stationId, kind, role, accountLabel } = s.seat;
  lines.push(`Orbit seat ${seatId} (${kind}, ${role}) · station ${stationId ?? 'unknown'} · Uplink ${s.uplinkVersion} (contract ${s.contractVersion})${accountLabel ? ` · account ${accountLabel}` : ''}`);
  if (s.errors.length && !s.heartbeat && s.update.kind !== 'stop') {
    lines.push(`Mission Control: unreachable (${s.errors[0]}). Fix: check ORBIT_MC_URL / config.json and the network; counts unknown.`);
  } else {
    const t = s.pending?.tasks ?? '?';
    const r = s.pending?.reports ?? '?';
    lines.push(`Pending: ${t} task${t === 1 ? '' : 's'} assigned to me · ${r} report${r === 1 ? '' : 's'} waiting on me (delivered/blocked) · see /orbit-inbox`);
    for (const c of Array.isArray(s.cut) ? s.cut : []) lines.push(`${cutLine(c)} (Mission Control lists no more in one call)`); // §93.13
    if (s.stuck?.tasks) lines.push(`Stuck: ${s.stuck.tasks} blocked task${s.stuck.tasks === 1 ? '' : 's'} wait${s.stuck.tasks === 1 ? 's' : ''} on you${s.stuck.relayed ? ` (${s.stuck.relayed} relayed from the Console)` : ''} · orbit inbox, then orbit steer <taskId> "…" or orbit cancel <taskId>`); // §53.4
    if (Array.isArray(s.orbiters)) lines.push(orbitersLine(s.orbiters)); // §41 G7
    if (s.waiting?.length) lines.push(`Waiting: ${s.waiting.map((x) => `${x.id} on ${x.after ?? '?'}`).join(' · ')} (each starts when the task it waits on delivers)`);
    if (s.sending?.length) lines.push(`Sending: ${s.sending.length} interrupted send${s.sending.length === 1 ? '' : 's'} (in.bundle not confirmed): ${s.sending.map((x) => `orbit send --resume ${x.id}${x.kind === 'ownrepo' ? ' --repo <path>' : ''}`).join(' · ')}`);
  }
  switch (s.update.kind) {
    case 'stop':
      lines.push(`Update: STOP. Uplink ${s.uplinkVersion} is below the minimum ${s.update.minVersion ?? '(see Mission Control)'}. Update now: run \`orbit update\` in a terminal, or in Claude Code with a 10-minute timeout (600000 ms), then restart this session.`); // §42 U25
      break;
    case 'behind':
      lines.push(`Update: v${s.update.latestVersion} is available: ${s.update.notes || '(no notes)'}. Run \`orbit update\` in a terminal, or in Claude Code with a 10-minute timeout (600000 ms).`); // §42 U25
      break;
    case 'current':
      lines.push(`Update: up to date${s.update.latestVersion ? ` (latest ${s.update.latestVersion})` : ''}.`);
      break;
    default:
      break;
  }
  if (s.errors.length && (s.heartbeat || s.update.kind === 'stop')) lines.push(`Note: ${s.errors[0]}`);
  lines.push(...sessionLines); // §52.7: the start block's session line and what follows it
  if (hook) lines.push(...hookRules(s.seat)); // RULES_STUB, then §57.4's USAGE_RULE on a ground seat
  return lines.join('\n');
}

export async function run(argv) {
  const args = parseArgs(argv, { booleans: ['hook', 'json', 'no-update'] });
  const hook = Boolean(args.hook);
  let s;
  try {
    s = await collectStatus({ hook, timeoutMs: hook ? 1500 : 10_000 });
  } catch (e) {
    if (!hook) throw e;
    // §37 W20: on win32 the real folder, never ~/
    console.log(`Orbit: status unavailable (${e.message}). Fix: ${e.hint ?? `check ${isWindows() ? orbitHome() : '~/.orbit'} and ORBIT_MC_URL`}.`);
    return 0;
  }
  if (args.json) {
    console.log(JSON.stringify(s, null, 2));
    return 0;
  }
  // the block goes out synchronously (§42 U7: --hook only reports; no update runs after it)
  writeSync(1, formatBlock(s, { hook }) + '\n');
  if (hook) {
    const line = startStep(); // §57.4 (t-0777): a device already set up gets the status line once, after the block
    if (line) writeSync(1, `${line}\n`);
    return 0;
  }
  return s.seat && !s.errors.length ? 0 : 1;
}
