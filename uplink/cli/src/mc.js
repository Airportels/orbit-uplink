// The Mission Control HTTP client (CONTRACT §5): POST {base}/{function} with JSON, JSON back, errors as { error: { code, message } }.
// Seat calls carry `Authorization: Bearer <seatKey>`; person calls carry a Firebase ID token. The base URL comes from
// ORBIT_MC_URL, else config.json's mcUrl. Nothing here logs a header.
// §52.3, §52.7 (Uplink 0.15.0): every call in §52.3's list sends `session` (src/session.js), and each answer's `session` rewrites the
// cache. A cached id Mission Control doesn't know (404 with the resolver's body) drops the cache and the call is sent once more as
// the default. V179 (t-0466): when that retry gets the resolver's 404 too, the Claude session's record names another of the person's
// seats (a re-enrolled device, a resumed session): the call goes once more as a plain terminal (claudeSessionId null), the cache is
// marked so later calls go plain at once, and §52.7's line is printed once; groundSession's ops get it as their error instead. At
// most three calls, never a loop. listTasks answers { tasks, session } with `session` and a bare array without (t-0416's pin): the
// callers always get the array.
// §68.9 (Uplink 0.24.0, R66-A4a review): serverNow() is Mission Control's clock: the Date of its last answer (to the second), moved on by
// this device's clock since; this device's clock while no answer had one. A cut by updatedAt (Mission Control's stamp) is reckoned with it.
import { McError, OrbitError } from './errors.js';
import { readConfig, readSeat, isGroundSeat } from './store.js';
import { SESSION_CALLS, PERSON_SESSION_CALLS, sessionIn, applySessionOut, dropBinding, writeBinding, OTHER_SEAT_LINE } from './session.js';

/** The Console's address (Firebase Hosting), as orbitctl's consoleOrigin: ORBIT_CONSOLE_URL names another (a test, a staging station). */
export const consoleOrigin = () => String(process.env.ORBIT_CONSOLE_URL || 'https://airportels-orbit.web.app').replace(/\/+$/, '');
/** A task's page in the Console (t-15469). */
export const consoleTaskUrl = (taskId) => `${consoleOrigin()}/tasks/${taskId}`;

/** §68.9: Mission Control's clock as last read ({ ms, at }), or null; see serverNow. */
let serverClock = null;
/** §68.9: Mission Control's now in ms (the Date of its last answer, plus the time this device's clock has run since), else Date.now(). */
export const serverNow = () => (serverClock ? serverClock.ms + (Date.now() - serverClock.at) : Date.now());

export function mcBaseUrl(config = readConfig()) {
  const u = process.env.ORBIT_MC_URL || config.mcUrl;
  if (!u) {
    throw new OrbitError('no Mission Control URL', {
      code: 'no_mc_url',
      hint: 'run `orbit setup` (or copy setup/orbit-config.json to $ORBIT_HOME/config.json)',
    });
  }
  return u.replace(/\/+$/, '');
}

/**
 * The test-only misroute retry (rulings on S30 MC, 5; S30-4b item 5). Mission Control's functions emulator, in its sequential mode,
 * can answer a call with the previous target's answer, `200 {"status":"acknowledged"}` (a Firestore trigger's), and the function
 * called never runs. No Mission Control function answers that body. Only when the test helpers set ORBIT_TEST_MISROUTE_RETRY=1
 * (test/helpers.mjs baseEnv, for the CLI processes the tests spawn) is such an answer sent again, 5 times at most, as
 * test/fetch-function.mjs does for the tests' own calls. It is never on by default: a real Mission Control is called once.
 */
export const MISROUTED = '{"status":"acknowledged"}';
const MISROUTE_RETRIES = 5;
const misrouteRetry = () => process.env.ORBIT_TEST_MISROUTE_RETRY === '1';

/**
 * §75.4, §75.5 (Mission Control 0.22.1, Uplink 0.21.18): Mission Control counts each caller's calls per hour, and at a hard level it
 * answers a read call 429 `too_many_calls` (details { fn, count, level, scope: "fn" | "total", retryAt, retryAfterSec }, and a
 * Retry-After header). Uplink says so in one line and stops: exit 1; a typed command
 * waits a short wait out first, once (waitOnce below). Any other 429 (too_many_waiting, wake_too_soon,
 * tracker_too_soon) stays an McError as before, with the message as it came.
 */
export const OVERUSE_CODE = 'too_many_calls';
export const isOverUse = (e) => e instanceof McError && e.status === 429 && e.code === OVERUSE_CODE;
const whole = (v) => (typeof v === 'number' ? (Number.isSafeInteger(v) && v >= 0 ? v : null) : typeof v === 'string' && /^\d{1,9}$/.test(v.trim()) ? Number(v.trim()) : null);
/**
 * §75.5's line, from the refusal's details (the seconds from details.retryAfterSec, else the Retry-After header). "Or its person": a
 * call made with the person's token counts against the person, across their devices and the Console. For scope "total" (the
 * caller's every call this hour) details.fn is only the call that crossed the line, so the line reads "<count> calls this hour in
 * all" and names no function. Without the prefix: the CLI prints it as `orbit: <line>`.
 */
export function overUseLine(details, retryAfter = null) {
  const d = details && typeof details === 'object' ? details : {};
  const n = whole(d.retryAfterSec) ?? whole(retryAfter);
  const count = whole(d.count);
  const level = whole(d.level);
  const fn = typeof d.fn === 'string' && /^[A-Za-z][A-Za-z0-9]*$/.test(d.fn) ? d.fn : null;
  const wait = n !== null ? `wait ${Math.max(1, n)} s` : 'wait until the hour ends';
  const what = count === null ? 'too many calls this hour' : d.scope === 'total' || !fn ? `${count} calls this hour in all` : `${count} \`${fn}\` calls this hour`;
  return `Mission Control asks this device (or its person) to ${wait}: ${what}${level !== null ? ` (the limit is ${level})` : ''}. Run one \`orbit inbox\` per ring; \`orbit watch\` wakes this session.`;
}
let overUseStop = null;
/**
 * What a `too_many_calls` refusal does in this process. bin/orbit.js sets it for every command: the line on stderr and exit 1, at
 * the call, so no command's own catch (a section the inbox leaves out, a hook's fallback) can turn it into a partial answer or a
 * retry. Without it (a module a test imports) the McError is thrown, its message the line.
 */
export function onOverUse(fn) { overUseStop = typeof fn === 'function' ? fn : null; }

/** §75.5 (R66-U2B): the longest wait that a command waits out by itself, in seconds; a longer one (the rest of the hour) stops it as before. */
export const WAIT_MAX_S = 60;
let oneWait = null; // { say, until: null | Promise, over } while this process may wait
/** bin/orbit.js: the command was typed, so one `too_many_calls` that asks for WAIT_MAX_S at most is waited out, said in one line, and its call asked once more. null: never (hooks, the status line, orbit watch). */
export function waitOnce(say) { oneWait = typeof say === 'function' ? { say, until: null, over: false } : null; }
/** → true when the refused call may be asked once more: after the process's one wait, which calls refused side by side share. */
async function waitedOut(e, header) {
  const n = whole(e.details?.retryAfterSec) ?? whole(header);
  if (!oneWait || oneWait.over || n === null || n > WAIT_MAX_S) return false;
  const w = oneWait;
  if (!w.until) {
    w.say(`Mission Control asks to wait ${Math.max(1, n)} s: waiting, then asking once more`);
    w.until = new Promise((r) => setTimeout(r, Math.max(1, n) * 1000 + 200)).then(() => { w.over = true; });
  }
  await w.until;
  return true;
}

/** The resolver's 404 (§52.3 step 1: an identity that isn't the seat's, one body for unknown and foreign), not a task's 404. */
export const UNKNOWN_IDENTITY = 'no such session identity on this seat';
export const isUnknownIdentity = (e) => e instanceof McError && e.status === 404 && e.code === 'not_found' && typeof e.body?.error?.message === 'string' && e.body.error.message.startsWith(UNKNOWN_IDENTITY);

/**
 * §90.6 (Uplink 0.22.4, t-10255): a call's 404 for the task it names, with Mission Control's own code `not_found`: a task that isn't
 * there, or one this seat may not read (90.1, one body for both). Not `http_404` (a missing function, a proxy's page) and not the
 * resolver's 404 (isUnknownIdentity): those keep their words.
 */
export const isTaskNotFound = (e) => e instanceof McError && e.status === 404 && e.code === 'not_found' && !isUnknownIdentity(e);
/** §90.6: `orbit pull`'s second sentence, said on every such 404, since it can't tell a run's result from a crewmate's task. */
export const RUN_RESULT_LINE = "If it's a Formation run's result, open the run in the Console.";
/**
 * §90.6: `orbit pull`, `orbit close` and `orbit send --resume` on a task's 404 (isTaskNotFound), in its words; `also` is pull's
 * RUN_RESULT_LINE. The exit code is the refusal's own (pull's getTask sets 2), so no command's code moves. → an OrbitError, or `e`
 * itself when it isn't that 404.
 */
export function noTaskError(e, taskId, { also = null } = {}) {
  if (!isTaskNotFound(e)) return e;
  return new OrbitError(`There's no task ${taskId} you can open: it isn't there, or it isn't yours.${also ? ` ${also}` : ''} [not_found]`, { code: 'not_found', exitCode: e.exitCode });
}

/**
 * The SessionIn to send with `fn`, or null for none. A seat call from a seat that isn't a ground seat sends none (Mission Control
 * ignores it there). A person call sends one only when this device holds a ground seat in the call's station: the identity must be
 * one of the person's own ground seats (§52.3), and a person with none would get the resolver's 404. And only for a Claude session
 * (t-0466, V179): with none to name (a plain terminal, or one marked plain) Mission Control can't tell a person's two ground seats
 * apart (400 bad_request, as on a re-enrolled device), so the call goes without `session`, as in 0.14.0.
 */
function sessionFor(fn, body, { seatKind, session } = {}) {
  if (session === false || !SESSION_CALLS.includes(fn) || (body && body.session !== undefined)) return null;
  if (seatKind !== undefined && seatKind !== 'ground') return null;
  if (PERSON_SESSION_CALLS.includes(fn)) {
    let seat = null;
    try { seat = readSeat(); } catch { seat = null; }
    if (!isGroundSeat(seat)) return null; // t-0804: the one test of a ground seat (store.js)
    if (body?.stationId && seat.stationId && body.stationId !== seat.stationId) return null;
    const s = sessionIn();
    return s.claudeSessionId ? s : null;
  }
  return sessionIn();
}

const printed = new Set();
/** A line printed once per process (stderr, so --json stays clean). */
function sayOnce(line) {
  if (!line || printed.has(line)) return;
  printed.add(line);
  process.stderr.write(`${line}\n`);
}
/** An answer's `session` → the cache, and its notice or warning printed once per process. */
function took(fn, answer) {
  if (!answer || typeof answer !== 'object' || Array.isArray(answer) || !answer.session) return answer;
  sayOnce(applySessionOut(answer.session));
  return fn === 'listTasks' && Array.isArray(answer.tasks) ? answer.tasks : answer;
}

/** V179: groundSession's ops can't run as a plain terminal for a Claude session: their error is §52.7's line (exit 1). */
export const otherSeatError = () => new OrbitError(OTHER_SEAT_LINE, { code: 'session_other_seat', exitCode: 1 });

export async function mcCall(fn, body, opts = {}) {
  const s = sessionFor(fn, body, opts);
  if (!s) return rawCall(fn, body, opts);
  const csid = s.claudeSessionId;
  try {
    return took(fn, await rawCall(fn, { ...body, session: s }, opts));
  } catch (e) {
    if (!csid || !isUnknownIdentity(e)) throw e;
    if (s.id) {
      dropBinding(csid); // Mission Control doesn't know it (retired and gone, a re-enrolled device, another station)
      try {
        return took(fn, await rawCall(fn, { ...body, session: { ...s, id: null } }, opts)); // once, as the default
      } catch (e2) {
        if (!isUnknownIdentity(e2)) throw e2;
      }
    }
    // V179: the Claude session's record is another seat's: a plain terminal from now on, said once
    writeBinding(csid, { plain: true });
    if (fn === 'groundSession') throw otherSeatError();
    sayOnce(OTHER_SEAT_LINE);
    return took(fn, await rawCall(fn, { ...body, session: { claudeSessionId: null, id: null } }, opts));
  }
}

/** The codes of a call that found nobody to talk to: Mission Control never saw it. A connection that broke isn't one of them. */
const NEVER_LEFT = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT'];
/** `overUse: 'throw'`: a `too_many_calls` comes back as the McError, for a caller that has more to say than the line (a send whose answer was lost). */
async function rawCall(fn, body, { token, baseUrl, timeoutMs = 15000, overUse = 'stop' } = {}) {
  const base = baseUrl ?? mcBaseUrl();
  const headers = { 'content-type': 'application/json', accept: 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  let res;
  let text;
  let waited = false; // R66-U2B
  for (let i = 0; ; i++) {
    try {
      res = await fetch(`${base}/${fn}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body ?? {}),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      const why = e.name === 'TimeoutError' ? `no answer within ${timeoutMs} ms` : e.cause?.code ?? e.message;
      const err = new McError(0, 'unreachable', `Mission Control unreachable at ${base} (${why})`);
      if (e.name === 'TimeoutError') err.timedOut = true; // §74.4.2: the call passed the client's limit (timeoutMs)
      err.why = why;
      if (NEVER_LEFT.includes(e.cause?.code)) err.neverLeft = true; // V1794: no connection was made, so nothing was asked
      throw err;
    }
    try {
      text = await res.text();
    } catch (e) { // t-2910 (t-2896 NIT-2): the limit can pass while the body streams: the same refusal, still a timeout
      const why = e.name === 'TimeoutError' ? `no answer within ${timeoutMs} ms` : e.cause?.code ?? e.message;
      const err = new McError(0, 'unreachable', `Mission Control unreachable at ${base} (${why})`);
      if (e.name === 'TimeoutError') err.timedOut = true;
      err.why = why;
      throw err;
    }
    if (res.status === 429 && !waited && oneWait) { // §75.5 (R66-U2B): a short wait of a typed command
      let body = null;
      try { body = JSON.parse(text); } catch { /* not JSON: no wait of Mission Control's */ }
      const e = new McError(429, body?.error?.code, '', body);
      if (isOverUse(e) && await waitedOut(e, res.headers.get('retry-after'))) { waited = true; continue; }
    }
    if (!(misrouteRetry() && res.status === 200 && text === MISROUTED) || i >= MISROUTE_RETRIES) break;
    process.stderr.write(`# emulator misroute: ${fn} got the tick trigger's answer; sent again\n`);
    await new Promise((r) => setTimeout(r, 25));
  }
  const date = Date.parse(res.headers.get('date') ?? ''); // §68.9: Mission Control's clock (serverNow)
  if (Number.isFinite(date)) serverClock = { ms: date, at: Date.now() };
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!res.ok) {
    const err = json?.error ?? {};
    const msg = err.message ?? (text ? text.slice(0, 200) : res.statusText);
    const e = new McError(res.status, err.code, `${fn}: ${msg}${err.code ? ` [${err.code}]` : ''} (HTTP ${res.status})`, json ?? text); // the code is in the message: hints and greps match it
    if (isOverUse(e)) { // §75.5: the one line, and a stop
      e.message = overUseLine(e.details, res.headers.get('retry-after'));
      if (overUseStop && overUse !== 'throw') overUseStop(e);
    }
    throw e;
  }
  // Firebase callables wrap in { result }; plain onRequest functions don't. Accept both.
  return json && typeof json === 'object' && 'result' in json && Object.keys(json).length === 1 ? json.result : json;
}

/** A client bound to one seat key. */
export function seatClient(seat, opts = {}) {
  if (!seat?.seatKey) throw new OrbitError('seat.json has no key', { code: 'not_enrolled', hint: 'run: orbit seat add --ground' });
  return {
    seatId: seat.seatId,
    call: (fn, body, o = {}) => mcCall(fn, body, { token: seat.seatKey, seatKind: isGroundSeat(seat) ? 'ground' : String(seat.kind), ...opts, ...o }),
  };
}

/** A client bound to a person's ID token (refreshed by the caller, see auth.js). */
export function personClient(idToken, opts = {}) {
  return { call: (fn, body, o = {}) => mcCall(fn, body, { token: idToken, ...opts, ...o }) };
}
