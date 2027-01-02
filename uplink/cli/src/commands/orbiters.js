// orbit orbiters [--station s] [--json]: the Orbiters the signed-in person holds (CONTRACT §41 G6, v0.13.5: listMyOrbiters
// { stationId }, a person call with the `orbit login` token, never `all`). One row each, Mission Control's order: id, name, state,
// pool, and the current task's id and state (never its title). The state is the one people read (§41 G6, M38.13: liveState), not the
// seat's last heartbeat: `never` as Mission Control says, else `working` on a claimed or working task, else `offline` as Mission
// Control says, else `idle`; `current` keeps the task's own state. Besides the space's own Orbiter and the web default, these are the
// ones `orbit send` takes (§41 G1). The station: --station (checked against the person's stations first, before any call), else
// this device's seat's (the one `orbit send` uses), else the person's first. `--json` prints [{ id, name, state, pool, current }].
// §54.6 (Uplink 0.21.2, V511): `orbit orbiters update <id>` and `orbit orbiters update --all [--include-spares]` send
// requestUplinkUpdate (§54.2) for one Orbiter or every Orbiter of the station, the station picked as above. The refusals (<id> and
// --all together or neither, --include-spares without --all, more than one id) exit 2 with the usage line before any call. Every
// 200 exits 0: one line per row of `results` in the Console's words (§54.4), and with --all the summary from `counts`; --json prints
// Mission Control's answer as it came.
// With --all Mission Control goes through the Orbiters one by one, up to 60 s: the call waits 70 (Uplink 0.24.0, t-20812); with no answer
// all the same, or a 5xx, it may still be at it, and the error says so in place of "unreachable" (exit 1).
// §82.7 (Uplink 0.21.22): a paused row's state (table and --json) is `paused`, or `pausing` while it still finishes its task, from
// OrbiterRow.pause (82.6; pause.js pauseState); any other row's is liveState's.
// §97.4 (Uplink 0.23.0, R48 2.12): a row with `overdue` (Mission Control 0.24.12) reads `quiet` in place of `idle` or `working`, in
// the table, its --json and `orbit status`; a paused row stays paused, and `never` and `offline` stay.
import { parseArgs } from '../args.js';
import { requirePerson, readSeat } from '../store.js';
import { getIdToken } from '../auth.js';
import { personClient } from '../mc.js';
import { OrbitError, McError, wordsOf } from '../errors.js';
import { stationFor } from './seat.js';
import { pauseState } from './pause.js';

const USAGE = 'orbit orbiters [--station s] [--json]';
const UPDATE_USAGE = 'orbit orbiters update <id> [--station s] [--json]\n       orbit orbiters update --all [--include-spares] [--station s] [--json]';
const HINTS = {
  not_registered: 'run: orbit login',
  not_in_station: 'run: orbit login, or name the station with --station',
};
/** §54.6's hints for requestUplinkUpdate's refusals (with the list's own). */
const UPDATE_HINTS = {
  ...HINTS,
  not_found: 'run: orbit orbiters (the ids you hold), or ask the station owner',
  not_owner: 'only the station owner can update every Orbiter; name one with orbit orbiters update <id>',
  system_orbiter: 'a System Orbiter updates from its service wait (§58.6)',
};
/** How long `update --all` waits: longer than Mission Control's own 60 s for the call. */
const ALL_MS = 70_000;
const ALL_LATE = "Mission Control didn't answer in time. It may still be asking the Orbiters to update, one by one. Look at their versions in the Console in a few minutes, before you run this again";
/** A Mission Control without the call (older than 0.17.0): the platform's 404 page, not Mission Control's own JSON. */
const NO_UPDATE_CALL = 'this Mission Control has no update call (it needs 0.17.0)';

/** §54.6: requestUplinkUpdate's outcomes, in the table's order, each row's line (the Console's words, §54.4) and its summary words. */
export const UPDATE_OUTCOMES = Object.freeze(['queued', 'retried', 'alreadyQueued', 'current', 'tooOld', 'retired', 'spare']);
const ROW_WORDS = {
  queued: (r) => `update queued (${r.taskId})`,
  retried: (r) => `update retried (${r.taskId})`,
  alreadyQueued: (r) => `update already queued (${r.taskId})`,
  current: () => 'already current',
  tooOld: () => 'needs a new session first (below 0.14.1; it updates at its next session start)',
  retired: () => 'retired, skipped',
  spare: () => 'spare, skipped (it updates before its first task)',
};
const SUMMARY_WORDS = { queued: 'queued', retried: 'retried', alreadyQueued: 'already queued', current: 'already current', tooOld: 'need a new session first', retired: 'retired skipped' };

/** One row of `results` as its line (§54.6). An outcome this Uplink doesn't know is printed as Mission Control named it. Pure. */
export function updateLine(row) {
  const words = wordsOf(ROW_WORDS, row?.outcome);
  return `${row?.seatId}: ${words ? words(row) : row?.outcome}`;
}

/**
 * --all's summary from `counts` (§54.6, the Console's 54.4): `<n> Orbiters: ` then each non-zero count in the table's order, joined by
 * `, `; <n> is the sum of every count. When `spare` isn't 0, a last line for the spares. With no count but spare above 0, the first
 * line is `<n> Orbiters` alone. → the lines. Pure.
 */
export function updateSummary(counts) {
  const c = counts && typeof counts === 'object' ? counts : {};
  const num = (v) => (Number.isFinite(v) ? v : 0);
  const total = Object.values(c).reduce((a, v) => a + num(v), 0);
  const parts = UPDATE_OUTCOMES.filter((o) => o !== 'spare' && num(c[o]) > 0).map((o) => `${num(c[o])} ${SUMMARY_WORDS[o]}`);
  const lines = [parts.length ? `${total} Orbiters: ${parts.join(', ')}` : `${total} Orbiters`];
  if (num(c.spare) > 0) lines.push(`${num(c.spare)} spares skipped: they update before their first task`);
  return lines;
}

/** G6's words when the person holds none in `stationId`. */
export const noneHeld = (stationId) => `no Orbiters held in station ${stationId}: create one in the Console (Orbiter, New Orbiter), or ask an admin to give you one`;

/**
 * §41 G6 (M38.13): an Orbiter's state as people read it, in the Console's orbiterState order. Mission Control's OrbiterRow.state is
 * the seat's last heartbeat, and a cloud Orbiter heartbeats at a session's start and after a task, nearly always idle (claimTask never
 * changes it). So: `never` as Mission Control says, else `working` on a claimed or working task (an offline seat included), else
 * `offline` as Mission Control says, else `idle`. A row with no state keeps null (the line prints `unknown`, the table `-`).
 * §97.4 (R48 2.12): `quiet` in place of `idle` or `working` while the row carries `overdue` ({ kind, since }). Pure.
 */
export function liveState(row) {
  const s = row?.state;
  if (s === undefined || s === null) return null;
  if (s === 'never') return 'never';
  const quiet = !!row?.overdue && typeof row.overdue === 'object';
  if (row?.current?.state === 'claimed' || row?.current?.state === 'working') return quiet ? 'quiet' : 'working';
  if (s === 'offline') return 'offline';
  return quiet ? 'quiet' : 'idle';
}

/** An OrbiterRow as `--json` prints it: the state people read (`paused` or `pausing` for a paused row, §82.7; else liveState), pool
 *  by name (or null), current as { taskId, state } (or null). Pure. */
export function orbiterOut(r) {
  const pool = typeof r?.pool === 'string' ? r.pool : typeof r?.pool?.name === 'string' ? r.pool.name : null;
  const current = r?.current && typeof r.current === 'object' ? { taskId: r.current.taskId ?? null, state: r.current.state ?? null } : null;
  return { id: r?.id, name: typeof r?.name === 'string' && r.name ? r.name : null, state: pauseState(r) ?? liveState(r), pool, current };
}

/** The table: id, name (- when unset), state, pool (- when none), task (`t-0140 working`, or -). Never a task title. Pure. */
export function formatOrbiters(rows) {
  const cols = [
    ['id', (r) => r.id],
    ['name', (r) => r.name ?? '-'],
    ['state', (r) => r.state ?? '-'],
    ['pool', (r) => r.pool ?? '-'],
    ['task', (r) => (r.current ? `${r.current.taskId} ${r.current.state}` : '-')],
  ];
  const width = cols.map(([h, f]) => Math.max(h.length, ...rows.map((r) => String(f(r) ?? '').length)));
  const line = (cells) => cells.map((c, i) => (i === cells.length - 1 ? c : c.padEnd(width[i]))).join('  ');
  return [line(cols.map(([h]) => h)), ...rows.map((r) => line(cols.map(([, f]) => String(f(r) ?? ''))))].join('\n');
}

/** The station as `orbit orbiters` picks it: --station (checked against the person's stations first, before any call), else this
 *  device's seat's (orbit send's), else the person's first. */
function pickStation(args, person, seat) {
  return args.station ? stationFor(args, person) : seat?.stationId ?? stationFor(args, person);
}

const usageError = (msg) => new OrbitError(`${msg}\nusage: ${UPDATE_USAGE}`, { code: 'usage', exitCode: 2 });

/** §54.6: `orbit orbiters update <id> | --all [--include-spares]`. `args._` starts with 'update'. */
async function runUpdate(args) {
  if (args.help) { console.log(`usage: ${UPDATE_USAGE}\n  asks Mission Control to update an Orbiter's Uplink (one you may update), or every Orbiter of the station (the owner)`); return 0; }
  // the refusals, before anything is read or sent
  const ids = args._.slice(1);
  const all = args.all === true;
  if (ids.length > 1) throw usageError('orbit orbiters update takes one Orbiter id');
  if (ids.length && all) throw usageError('name one Orbiter or --all, not both');
  if (!ids.length && !all) throw usageError('name an Orbiter, or --all for every Orbiter of the station');
  if (args['include-spares'] !== undefined && !all) throw usageError('--include-spares goes with --all');
  const person = requirePerson();
  const seat = readSeat();
  const stationId = pickStation(args, person, seat);
  const body = all ? { stationId, all: true, ...(args['include-spares'] === true && { includeSpares: true }) } : { stationId, seatId: ids[0] };
  const mc = personClient(await getIdToken());
  let r;
  try {
    r = await mc.call('requestUplinkUpdate', body, all ? { timeoutMs: ALL_MS } : {});
  } catch (e) {
    if (all && e instanceof McError && ((e.status === 0 && !e.neverLeft) || e.status >= 500)) throw new OrbitError(ALL_LATE, { code: e.code, exitCode: 1 });
    if (e instanceof McError && e.status === 404 && !e.body?.error?.code) e.hint = NO_UPDATE_CALL;
    else if (e instanceof McError && wordsOf(UPDATE_HINTS, e.code) && !e.hint) e.hint = wordsOf(UPDATE_HINTS, e.code);
    throw e;
  }
  if (args.json) { console.log(JSON.stringify(r)); return 0; }
  for (const row of Array.isArray(r?.results) ? r.results : []) console.log(updateLine(row));
  if (all) for (const line of updateSummary(r?.counts)) console.log(line);
  return 0;
}

export async function run(argv) {
  const args = parseArgs(argv, { booleans: ['json', 'help', 'all', 'include-spares'], aliases: { h: 'help' } });
  if (args._[0] === 'update') return runUpdate(args);
  if (args.help) {
    console.log([
      `usage: ${USAGE}`,
      '  the Orbiters you hold: id, name, state, pool, current task; orbit send takes these (and your station\'s own Orbiter, or the web default)',
      `usage: ${UPDATE_USAGE}`,
      '  update: asks Mission Control to update an Orbiter\'s Uplink (one you may update), or every Orbiter of the station (the owner)',
    ].join('\n'));
    return 0;
  }
  if (args._.length) throw new OrbitError(`orbit orbiters takes no arguments but update\nusage: ${USAGE}\n       ${UPDATE_USAGE}`, { exitCode: 2 });
  const person = requirePerson();
  const seat = readSeat();
  const stationId = pickStation(args, person, seat);
  if (seat?.handle && seat.handle !== person.handle) {
    console.error(`note: this device's seat is ${seat.handle}'s, so orbit send on this device judges ${seat.handle}'s Orbiters, not these`);
  }
  const mc = personClient(await getIdToken());
  let rows;
  try {
    rows = await mc.call('listMyOrbiters', { stationId });
  } catch (e) {
    if (e instanceof McError && wordsOf(HINTS, e.code) && !e.hint) e.hint = wordsOf(HINTS, e.code);
    throw e;
  }
  const out = (Array.isArray(rows) ? rows : []).map(orbiterOut);
  if (args.json) { console.log(JSON.stringify(out)); return 0; }
  console.log(out.length ? formatOrbiters(out) : noneHeld(stationId));
  return 0;
}
