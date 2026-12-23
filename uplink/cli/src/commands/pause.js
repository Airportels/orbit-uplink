// orbit pause <orbiterId> [--note "…"] and orbit unpause <orbiterId> (CONTRACT §82.7, Uplink 0.21.22, R31): pause an Orbiter, which
// finishes the task on hand and then takes nothing new until it is unpaused (§82.3), or unpause it. They are person calls,
// pauseOrbiter { stationId, seatId, note?, from } and unpauseOrbiter { stationId, seatId, from } (§82.2), made with the person's
// sign-in (personClient, as `orbit orbiters` does), and they name this device's ground seat in `from`: { seatId, session }, the session
// this Claude Code session's identity in the shape `orbit send` sends it (session.js sessionIn: { claudeSessionId, id }; a plain
// terminal's { claudeSessionId: null, id: null }), so Mission Control records the press as the ground seat's (via 'ground'). The station
// is the ground seat's. The usage is checked before anything is read or sent (exit 2): one Orbiter id; --note with pause only, at most
// 80 characters (82.1). They print the row's state, `<name>: paused`, `<name>: pausing after <taskId>` (or `pausing` with no task
// named), or `<name>: not paused`; --json prints Mission Control's OrbiterRow as it came. Refusals come in words, 82.2's codes each its
// own; a Mission Control without the calls (below 0.23.7: the platform's 404 page) is `Pausing needs Mission Control 0.23.7.`
// A cached session identity Mission Control doesn't know (the resolver's 404) is dropped and the call sent once more as the default,
// then as a plain terminal, as mc.js does for a call that sends `session` itself (§52.7, V179).
import { parseArgs } from '../args.js';
import { requirePerson, readSeat, isGroundSeat } from '../store.js';
import { getIdToken } from '../auth.js';
import { personClient, isUnknownIdentity } from '../mc.js';
import { sessionIn, dropBinding, writeBinding, OTHER_SEAT_LINE } from '../session.js';
import { OrbitError, McError, wordsOf } from '../errors.js';

export const PAUSE_USAGE = 'orbit pause <orbiterId> [--note "…"] [--json]';
export const UNPAUSE_USAGE = 'orbit unpause <orbiterId> [--json]';
/** §82.1: a pause's note is at most 80 characters. */
export const NOTE_MAX = 80;
/** §82.7: the line for a Mission Control without the calls (below 0.23.7), exactly. */
export const NEEDS_LINE = 'Pausing needs Mission Control 0.23.7.';

/**
 * §82.6: OrbiterRow.pause as a state word: `paused` once reached (reachedAt), else `pausing` (the Orbiter still finishes its task);
 * null when the row isn't paused. Pure.
 */
export function pauseState(row) {
  const p = row?.pause;
  if (!p || typeof p !== 'object') return null;
  return p.reachedAt ? 'paused' : 'pausing';
}

/** The line `orbit pause` and `orbit unpause` print for the row they get back (82.7): `Lapras: pausing after t-6210`. Pure. */
export function pauseLine(row) {
  const name = typeof row?.name === 'string' && row.name ? row.name : row?.id;
  const state = pauseState(row);
  if (state === 'pausing') {
    const cur = row?.current;
    const busy = cur && (cur.state === 'claimed' || cur.state === 'working') && cur.taskId;
    return `${name}: pausing${busy ? ` after ${cur.taskId}` : ''}`;
  }
  return `${name}: ${state ?? 'not paused'}`;
}

/**
 * §82.2's refusals in words, for `verb` (pause or unpause) on Orbiter `id`: [message, hint?]. A code this Uplink doesn't know → null
 * (Mission Control's own message is printed). Pure.
 */
export function refusalWords(code, { verb, id, stationId, field, seatId }) {
  switch (code) {
    case 'bad_request':
      return field === 'from'
        ? [`Mission Control won't take this device's ground seat (${seatId}) as the one pressing: it must be one of your own ground seats in station ${stationId}`, 'sign in with orbit login as the person this device\'s seat belongs to']
        : null;
    case 'not_found': return [`there's no Orbiter ${id} you may open in station ${stationId}`, 'orbit orbiters lists the Orbiters you hold'];
    case 'not_allowed': return [`you may not ${verb} ${id}: only its holder, someone whose role has orbiter.retire, or a manager of its Formation may`, 'ask its holder or an admin of your organisation'];
    case 'not_a_slot': return [`${id} is a ground seat: only an Orbiter can be ${verb}d`];
    case 'slot_retired': return [`${id} is retired: there is nothing to ${verb}`];
    case 'system_orbiter': return [`${id} is a System Orbiter: it is never paused`];
    case 'not_bound': return [`${id} is a spare (nobody holds it and no Formation has it): there is nothing to ${verb}`];
    default: return null;
  }
}
const HINTS = { not_registered: 'run: orbit login', not_in_station: 'run: orbit login' };

const usage = (verb, msg) => new OrbitError(`${msg}\nusage: ${verb === 'pause' ? PAUSE_USAGE : UNPAUSE_USAGE}`, { code: 'usage', exitCode: 2 });

/** The press, with `from`: once, and again as mc.js retries a session Mission Control doesn't know (the resolver's 404). orbit formation
 *  var set (§83.8) sends its `from` through it too. */
export async function press(mc, fn, body) {
  const s = body.from.session;
  const send = (session) => mc.call(fn, { ...body, from: { ...body.from, session } });
  try {
    return await send(s);
  } catch (e) {
    if (!s.claudeSessionId || !isUnknownIdentity(e)) throw e;
    if (s.id) {
      dropBinding(s.claudeSessionId); // a cached identity Mission Control doesn't know: once more as the default
      try {
        return await send({ ...s, id: null });
      } catch (e2) {
        if (!isUnknownIdentity(e2)) throw e2;
      }
    }
    writeBinding(s.claudeSessionId, { plain: true }); // V179: the Claude session's record is another seat's: a plain terminal
    process.stderr.write(`${OTHER_SEAT_LINE}\n`);
    return send({ claudeSessionId: null, id: null });
  }
}

async function runVerb(verb, argv) {
  const args = parseArgs(argv, { booleans: ['json', 'help'], aliases: { h: 'help' } });
  if (args.help) {
    console.log(verb === 'pause'
      ? `usage: ${PAUSE_USAGE}\n  pause an Orbiter (Mission Control 0.23.7): it finishes the task on hand, then takes nothing new until it is unpaused; --note (at most ${NOTE_MAX} characters) says why`
      : `usage: ${UNPAUSE_USAGE}\n  unpause an Orbiter you paused (or may pause): it takes work again`);
    return 0;
  }
  // the refusals, before anything is read or sent
  if (args._.length !== 1 || !args._[0]) throw usage(verb, `orbit ${verb} takes one Orbiter id`);
  const id = String(args._[0]);
  const note = args.note;
  if (note !== undefined && verb !== 'pause') throw usage(verb, '--note goes with orbit pause');
  if (note !== undefined && (note === true || note === '')) throw usage(verb, '--note needs its words');
  if (note !== undefined && Array.from(String(note)).length > NOTE_MAX) throw usage(verb, `--note is at most ${NOTE_MAX} characters`);
  requirePerson(); // signed in first (its refusal names orbit login)
  const seat = readSeat();
  if (!isGroundSeat(seat) || !seat.seatId || !seat.stationId) throw new OrbitError(`orbit ${verb} names this device's ground seat, and this device has none`, { code: 'no_ground_seat', hint: 'run: orbit seat add --ground (or orbit setup)' });
  const stationId = seat.stationId;
  const from = { seatId: seat.seatId, session: sessionIn() }; // §82.2: this ground seat, and this session as orbit send sends it
  const fn = verb === 'pause' ? 'pauseOrbiter' : 'unpauseOrbiter';
  const body = { stationId, seatId: id, ...(note !== undefined && { note: String(note) }), from };
  const mc = personClient(await getIdToken());
  let row;
  try {
    row = await press(mc, fn, body);
  } catch (e) {
    if (!(e instanceof McError)) throw e;
    if (e.status === 404 && !e.body?.error?.code) { // the platform's page: no such function (Mission Control below 0.23.7)
      e.message = NEEDS_LINE;
      e.hint = undefined;
      throw e;
    }
    const words = refusalWords(e.code, { verb, id, stationId, field: e.details?.field, seatId: seat.seatId });
    if (words) [e.message, e.hint] = [words[0], words[1]];
    else if (wordsOf(HINTS, e.code) && !e.hint) e.hint = wordsOf(HINTS, e.code);
    throw e;
  }
  if (args.json) { console.log(JSON.stringify(row)); return 0; }
  console.log(pauseLine(row));
  return 0;
}

export const run = (argv) => runVerb('pause', argv);
export const runUnpause = (argv) => runVerb('unpause', argv);
