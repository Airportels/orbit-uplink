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
// Uplink 0.22.2 (§88.8, Mission Control 0.24.5): typed variables. `get` adds `<type>, default <default>` to a typed row (a disabled one
// reads `disabled, reads as <default>`; a String quoted as 88.2 quotes it); a row with no `type` prints as 0.22.1. `set` types its word
// by the row's `type` (typedValue: on|off; a number in JSON's grammar, finite and within 2^53 − 1; the text, made NFC, within 88.1's
// limits): a misfit is exit 2 with no call. The value position is found before the flags are parsed, so `-1` there is a value and
// `--` ends the flags; `""` is the empty String. By id with no detail (83.13 item 5) it guesses (guessValue) and, on 400 bad_request
// with details.varType, retries once as that type. New `reset` sends `reset: true`. An old server (a reset on a row with no `type`:
// no call; or a 400 with no details.field after a reset or a non-boolean value) prints TYPED_NEEDS_LINE, exit 1. A row with no
// `type` and a word that isn't on|off is a Boolean's misfit, as in 0.22.1: its usage line, exit 2, no call, TYPED_NEEDS_LINE the
// hint (88.11 item 5).
// 409 variable_disabled prints 88.8's words.
import { parseArgs } from '../args.js';
import { requirePerson, readSeat, isGroundSeat } from '../store.js';
import { getIdToken } from '../auth.js';
import { personClient } from '../mc.js';
import { sessionIn } from '../session.js';
import { OrbitError, McError, wordsOf } from '../errors.js';
import { stationFor } from './seat.js';
import { press } from './pause.js';
import { whenWords, quoted, shown } from './runs.js';

export const FVAR_MIN_CONTRACT = '0.24.0';
/** §83.8: the line for a Mission Control without Formation variables (below 0.24.0), exactly. */
export const NEEDS_LINE = 'Formation variables need Mission Control 0.24.0.';
/** §83.5: a set's note is at most 200 characters. */
export const NOTE_MAX = 200;
export const GET_USAGE = 'orbit formation var get <formation> [--station s] [--json]';
export const SET_USAGE = 'orbit formation var set <formation> <name> <value> [--note "…"] [--json]';
export const RESET_USAGE = 'orbit formation var reset <formation> <name> [--note "…"] [--json]';
const USAGE = `usage: ${GET_USAGE}\n       ${SET_USAGE}\n       ${RESET_USAGE}`;
/** §88.8: the line for a Mission Control without typed variables (below 0.24.5), exactly; exit 1. */
export const TYPED_NEEDS_LINE = 'Typed variables need Mission Control 0.24.5.';
export const TVAR_MIN_CONTRACT = '0.24.5';
/** §88.1: a Number's magnitude is at most 2^53 − 1; a String is at most 200 in length. */
export const NUMBER_MAX = 2 ** 53 - 1;
export const TEXT_MAX = 200;
/** §88.8: a number in JSON's grammar (no 0x10, no spaces, no leading +). */
export const NUMBER_RE = /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/;
/** §88.1: what a String may not hold (so it is one line, with no bidi or invisible control). */
// eslint-disable-next-line no-control-regex
export const TEXT_FORBIDDEN = /[\u0000-\u001F\u007F-\u009F\u2028\u2029\uFEFF\u200E\u200F\u202A-\u202E\u2066-\u2069]/;

const usage = (msg, line = USAGE) => new OrbitError(`${msg}\n${line.startsWith('usage:') ? line : `usage: ${line}`}`, { code: 'usage', exitCode: 2 });
/** The platform's 404 page: no such function (McError's code http_404, no body code). */
const noFunction = (e) => e instanceof McError && e.code === 'http_404';
const needs = () => new OrbitError(NEEDS_LINE, { code: 'mc_too_old', exitCode: 1 });

/** On or Off for a boolean (anything else: '?'). Pure. */
export const onOff = (v) => (v === true ? 'On' : v === false ? 'Off' : '?');
/** §88.8: a value in words by its type: On or Off, a number as JSON writes it, a String quoted as 88.2 quotes it; else '?'. Pure. */
export function valueWords(v) {
  if (typeof v === 'boolean') return onOff(v);
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  if (typeof v === 'string') return quoted(v);
  return '?';
}
/**
 * §88.8: `word` as a value of `type`: { value } or { misfit } (the words of the exit 2). boolean: on|off in any case; number: JSON's
 * grammar, finite, magnitude at most 2^53 − 1 (-0 as 0); string: the text made NFC, well formed, at most 200 long, none of 88.1's
 * refused characters. Pure.
 */
export function typedValue(word, type) {
  const w = String(word ?? '');
  if (type === 'boolean') {
    const b = valueOf(w);
    return b === null ? { misfit: `${JSON.stringify(w)} isn't on or off, and the variable is a boolean` } : { value: b };
  }
  if (type === 'number') {
    if (!NUMBER_RE.test(w)) return { misfit: `${JSON.stringify(w)} isn't a number (digits, an optional - and . and exponent, as JSON writes one), and the variable is a number` };
    const n = Number(w);
    if (!Number.isFinite(n) || Math.abs(n) > NUMBER_MAX) return { misfit: `${JSON.stringify(w)} is outside a number variable's range (at most ${NUMBER_MAX} either way)` };
    return { value: n === 0 ? 0 : n }; // -0 as 0
  }
  if (type === 'string') {
    const t = w.normalize('NFC');
    if (typeof t.isWellFormed === 'function' && !t.isWellFormed()) return { misfit: 'the text holds a lone surrogate' };
    if (t.length > TEXT_MAX) return { misfit: `the text is at most ${TEXT_MAX} long (it is ${t.length})` };
    if (TEXT_FORBIDDEN.test(t)) return { misfit: 'the text holds a line break, a control or an invisible direction character: a string variable is one line' };
    return { value: t };
  }
  return { misfit: `the variable's type ${JSON.stringify(type)} isn't one this Uplink knows` };
}
/** §88.8 (83.13 item 5, by id with no detail): a word's type guessed: on|off a boolean, a number in JSON's grammar a number, else text. */
export function guessType(word) {
  const w = String(word ?? '');
  if (valueOf(w) !== null) return 'boolean';
  return NUMBER_RE.test(w) && !typedValue(w, 'number').misfit ? 'number' : 'string';
}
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
  const counts = new Map(); // t-7462 (SHOULD-6): by own name only, so a variable `constructor` counts from 0, never Object's
  const cards = new Map((detail?.map?.steps ?? []).filter((c) => c?.kind === 'wait_until' && c.wait).map((c) => [c.id, c.wait.variable]));
  const openParked = new Map((detail?.openRuns ?? []).filter((r) => r?.parked?.variable).map((r) => [r.id, r.parked.variable]));
  for (const g of Array.isArray(detail?.parked) ? detail.parked : []) {
    for (const r of Array.isArray(g?.runs) ? g.runs : []) {
      const name = openParked.get(r.runId) ?? cards.get(g.cardId); // t-6543 (NIT-2): the run's own variable first
      if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  return Object.fromEntries(counts); // own properties only (CreateDataProperty), read through parkedOn
}
/** The count parkedCounts gave `name`, by its own key only (0 for none). Pure. */
export const parkedOn = (counts, name) => (counts && typeof name === 'string' && Object.hasOwn(counts, name) && Number.isInteger(counts[name]) ? counts[name] : 0);

/** One FormationVariable (83.7) in lines, with `parked` runs on it. Pure. */
export function variableLines(v, parked = 0) {
  // §88.8: a typed row adds its type and default; a disabled one reads as its default; a row with no type prints as 0.22.1
  const typed = typeof v.type === 'string';
  const now = typed && v.enabled === false ? `disabled, reads as ${valueWords(v.defaultValue)}` : typed ? valueWords(v.value) : onOff(v.value);
  const lines = [`${v.name}: ${now}${typed ? ` · ${v.type}, default ${valueWords(v.defaultValue)}` : ''}${v.description ? `  ${shown(String(v.description))}` : ''}`];
  if (v.setBy) lines.push(`  set by ${byWords(v)}${fromWords(v)} at ${whenWords(v.setAt)}${v.note ? ` · note: ${quoted(v.note)}` : ''}`);
  else lines.push(`  not set since it was added${v.note ? ` · note: ${quoted(v.note)}` : ''}`);
  const limit = typed && v.type !== 'boolean' ? null : limitWords(v.alertAfterMin); // §88.8: a Number or String has no time limit
  const lim = limit ? `time limit ${limit}${v.overLimit ? `, passed (blocking since ${whenWords(v.blockingSince)})` : ''}` : 'no time limit';
  lines.push(`  ${lim} · ${parked ? `${runsWord(parked)} parked on it` : 'no run parked on it'}`);
  return lines;
}

/** `deploying: On → Off · released 3 runs` (83.8); with no earlier value known, `deploying: Off · released 3 runs`. Pure. */
export function setLine(name, from, to, released, { reset = false } = {}) {
  const n = Number.isInteger(released) ? released : 0;
  const known = (x) => typeof x === 'boolean' || typeof x === 'number' || typeof x === 'string';
  // §88.8: `max_deploys: 2 → 3 · released 3 runs`, `channel: "beta" → "stable" (reset) · released no runs`; a Boolean's as 83.8
  return `${name}: ${known(from) ? `${valueWords(from)} → ` : ''}${valueWords(to)}${reset ? ' (reset)' : ''} · released ${n ? runsWord(n) : 'no runs'}`;
}
/** §88.8: 409 variable_disabled in words; the default from the refusal's details (or the row); none known: without it. Pure. */
export function disabledWords(name, defaultValue) {
  return defaultValue === undefined || defaultValue === null
    ? `${name} is disabled and reads as its default. A manager enables it.`
    : `${name} is disabled and reads as its default, ${valueWords(defaultValue)}. A manager enables it.`;
}

/**
 * 83.5's refusals of setFormationVariable in words, for variable `name` of Formation `fname`: [message, hint?]. A code this Uplink
 * doesn't know → null (Mission Control's own message is printed). Pure.
 */
export function refusalWords(code, { name, fname, ref, stationId, field, seatId, formation = false, varType = null }) {
  switch (code) {
    case 'not_found':
      return formation // t-6543 (NIT-3): the Formation's own 404 (83.5: `no Formation … in station …`) is told from the variable's
        ? [`there's no Formation ${ref} you may open in station ${stationId}`, SETTER_HINT] // t-6583 (SHOULD-1): set is the only caller: 83.13 item 5's words
        : [`there's no variable ${name} in ${fname}`, `orbit formation var get ${ref} lists its variables`];
    case 'formation_archived': return [`${fname} is archived: its variables can't be set`];
    case 'not_allowed': return [`you may not set ${name} in ${fname}: only the Formation's managers and the people the variable names as its setters may`, 'ask a manager of the Formation to name you as a setter'];
    case 'bad_request':
      if (field === 'value' && varType) return [`that value doesn't fit ${name}, a ${varType} variable`, `orbit formation var get ${ref} shows its type and default`]; // §88.4 step 3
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
  for (const v of vars) for (const l of variableLines(v, parkedOn(counts, v.name))) console.log(l);
  return 0;
}

/** §88.8: the old server's line (below 0.24.5), exit 1. */
const typedNeeds = () => new OrbitError(TYPED_NEEDS_LINE, { code: 'mc_too_old', exitCode: 1 });
/** §88.8: an old server's answer to a typed value or a reset: 400 bad_request with no details.field. */
const oldServerRefusal = (e) => e instanceof McError && e.code === 'bad_request' && !e.details?.field;

/** `set` (word given) or `reset` (no word): checked, typed, sent with 82.2's `from`; one retry by id (88.8). */
async function runChange(args, { reset }) {
  const use = reset ? RESET_USAGE : SET_USAGE;
  const want = reset ? 2 : 3;
  const what = reset ? 'orbit formation var reset takes the Formation and the variable\'s name' : 'orbit formation var set takes the Formation, the variable\'s name and its value';
  if (args._.length !== want) throw usage(what, use);
  const [ref, name, word] = args._.map(String);
  if (!ref || !name) throw usage(what, use);
  const note = args.note;
  if (note !== undefined && (note === true || note === '')) throw usage('--note needs its words', use);
  if (note !== undefined && Array.from(String(note)).length > NOTE_MAX) throw usage(`--note is at most ${NOTE_MAX} characters`, use);
  if (args.station !== undefined) throw usage(`orbit formation var ${reset ? 'reset' : 'set'} acts in this device's ground seat's station: it takes no --station`, use);
  requirePerson(); // signed in first (its refusal names orbit login)
  const seat = readSeat();
  if (!isGroundSeat(seat) || !seat.seatId || !seat.stationId) throw new OrbitError(`orbit formation var ${reset ? 'reset' : 'set'} names this device's ground seat, and this device has none`, { code: 'no_ground_seat', hint: 'run: orbit seat add --ground (or orbit setup)' });
  const stationId = seat.stationId;
  const mc = personClient(await getIdToken());
  const detail = await formationDetail(mc, stationId, ref, { setter: true }); // null: by the id given (83.13 item 5)
  const formationId = detail?.formation?.id ?? ref;
  const fname = detail?.formation?.name ?? ref;
  const before = detail?.variables.find((v) => v?.name === name);
  // the value: by the row's type; a row with no type is an old server (on|off only, no reset); no row: the guess (88.8)
  let type = null;
  let value;
  if (!reset) {
    if (before && typeof before.type !== 'string') {
      const b = valueOf(word);
      if (b === null) { // §88.11 item 5: below 0.24.5 every variable is a Boolean, so a word that isn't on|off is its misfit, as in 0.22.1
        const e = usage(`the value is on or off (got ${JSON.stringify(word)})`, SET_USAGE); // exit 2, no call
        e.hint = TYPED_NEEDS_LINE; // for the person who meant a number or text
        throw e;
      }
      value = b;
    } else {
      type = before ? before.type : guessType(word);
      const t = typedValue(word, type);
      if (t.misfit) throw usage(t.misfit, SET_USAGE);
      value = t.value;
    }
  } else if (before && typeof before.type !== 'string') throw typedNeeds(); // a reset below 0.24.5: no call
  const from = { seatId: seat.seatId, session: sessionIn() }; // §83.5 as 82.2: this ground seat, and this session as orbit send sends it
  const bodyOf = (v) => ({ stationId, formationId, name, ...(reset ? { reset: true } : { value: v }), ...(note !== undefined && { note: String(note) }), from });
  const refused = (e) => {
    if (!(e instanceof McError)) return e;
    if (noFunction(e)) return needs();
    if (e.code === 'variable_disabled') { // §88.4: 409 with details.defaultValue; else the row's
      const d = e.details?.defaultValue !== undefined ? e.details.defaultValue : before?.defaultValue;
      [e.message, e.hint] = [`${disabledWords(name, d)} [${e.code}]`, undefined];
      return e;
    }
    if ((reset || typeof value !== 'boolean') && oldServerRefusal(e)) return typedNeeds(); // §88.8: an old server's bare 400
    const formation = e.code === 'not_found' && /^no Formation /.test(String(e.body?.error?.message ?? '')); // the Formation's 404, not the variable's
    const words = refusalWords(e.code, { name, fname, ref, stationId, field: e.details?.field, seatId: seat.seatId, formation, varType: e.details?.varType ?? null });
    if (words) [e.message, e.hint] = [`${words[0]} [${e.code}]`, words[1]];
    else if (wordsOf(HINTS, e.code) && !e.hint) e.hint = wordsOf(HINTS, e.code);
    return e;
  };
  let res;
  try {
    res = await press(mc, 'setFormationVariable', bodyOf(value));
  } catch (e) {
    // §88.8 (83.13 item 5): by id with no detail, a guess Mission Control says is the wrong type is retried once as its type
    const varType = e instanceof McError && e.code === 'bad_request' && e.details?.field === 'value' ? e.details?.varType : null;
    if (reset || before || !varType || varType === type) throw refused(e);
    const t = typedValue(word, varType);
    if (t.misfit) throw usage(t.misfit, SET_USAGE);
    value = t.value;
    try { res = await press(mc, 'setFormationVariable', bodyOf(value)); } catch (e2) { throw refused(e2); }
  }
  if (args.json) { console.log(JSON.stringify(res)); return 0; }
  const to = res?.variable && Object.hasOwn(res.variable, 'value') ? res.variable.value : value;
  console.log(setLine(name, before?.value, to, res?.released, { reset }));
  return 0;
}
const runSet = (args) => runChange(args, { reset: false });
const runReset = (args) => runChange(args, { reset: true });

/** The flags `orbit formation var set` takes, and those that take a word after them. */
const SET_FLAGS = new Set(['--note', '--json', '--station', '--help', '-h', '--no-json']);
const FLAG_WORDS = new Set(['--note', '--station']);
/**
 * §88.8: `set`'s argv with its value position kept a value: after the Formation and the name, the next word that isn't one of
 * set's flags is the value, even with a leading `-` (`-1`); `--` ends the flags. → { argv, value } with the value taken out (a
 * placeholder holds its place), or null when there is none. Pure.
 */
export function valueSlot(argv) {
  let pos = 0;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') return null; // parseArgs takes every word after it as given
    if (FLAG_WORDS.has(a)) { i++; continue; }
    if (SET_FLAGS.has(a) || /^--(note|station)=/.test(a)) continue;
    if (pos === 4) return { at: i, value: a }; // var set <formation> <name> <value>
    if (!a.startsWith('-') || a === '-' || a === '') pos++;
    else if (pos < 4) continue; // another flag before the value: parseArgs judges it
  }
  return null;
}
const VALUE_HOLDER = '\u0000value';

export async function run(argv) {
  // §88.8: `set`'s value position is a value even with a leading `-` (`-1`): it is held out of parseArgs, then put back
  const slot = argv[0] === 'var' && argv[1] === 'set' ? valueSlot(argv) : null;
  const args = parseArgs(slot ? argv.map((a, i) => (i === slot.at ? VALUE_HOLDER : a)) : argv, { booleans: ['json', 'help'], aliases: { h: 'help' } });
  if (slot) args._ = args._.map((a) => (a === VALUE_HOLDER ? slot.value : a));
  const [group, verb, ...rest] = args._;
  if (args.help || !group) {
    console.log(`${USAGE}\n  a Formation's variables (Mission Control 0.24.0): get prints each one, its value (a typed one with its type and default,\n  Mission Control 0.24.5), who set it, from where and when, its note, its time limit and the runs parked on it; set gives one a\n  value (on|off, a number or text, by its type; --note, at most ${NOTE_MAX} characters: why) and releases the runs it lets go on;\n  reset puts one back to its default (Mission Control 0.24.5)`);
    return args.help ? 0 : 2;
  }
  if (group !== 'var') throw usage(`orbit formation ${group}: unknown; orbit formation var get, set or reset`);
  const sub = { ...args, _: rest };
  if (verb === 'get') return runGet(sub);
  if (verb === 'set') return runSet(sub);
  if (verb === 'reset') return runReset(sub);
  throw usage(`orbit formation var ${verb ?? ''}: get, set or reset`.replace(/ :/, ':'));
}
