// orbit orbiters [--station s] [--json]: the Orbiters the signed-in person holds (CONTRACT §41 G6, v0.13.5: listMyOrbiters
// { stationId }, a person call with the `orbit login` token, never `all`). One row each, Mission Control's order: id, name, state,
// pool, and the current task's id and state (never its title). The state is the one people read (§41 G6, M38.13: liveState), not the
// seat's last heartbeat: `never` as Mission Control says, else `working` on a claimed or working task, else `offline` as Mission
// Control says, else `idle`; `current` keeps the task's own state. Besides the space's own Orbiter and the web default, these are the
// ones `orbit send` takes (§41 G1). The station: --station (checked against the person's stations first, before any call), else
// this device's seat's (the one `orbit send` uses), else the person's first. `--json` prints [{ id, name, state, pool, current }].
import { parseArgs } from '../args.js';
import { requirePerson, readSeat } from '../store.js';
import { getIdToken } from '../auth.js';
import { personClient } from '../mc.js';
import { OrbitError, McError } from '../errors.js';
import { stationFor } from './seat.js';

const USAGE = 'orbit orbiters [--station s] [--json]';
const HINTS = {
  not_registered: 'run: orbit login',
  not_in_station: 'run: orbit login, or name the station with --station',
};

/** G6's words when the person holds none in `stationId`. */
export const noneHeld = (stationId) => `no Orbiters held in station ${stationId}: create one in the Console (Orbiter, New Orbiter), or ask an admin to give you one`;

/**
 * §41 G6 (M38.13): an Orbiter's state as people read it, in the Console's orbiterState order. Mission Control's OrbiterRow.state is
 * the seat's last heartbeat, and a cloud Orbiter heartbeats at a session's start and after a task, nearly always idle (claimTask never
 * changes it). So: `never` as Mission Control says, else `working` on a claimed or working task (an offline seat included), else
 * `offline` as Mission Control says, else `idle`. A row with no state keeps null (the line prints `unknown`, the table `-`). Pure.
 */
export function liveState(row) {
  const s = row?.state;
  if (s === undefined || s === null) return null;
  if (s === 'never') return 'never';
  if (row?.current?.state === 'claimed' || row?.current?.state === 'working') return 'working';
  return s === 'offline' ? 'offline' : 'idle';
}

/** An OrbiterRow as `--json` prints it: the state people read (liveState), pool by name (or null), current as { taskId, state } (or
 *  null). Pure. */
export function orbiterOut(r) {
  const pool = typeof r?.pool === 'string' ? r.pool : typeof r?.pool?.name === 'string' ? r.pool.name : null;
  const current = r?.current && typeof r.current === 'object' ? { taskId: r.current.taskId ?? null, state: r.current.state ?? null } : null;
  return { id: r?.id, name: typeof r?.name === 'string' && r.name ? r.name : null, state: liveState(r), pool, current };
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

export async function run(argv) {
  const args = parseArgs(argv, { booleans: ['json', 'help'], aliases: { h: 'help' } });
  if (args.help) { console.log(`usage: ${USAGE}\n  the Orbiters you hold: id, name, state, pool, current task; orbit send takes these (and your station's own Orbiter, or the web default)`); return 0; }
  if (args._.length) throw new OrbitError(`orbit orbiters takes no arguments\nusage: ${USAGE}`, { exitCode: 2 });
  const person = requirePerson();
  const seat = readSeat();
  // --station is checked against the person's stations before any call; else the seat's (orbit send's); else the person's first
  const stationId = args.station ? stationFor(args, person) : seat?.stationId ?? stationFor(args, person);
  if (seat?.handle && seat.handle !== person.handle) {
    console.error(`note: this device's seat is ${seat.handle}'s, so orbit send on this device judges ${seat.handle}'s Orbiters, not these`);
  }
  const mc = personClient(await getIdToken());
  let rows;
  try {
    rows = await mc.call('listMyOrbiters', { stationId });
  } catch (e) {
    if (e instanceof McError && HINTS[e.code] && !e.hint) e.hint = HINTS[e.code];
    throw e;
  }
  const out = (Array.isArray(rows) ? rows : []).map(orbiterOut);
  if (args.json) { console.log(JSON.stringify(out)); return 0; }
  console.log(out.length ? formatOrbiters(out) : noneHeld(stationId));
  return 0;
}
