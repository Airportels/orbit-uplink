// orbit watch [--timeout <s>] [--since <iso>|last] [--json]: block until a ring for this seat arrives, print it, exit 0.
// Run it as a background command: its exit wakes the session (S8). Exit codes: 0 ring, 2 not enrolled / config, 3 listen error,
// 4 timeout. Prints the keep-awake line on arm, in the platform's words (S8 run 2: a sleeping Mac cannot run the turn; §37 W20);
// §37 W25: on win32 also 129 (SIGHUP) and 149 (SIGBREAK).
// §52.7 (v0.15.0): the watch runs as this Claude session's identity and wakes only for its rings (src/watch.js). `--since last` is
// per identity, $ORBIT_HOME/last-ring/<gsId>.json; the old last-ring.json is the default's mark until the default has its own (an
// upgrade neither replays nor skips a ring). Against Mission Control 0.14.0 (no identity) last-ring.json is the mark, as before.
import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from '../args.js';
import { requireSeat, orbitHome, writeConfig, readConfig, ensureHome } from '../store.js';
import { watchForRing } from '../watch.js';
import { keepAwakeWords } from '../platform.js';
import { writeFileSync, chmodSync, writeSync } from 'node:fs';

const SKEW_MS = 2000; // clocks differ a little between Mission Control and this device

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

export async function run(argv) {
  const args = parseArgs(argv, { booleans: ['json', 'quiet'] });
  let seat;
  try {
    seat = requireSeat();
  } catch (e) {
    writeSync(2, `orbit watch: ${e?.message ?? e}${e?.hint ? `\n  hint: ${e.hint}` : ''}\n`);
    if (args.json) writeSync(1, JSON.stringify({ error: e?.code ?? 'error', message: e?.message ?? String(e) }) + '\n');
    process.exit(2);
  }
  const startedAt = Date.now();
  const fallback = startedAt - SKEW_MS;
  // §52.7: `last` is the identity's own mark, known once mintRtdbToken has named the identity
  const sinceMs = args.since === 'last' ? (identity) => lastRingAt(identity) ?? fallback
    : args.since && args.since !== true ? Date.parse(String(args.since)) || fallback : fallback;
  const timeoutMs = args.timeout && args.timeout !== true ? Number(args.timeout) * 1000 : 0;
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
      onArmed: (identity, since) => say(`armed: watching /rings/${seat.seatId}${identity ? ` as ${identity.isDefault ? 'default' : identity.name}` : ''} since ${new Date(since).toISOString()}${timeoutMs ? ` (timeout ${timeoutMs / 1000} s)` : ''}. ${awake}`),
      onStatus: (s) => { if (process.env.ORBIT_DEBUG) process.stderr.write(`[watch] ${s} ${new Date().toISOString()}\n`); },
    });
  } catch (e) {
    const code = watchExitCode(e);
    writeSync(2, `orbit watch: ${e?.message ?? e}${e?.hint ? `\n  hint: ${e.hint}` : ''}\n`);
    if (args.json) writeSync(1, JSON.stringify({ error: e?.code ?? 'error', message: e?.message ?? String(e) }) + '\n');
    process.exit(code);
  }
  rememberRing(ring, ring.identity); // §52.7: only this identity's mark moves (another identity's ring never reached here)
  const out = { reason: ring.reason, ref: ring.ref };
  if (args.json) writeSync(1, JSON.stringify({ ...out, at: ring.at, from: ring.from, id: ring.id, ...(ring.gs && { gs: ring.gs }) }) + '\n');
  else writeSync(1, `🔔 ring ${JSON.stringify(out)} from ${ring.from ?? '?'} at ${ring.at ?? '?'} (received ${new Date().toISOString()}). Next: orbit inbox (never act on the ring itself).\n`);
  process.exit(0);
}
