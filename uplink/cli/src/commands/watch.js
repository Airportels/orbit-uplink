// orbit watch [--timeout <s>] [--since <iso>|last] [--json]: block until a ring for this seat arrives, print it, exit 0.
// Run it as a background command: its exit wakes the session (S8). Exit codes: 0 ring, 2 not enrolled / config, 3 listen error,
// 4 timeout. Prints the keep-awake line on arm, in the platform's words (S8 run 2: a sleeping Mac cannot run the turn; §37 W20);
// §37 W25: on win32 also 129 (SIGHUP) and 149 (SIGBREAK).
// §52.7 (v0.15.0): the watch runs as this Claude session's identity and wakes only for its rings (src/watch.js). `--since last` is
// per identity, $ORBIT_HOME/last-ring/<gsId>.json; the old last-ring.json is the default's mark until the default has its own (an
// upgrade neither replays nor skips a ring). Against Mission Control 0.14.0 (no identity) last-ring.json is the mark, as before.
// §74.4.3 (Uplink 0.21.17): --timeout has a floor of WATCH_FLOOR_S (60 s): 1–59 waits 60 s and says so in one line on stderr; 0 or
// no flag waits without a limit, as before; anything else (not a whole number, below 0, the flag with no value) is a usage error,
// exit 2, before the seat is read. A watch is how a session waits for its ring (never a timer that re-reads the inbox).
// §75.6 (Uplink 0.21.18): a `progress` ring exits it like any other, and its line names `progress` (ringLine). A watch makes no read
// call (mintRtdbToken and groundSession's touch are never refused as over-use, §75.4), and an error exits it: never a loop of retries.
// §75.5 (Uplink 0.24.0, R66-A4a): when it starts (bin/orbit.js), when it is armed, and at a ring, it writes the mark "ask again"
// (src/inbox-last.js), the last two before it prints their line, so the inbox read after any of them always asks. Without --since it
// listens from this session's kept inbox read when that is earlier than its start and still holds (heldFrom): an inbox run before the
// watch's first mark may be answered short, and a report that came after the read it was answered from then rings this watch.
import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from '../args.js';
import { requireSeat, orbitHome, writeConfig, readConfig, ensureHome } from '../store.js';
import { watchForRing } from '../watch.js';
import { keepAwakeWords } from '../platform.js';
import { askAgain, heldFrom } from '../inbox-last.js';
import { writeFileSync, chmodSync, writeSync } from 'node:fs';

const SKEW_MS = 2000; // clocks differ a little between Mission Control and this device
/** §74.4.3: the least a --timeout waits, in seconds. */
export const WATCH_FLOOR_S = 60;
/**
 * The floor in force: WATCH_FLOOR_S, or ORBIT_TEST_WATCH_FLOOR_S (a whole number) when ORBIT_TEST_MODE is set (tests only, TESTING.md).
 * t-2910 (t-2896 SHOULD-1): without ORBIT_TEST_MODE the variable changes nothing, so a person's environment can't lower the floor.
 */
export const watchFloorS = (env = process.env) => (env.ORBIT_TEST_MODE && /^\d+$/.test(env.ORBIT_TEST_WATCH_FLOOR_S ?? '') ? Number(env.ORBIT_TEST_WATCH_FLOOR_S) : WATCH_FLOOR_S);

/**
 * §74.4.3: --timeout's value (`args.timeout`: undefined without the flag, true for the flag with no value, else its text) → { seconds,
 * raised } (seconds 0: no limit; raised: it was 1 to floor − 1 and waits the floor), or null when it is a usage error.
 */
export function watchTimeout(raw, floor = watchFloorS()) {
  if (raw === undefined) return { seconds: 0, raised: false };
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  if (!Number.isSafeInteger(n)) return null;
  if (n === 0) return { seconds: 0, raised: false };
  return n < floor ? { seconds: floor, raised: true } : { seconds: n, raised: false };
}

const OLD_MARK = () => join(orbitHome(), 'last-ring.json');
const GS_ID_RE = /^gs-[a-z0-9-]{1,120}$/; // an identity id is a file name here: nothing else reaches the path
/** §52.7: the mark's file for `identity` (null: Mission Control 0.14.0, the old file). */
export const markPath = (identity) => (identity && GS_ID_RE.test(identity.id) ? join(orbitHome(), 'last-ring', `${identity.id}.json`) : OLD_MARK());
const readAt = (p) => {
  if (!existsSync(p)) return null;
  try { return Date.parse(JSON.parse(readFileSync(p, 'utf8')).at) || null; } catch { return null; }
};
/** The `--since last` mark for `identity`: its own file; for the default without one yet, the old last-ring.json (once: until its own). */
export function lastRingAt(identity) {
  const own = readAt(markPath(identity));
  if (own !== null || !identity) return own;
  return identity.isDefault ? readAt(OLD_MARK()) : null;
}
function rememberRing(ring, identity) {
  try {
    ensureHome();
    const p = markPath(identity);
    if (identity) mkdirSync(join(orbitHome(), 'last-ring'), { recursive: true, mode: 0o700 });
    const { identity: _i, ...kept } = ring;
    writeFileSync(p, JSON.stringify({ ...kept, seenAt: new Date().toISOString() }) + '\n', { mode: 0o600 });
    chmodSync(p, 0o600);
  } catch { /* best effort */ }
}

/**
 * The documented exit code of a failed watch: 3 listen error · 4 timeout · 130 / 143 stopped by a signal (on win32 also 129 SIGHUP
 * and 149 SIGBREAK, §37 W25) · 2 anything else (no seat, no Firebase config, the RTDB credential or sign-in refused). OrbitError
 * carries exitCode 1 by default, so the code is chosen from `code`, never from that default.
 */
export function watchExitCode(e) {
  if (e?.code === 'stopped' && Number.isInteger(e.exitCode)) return e.exitCode;
  if (e?.code === 'timeout') return 4;
  if (e?.code === 'listen') return 3;
  return 2;
}

/**
 * The ring's line. §75.6 (Uplink 0.21.18): a `progress` ring (a task sent with --ring-progress: its Orbiter's progress report) exits
 * the watch like any ring, and its line names it, so the session reads that report once and arms the watch again.
 */
export function ringLine(ring, out = { reason: ring.reason, ref: ring.ref }, now = new Date()) {
  const progress = ring.reason === 'progress';
  return `🔔 ${progress ? 'progress ' : ''}ring ${JSON.stringify(out)} from ${ring.from ?? '?'} at ${ring.at ?? '?'} (received ${now.toISOString()}). Next: ${progress ? `orbit inbox once for ${typeof ring.ref === 'string' ? `${ring.ref}'s` : 'the task\'s'} progress report, then arm orbit watch again` : 'orbit inbox'} (never act on the ring itself).\n`;
}

export async function run(argv) {
  const args = parseArgs(argv, { booleans: ['json', 'quiet'] });
  const timeout = watchTimeout(args.timeout); // §74.4.3: a usage error before anything else
  if (!timeout) {
    writeSync(2, `orbit watch: --timeout must be a whole number of seconds: 0 (or no flag) waits without a limit, 1–${WATCH_FLOOR_S - 1} waits ${WATCH_FLOOR_S} s\n`);
    if (args.json) writeSync(1, JSON.stringify({ error: 'usage', message: '--timeout must be a whole number of seconds' }) + '\n');
    process.exit(2);
  }
  if (timeout.raised) writeSync(2, `orbit watch: --timeout ${args.timeout} is below the floor: waiting ${timeout.seconds} s\n`);
  let seat;
  try {
    seat = requireSeat();
  } catch (e) {
    writeSync(2, `orbit watch: ${e?.message ?? e}${e?.hint ? `\n  hint: ${e.hint}` : ''}\n`);
    if (args.json) writeSync(1, JSON.stringify({ error: e?.code ?? 'error', message: e?.message ?? String(e) }) + '\n');
    process.exit(2);
  }
  const startedAt = Date.now();
  // §75.5: without --since, from this session's kept inbox read too while it holds (read once the identity is known, just before the
  // listener starts), so a report after that read rings even when the inbox was answered short before this watch was armed
  const fallback = () => Math.min(startedAt, heldFrom() ?? Infinity) - SKEW_MS;
  // §52.7: `last` is the identity's own mark, known once mintRtdbToken has named the identity
  const sinceMs = args.since === 'last' ? (identity) => lastRingAt(identity) ?? fallback()
    : args.since && args.since !== true ? Date.parse(String(args.since)) || fallback() : () => fallback();
  const timeoutMs = timeout.seconds * 1000;
  const say = (m) => { if (!args.quiet) writeSync(1, m + '\n'); };
  const awake = keepAwakeWords(); // §37 W20: the platform's words (darwin's as before; win32's Settings path)

  // The Firebase SDK keeps sockets open, so every path below ends in an explicit process.exit after a synchronous write
  // (a pipe's async write could be lost on exit): 0 ring · 2 config/auth · 3 listen error · 4 timeout · 130/143 signals.
  let ring;
  try {
    ring = await watchForRing({
      seat,
      sinceMs,
      timeoutMs,
      onArmed: (identity, since) => {
        askAgain(); // §75.5: before the line
        say(`armed: watching /rings/${seat.seatId}${identity ? ` as ${identity.isDefault ? 'default' : identity.name}` : ''} since ${new Date(since).toISOString()}${timeoutMs ? ` (timeout ${timeoutMs / 1000} s)` : ''}. ${awake}`);
      },
      onStatus: (s) => { if (process.env.ORBIT_DEBUG) process.stderr.write(`[watch] ${s} ${new Date().toISOString()}\n`); },
    });
  } catch (e) {
    const code = watchExitCode(e);
    writeSync(2, `orbit watch: ${e?.message ?? e}${e?.hint ? `\n  hint: ${e.hint}` : ''}\n`);
    if (args.json) writeSync(1, JSON.stringify({ error: e?.code ?? 'error', message: e?.message ?? String(e) }) + '\n');
    process.exit(code);
  }
  rememberRing(ring, ring.identity); // §52.7: only this identity's mark moves (another identity's ring never reached here)
  askAgain(); // §75.5: before the line
  const out = { reason: ring.reason, ref: ring.ref };
  if (args.json) writeSync(1, JSON.stringify({ ...out, at: ring.at, from: ring.from, id: ring.id, ...(ring.gs && { gs: ring.gs }) }) + '\n');
  else writeSync(1, ringLine(ring, out));
  process.exit(0);
}
