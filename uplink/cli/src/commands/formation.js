// orbit formation var get <formation> and orbit formation var set <formation> <name> on|off [--note "…"] (CONTRACT §83.8, Uplink
// 0.22.0, R32): a Formation's variables (83.1), read and flipped from the ground. Both are person calls made with the person's sign-in
// (personClient, as orbit pause does). The Formation is named by its id or its name: listFormations finds it (an id, or a name in any
// case), else getFormation is asked for the id itself (an archived one). `get` reads getFormation's FormationDetail.variables and
// .parked (83.7) and prints, per variable, its name and On or Off; who set it, from where and when, and the note; its time limit; and
// how many runs are parked on it. `set` calls setFormationVariable { stationId, formationId, name, value, note?, from } (83.5) naming
// this device's ground seat in `from` exactly as orbit pause does ({ seatId, session }: session.js sessionIn, with pause.js press's
// retry for a session identity Mission Control doesn't know), and prints `deploying: On → Off · released 3 runs`. Its refusals come
// in words, 83.5's codes each its own. Below Mission Control 0.24.0 (the calls are the platform's 404 page, or a FormationDetail with
// no `variables`) both print exactly `Formation variables need Mission Control 0.24.0.` The usage is checked before anything is read
// or sent (exit 2): the formation, the name, on or off, and --note (set only, at most 200 characters, 83.5).
// Uplink 0.22.1 (§84.4, 83.13 item 5): `set` reaches a named setter who can't open the Formation. When getFormation answers 404 and
// the Formation was named by an id (no Formation the person may open has that name or id), set calls setFormationVariable by that id
// and Mission Control decides; a name it can't find says to name it by its id.
import { parseArgs } from '../args.js';
import { requirePerson, readSeat, isGroundSeat } from '../store.js';
import { getIdToken } from '../auth.js';
import { personClient } from '../mc.js';
import { sessionIn } from '../session.js';
import { OrbitError, McError } from '../errors.js';
import { stationFor } from './seat.js';
import { press } from './pause.js';
import { whenWords } from './runs.js';

export const FVAR_MIN_CONTRACT = '0.24.0';
/** §83.8: the line for a Mission Control without Formation variables (below 0.24.0), exactly. */
export const NEEDS_LINE = 'Formation variables need Mission Control 0.24.0.';
/** §83.5: a set's note is at most 200 characters. */
export const NOTE_MAX = 200;
export const GET_USAGE = 'orbit formation var get <formation> [--station s] [--json]';
export const SET_USAGE = 'orbit formation var set <formation> <name> on|off [--note "…"] [--json]';
const USAGE = `usage: ${GET_USAGE}\n       ${SET_USAGE}`;

const usage = (msg, line = USAGE) => new OrbitError(`${msg}\n${line.startsWith('usage:') ? line : `usage: ${line}`}`, { code: 'usage', exitCode: 2 });
/** The platform's 404 page: no such function (McError's code http_404, no body code). */
const noFunction = (e) => e instanceof McError && e.code === 'http_404';
const needs = () => new OrbitError(NEEDS_LINE, { code: 'mc_too_old', exitCode: 1 });

/** On or Off for a boolean (anything else: '?'). Pure. */
export const onOff = (v) => (v === true ? 'On' : v === false ? 'Off' : '?');
/** `on` | `off` (any case) → true | false; anything else → null. Pure. */
export function valueOf(word) {
  const w = String(word ?? '').toLowerCase();
  return w === 'on' ? true : w === 'off' ? false : null;
}
/** 83.1's alertAfterMin in words: `30 min`, `2 h`, `1 day`; null → null (no time limit). Pure. */
export function limitWords(min) {
  if (typeof min !== 'number' || !Number.isFinite(min) || min <= 0) return null;
  if (min % 1440 === 0) return `${min / 1440} day${min === 1440 ? '' : 's'}`;
  if (min % 60 === 0) return `${min / 60} h`;
  return `${min} min`;
}
/** Where a set came from (83.7's `via`, and the ground session's name). Pure. */
function fromWords(v) {
  switch (v.via) {
    case 'console': return ' in the Console';
    case 'connector': return ' through the Orbit Connector';
    case 'ground': return ` from a ground seat${v.session ? ` (session ${v.session})` : ''}`;
    case 'orbiter': return ' (the orchestrator Orbiter)';
    default: return v.via ? ` (${v.via})` : '';
  }
}
/** Who set it: a handle (@ana), or the orchestrator Orbiter's name. Pure. */
const byWords = (v) => (v.via === 'orbiter' ? String(v.setBy) : `@${v.setBy}`);
/** `N runs`, `1 run`. Pure. */
export const runsWord = (n) => `${n} run${n === 1 ? '' : 's'}`;

/**
 * How many runs are parked on each variable (83.7): FormationDetail.parked is grouped by card. Each run's variable is its own
 * (`parked.variable` on its open-run row) first; only a run without one there is read from the current map's card. Pure.
 */
export function parkedCounts(detail) {
  const counts = {};
  const cards = new Map((detail?.map?.steps ?? []).filter((c) => c?.kind === 'wait_until' && c.wait).map((c) => [c.id, c.wait.variable]));
  const openParked = new Map((detail?.openRuns ?? []).filter((r) => r?.parked?.variable).map((r) => [r.id, r.parked.variable]));
  for (const g of Array.isArray(detail?.parked) ? detail.parked : []) {
    for (const r of Array.isArray(g?.runs) ? g.runs : []) {
      const name = openParked.get(r.runId) ?? cards.get(g.cardId); // t-6543 (NIT-2): the run's own variable first
      if (name) counts[name] = (counts[name] ?? 0) + 1;
    }
  }
  return counts;
}

/** One FormationVariable (83.7) in lines, with `parked` runs on it. Pure. */
export function variableLines(v, parked = 0) {
  const lines = [`${v.name}: ${onOff(v.value)}${v.description ? `  ${v.description}` : ''}`];
  if (v.setBy) lines.push(`  set by ${byWords(v)}${fromWords(v)} at ${whenWords(v.setAt)}${v.note ? ` · note: ${JSON.stringify(v.note)}` : ''}`);
  else lines.push(`  not set since it was added${v.note ? ` · note: ${JSON.stringify(v.note)}` : ''}`);
  const limit = limitWords(v.alertAfterMin);
  const lim = limit ? `time limit ${limit}${v.overLimit ? `, passed (blocking since ${whenWords(v.blockingSince)})` : ''}` : 'no time limit';
  lines.push(`  ${lim} · ${parked ? `${runsWord(parked)} parked on it` : 'no run parked on it'}`);
  return lines;
}

/** `deploying: On → Off · released 3 runs` (83.8); with no earlier value known, `deploying: Off · released 3 runs`. Pure. */
export function setLine(name, from, to, released) {
  const n = Number.isInteger(released) ? released : 0;
  return `${name}: ${typeof from === 'boolean' ? `${onOff(from)} → ` : ''}${onOff(to)} · released ${n ? runsWord(n) : 'no runs'}`;
}

/**
 * 83.5's refusals of setFormationVariable in words, for variable `name` of Formation `fname`: [message, hint?]. A code this Uplink
 * doesn't know → null (Mission Control's own message is printed). Pure.
 */
export function refusalWords(code, { name, fname, ref, stationId, field, seatId, formation = false }) {
  switch (code) {
    case 'not_found':
      return formation // t-6543 (NIT-3): the Formation's own 404 (83.5: `no Formation … in station …`) is told from the variable's
        ? [`there's no Formation ${ref} you may open in station ${stationId}`, SETTER_HINT] // t-6583 (SHOULD-1): set is the only caller: 83.13 item 5's words
        : [`there's no variable ${name} in ${fname}`, `orbit formation var get ${ref} lists its variables`];
    case 'formation_archived': return [`${fname} is archived: its variables can't be set`];
    case 'not_allowed': return [`you may not set ${name} in ${fname}: only the Formation's managers and the people the variable names as its setters may`, 'ask a manager of the Formation to name you as a setter'];
    case 'bad_request':
      return field === 'from'
        ? [`Mission Control won't take this device's ground seat (${seatId}) as the one setting it: it must be one of your own ground seats in station ${stationId}`, 'sign in with orbit login as the person this device\'s seat belongs to']
        : null;
    default: return null;
  }
}
const HINTS = { not_registered: 'run: orbit login', not_in_station: 'run: orbit login' };

const ID_SHAPE = /^[a-z0-9][a-z0-9-]{0,39}$/;
/**
 * The Formation `ref` names (an id, or a name in any case) → FormationDetail with `variables`; else the words. With `setter` (set,
 * 83.13 item 5): a ref of an id's shape that no Formation the person may open is named by, and that getFormation answers 404 → null,
 * so set calls setFormationVariable by that id and Mission Control decides (a named setter may set a variable of a Formation they
 * can't open, 83.12 item 6); a name not found says to name it by its id.
 */
async function formationDetail(mc, stationId, ref, { setter = false } = {}) {
  let list;
  try {
    list = await mc.call('listFormations', { stationId });
  } catch (e) {
    if (noFunction(e)) throw needs(); // below 0.20.0: no Formations at all
    throw e;
  }
  const find = (rows) => {
    const hit = rows.find((f) => f?.id === ref);
    if (hit) return hit;
    const named = rows.filter((f) => typeof f?.name === 'string' && f.name.toLowerCase() === ref.toLowerCase());
    if (named.length > 1) throw usage(`${named.length} Formations are called ${JSON.stringify(ref)}: name one by its id (${named.map((f) => f.id).join(', ')})`);
    return named[0];
  };
  let hit = find(Array.isArray(list) ? list : []);
  if (!hit) { // t-6543 (NIT-3): an archived Formation, named by its name, is found too (its set then gets 409 formation_archived's words)
    const archived = await mc.call('listFormations', { stationId, archived: true }).catch(() => null);
    hit = find(Array.isArray(archived) ? archived : []);
  }
  const gone = () => new OrbitError(`there's no Formation ${ref} you may open in station ${stationId} [not_found]`, { code: 'not_found', exitCode: 1, hint: setter ? SETTER_HINT : 'name it by its id or its name, as the Console shows it' });
  if (!hit && !ID_SHAPE.test(ref)) throw gone(); // no such name, and not an id's shape: nothing to ask for
  let detail;
  try {
    detail = await mc.call('getFormation', { stationId, formationId: hit?.id ?? ref });
  } catch (e) {
    if (noFunction(e)) throw needs();
    if (e instanceof McError && e.code === 'not_found') {
      if (setter && !hit) return null; // 83.13 item 5: set by this id, and let Mission Control decide
      throw gone();
    }
    throw e;
  }
  if (!detail || typeof detail !== 'object' || !Array.isArray(detail.variables)) throw needs(); // 83.7: absent below 0.24.0
  return detail;
}

/** 83.13 item 5: set's hint for a Formation it can't find by name. */
export const SETTER_HINT = 'name it by its id: a setter the Formation names may set its variable by its id without being able to open it';

async function runGet(args) {
  if (args._.length !== 1 || !args._[0]) throw usage('orbit formation var get takes one Formation, by its id or its name', GET_USAGE);
  if (args.note !== undefined) throw usage('--note goes with orbit formation var set', GET_USAGE);
  const ref = String(args._[0]);
  const person = requirePerson();
  let seat = null;
  try { seat = readSeat(); } catch { seat = null; }
  const stationId = args.station === undefined && isGroundSeat(seat) && seat?.stationId ? seat.stationId : stationFor(args, person);
  const mc = personClient(await getIdToken());
  const detail = await formationDetail(mc, stationId, ref);
  const f = detail.formation ?? {};
  if (args.json) { console.log(JSON.stringify({ formation: { id: f.id, name: f.name }, variables: detail.variables, parked: detail.parked ?? [] })); return 0; }
  const vars = detail.variables;
  if (!vars.length) {
    console.log(`${f.name ?? ref} (${f.id ?? ref}) has no variables: a manager adds them in the Console`);
    return 0;
  }
  const counts = parkedCounts(detail);
  console.log(`${f.name ?? ref} (${f.id ?? ref}): ${vars.length} variable${vars.length === 1 ? '' : 's'}`);
  for (const v of vars) for (const l of variableLines(v, counts[v.name] ?? 0)) console.log(l);
  return 0;
}

async function runSet(args) {
  if (args._.length !== 3) throw usage('orbit formation var set takes the Formation, the variable\'s name and on or off', SET_USAGE);
  const [ref, name, word] = args._.map(String);
  if (!ref || !name) throw usage('orbit formation var set takes the Formation, the variable\'s name and on or off', SET_USAGE);
  const value = valueOf(word);
  if (value === null) throw usage(`the value is on or off (got ${JSON.stringify(word)})`, SET_USAGE);
  const note = args.note;
  if (note !== undefined && (note === true || note === '')) throw usage('--note needs its words', SET_USAGE);
  if (note !== undefined && Array.from(String(note)).length > NOTE_MAX) throw usage(`--note is at most ${NOTE_MAX} characters`, SET_USAGE);
  if (args.station !== undefined) throw usage('orbit formation var set acts in this device\'s ground seat\'s station: it takes no --station', SET_USAGE);
  requirePerson(); // signed in first (its refusal names orbit login)
  const seat = readSeat();
  if (!isGroundSeat(seat) || !seat.seatId || !seat.stationId) throw new OrbitError('orbit formation var set names this device\'s ground seat, and this device has none', { code: 'no_ground_seat', hint: 'run: orbit seat add --ground (or orbit setup)' });
  const stationId = seat.stationId;
  const mc = personClient(await getIdToken());
  const detail = await formationDetail(mc, stationId, ref, { setter: true }); // null: by the id given (83.13 item 5)
  const formationId = detail?.formation?.id ?? ref;
  const fname = detail?.formation?.name ?? ref;
  const before = detail?.variables.find((v) => v?.name === name);
  const from = { seatId: seat.seatId, session: sessionIn() }; // §83.5 as 82.2: this ground seat, and this session as orbit send sends it
  const body = { stationId, formationId, name, value, ...(note !== undefined && { note: String(note) }), from };
  let res;
  try {
    res = await press(mc, 'setFormationVariable', body);
  } catch (e) {
    if (!(e instanceof McError)) throw e;
    if (noFunction(e)) throw needs();
    const formation = e.code === 'not_found' && /^no Formation /.test(String(e.body?.error?.message ?? '')); // the Formation's 404, not the variable's
    const words = refusalWords(e.code, { name, fname, ref, stationId, field: e.details?.field, seatId: seat.seatId, formation });
    if (words) [e.message, e.hint] = [`${words[0]} [${e.code}]`, words[1]];
    else if (HINTS[e.code] && !e.hint) e.hint = HINTS[e.code];
    throw e;
  }
  if (args.json) { console.log(JSON.stringify(res)); return 0; }
  const to = typeof res?.variable?.value === 'boolean' ? res.variable.value : value;
  console.log(setLine(name, before?.value, to, res?.released));
  return 0;
}

export async function run(argv) {
  const args = parseArgs(argv, { booleans: ['json', 'help'], aliases: { h: 'help' } });
  const [group, verb, ...rest] = args._;
  if (args.help || !group) {
    console.log(`${USAGE}\n  a Formation's variables (Mission Control 0.24.0): get prints each one, On or Off, who set it, from where and when, its note,\n  its time limit and the runs parked on it; set flips one (--note, at most ${NOTE_MAX} characters: why) and releases the runs it lets go on`);
    return args.help ? 0 : 2;
  }
  if (group !== 'var') throw usage(`orbit formation ${group}: unknown; orbit formation var get or set`);
  const sub = { ...args, _: rest };
  if (verb === 'get') return runGet(sub);
  if (verb === 'set') return runSet(sub);
  throw usage(`orbit formation var ${verb ?? ''}: get or set`.replace(/ :/, ':'));
}
