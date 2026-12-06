// §57.4 (Uplink 0.19.0): this computer's Claude plan usage, the two meters (the 5-hour window and the week), as figures 0–1 with
// their reset times, the shape of §26.1's heartbeat.usage. Pure where it can be; the files are in Orbit's own folder (store.js'
// orbitHome), each written whole and atomically (a temporary file renamed over it), 0600:
// - usage.json        the saved figures: { usage: { weeklyUtilization?, fiveHourUtilization?, weeklyResetsAt?, fiveHourResetsAt? },
//                     measuredAt, source: "statusline" | "session" }. Written by `orbit statusline` on every input that carries a meter
//                     and by `orbit usage` with flags; read by the line (when its input has none) and by `orbit usage`.
// - usage-send.json   the device's last-send mark, shared by every session on it: { at, usage, source, result?, finishedAt?,
//                     mcOldUntil? }. `at` and `usage` are claimed (claimSend) before the sender starts; the sender adds `result`
//                     ("sent", "failed" or "mc_too_old") and `finishedAt`, and a Mission Control that answers postGroundUsage with a
//                     404 (older than 0.19.0) sets `mcOldUntil`, an hour on, before which nothing is sent.
// - usage-send.lock   held only while a claim reads and writes the mark (lockfile.js: an exclusive create), so ten runs in one
//                     second start one send. A lock older than LOCK_STALE_MS is a crashed claim's and is taken over by a rename, so
//                     only one run takes it.
// Nothing here calls the network.
import { existsSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { ensureHome, orbitHome } from './store.js';
import { takeLockFile, LOCK_STALE_MS } from './lockfile.js';

/** §57.4: a figure moved by this much or more since the last send (with SEND_MIN_GAP_MS passed) makes a send due. */
export const SEND_MOVE = 0.01;
/** §57.4: the least time between two sends when something moved. */
export const SEND_MIN_GAP_MS = 60_000;
/** §57.4: with nothing moved, a send is due this long after the last. */
export const SEND_IDLE_MS = 30 * 60_000;
/** §57.4 (V259): a Mission Control that answered postGroundUsage with a 404 is left alone this long. */
export const MC_OLD_MS = 60 * 60_000;
/** A claim lock older than this is a crashed claim's (lockfile.js). */
export { LOCK_STALE_MS };
/** §57.4 step 2 (t-0777): a reset time further ahead than this (milliseconds sent as seconds, say) isn't kept; the figure stays. */
export const RESET_MAX_AHEAD_MS = 8 * 24 * 3600_000;
/** A temporary file in Orbit's folder older than this is a killed run's, and is swept. */
export const TMP_STALE_MS = 3600_000;
/** t-0777: a mark less than this far ahead of a run's clock is another run's claim (10 runs in a second read their clocks before
 *  they get the lock), not a future-dated mark. */
export const FUTURE_SLACK_MS = 5_000;

const FIGURES = Object.freeze(['weeklyUtilization', 'fiveHourUtilization']);
const RESETS = Object.freeze(['weeklyResetsAt', 'fiveHourResetsAt']);
export const USAGE_KEYS = Object.freeze([...FIGURES, ...RESETS]);
/** Claude Code's two windows → the figure and reset keys they fill. */
const WINDOWS = Object.freeze([
  { window: 'five_hour', figure: 'fiveHourUtilization', reset: 'fiveHourResetsAt' },
  { window: 'seven_day', figure: 'weeklyUtilization', reset: 'weeklyResetsAt' },
]);

/** Unix seconds → ISO 8601 UTC without milliseconds (2026-12-04T08:00:00Z), or null. */
export function isoFromSeconds(s) {
  if (typeof s !== 'number' || !Number.isFinite(s)) return null;
  const d = new Date(s * 1000);
  return Number.isFinite(d.getTime()) ? d.toISOString().replace(/\.\d{3}Z$/, 'Z') : null;
}

/**
 * §57.4 step 2: the figures in Claude Code's status-line input (`json`, parsed). `rate_limits.five_hour` and `.seven_day`:
 * `used_percentage / 100` is the figure, and `resets_at` (Unix seconds) its reset time in ISO 8601 UTC. A window is dropped when it's
 * absent, its percent isn't a number from 0 to 100, or its reset time has passed by `nowMs`; a window without a reset time keeps its
 * figure, as does one whose reset is more than RESET_MAX_AHEAD_MS (8 days) ahead, with no reset time. The figure is rounded to 4
 * decimals. → { weeklyUtilization?, fiveHourUtilization?, weeklyResetsAt?, fiveHourResetsAt? }, or null when no window is left (no
 * `rate_limits`, a plan without them, or before the session's first answer).
 */
export function figuresFromStatusline(json, nowMs = Date.now()) {
  const rl = json && typeof json === 'object' ? json.rate_limits : undefined;
  if (!rl || typeof rl !== 'object' || Array.isArray(rl)) return null;
  const out = {};
  for (const w of WINDOWS) {
    const win = rl[w.window];
    if (!win || typeof win !== 'object') continue;
    const pct = win.used_percentage;
    if (typeof pct !== 'number' || !Number.isFinite(pct) || pct < 0 || pct > 100) continue;
    let reset = null;
    if (win.resets_at !== undefined && win.resets_at !== null) {
      if (typeof win.resets_at !== 'number' || !Number.isFinite(win.resets_at)) continue;
      if (win.resets_at * 1000 <= nowMs) continue; // its window has ended: the figure is the old window's
      if (win.resets_at * 1000 - nowMs <= RESET_MAX_AHEAD_MS) reset = isoFromSeconds(win.resets_at); // else no reset time, the figure kept
    }
    out[w.figure] = Math.round(pct * 100) / 10_000; // used_percentage / 100, to 4 decimals (41.2 → 0.412, not 0.41200000000000003)
    if (reset) out[w.reset] = reset;
  }
  return Object.keys(out).length ? out : null;
}

/** A usage object with its passed windows dropped (a figure whose reset time is at or before `nowMs`), or null when nothing is left. */
export function currentUsage(usage, nowMs = Date.now()) {
  if (!usage || typeof usage !== 'object') return null;
  const out = {};
  for (const w of WINDOWS) {
    const fig = usage[w.figure];
    const reset = usage[w.reset];
    if (typeof reset === 'string' && Number.isFinite(Date.parse(reset)) && Date.parse(reset) <= nowMs) continue;
    if (typeof fig === 'number' && Number.isFinite(fig)) out[w.figure] = fig;
    if (typeof reset === 'string' && (typeof fig === 'number')) out[w.reset] = reset;
  }
  return Object.keys(out).length ? out : null;
}

const toMs = (t) => (typeof t === 'number' ? t : typeof t === 'string' ? Date.parse(t) : NaN);

/** Did anything move from `a` to `b`: a figure by SEND_MOVE or more (a window that came or went counts), or a reset time? */
export function moved(a = {}, b = {}) {
  for (const k of FIGURES) {
    const x = a?.[k], y = b?.[k];
    const hx = typeof x === 'number', hy = typeof y === 'number';
    if (hx !== hy) return true;
    if (hx && Math.abs(x - y) >= SEND_MOVE - 1e-9) return true; // 0.41 - 0.40 is 0.00999…: a move of one point counts
  }
  for (const k of RESETS) if ((a?.[k] ?? null) !== (b?.[k] ?? null)) return true;
  return false;
}

/**
 * §57.4's rule, pure. `lastSent` is the mark ({ at: ISO or ms, usage }) or null; `next` the figures to send. Due: nothing sent yet;
 * or something moved (a figure by 0.01 or more, or a reset time) and SEND_MIN_GAP_MS (60 s) have passed since the last send; or,
 * with nothing moved, SEND_IDLE_MS (30 minutes) have. A mark dated in the future (a clock that was wrong) is due: the claim then
 * rewrites it, so a wrong clock never stops the sends.
 */
export function dueToSend(lastSent, next, nowMs = Date.now()) {
  if (!next) return false;
  if (!lastSent || !Number.isFinite(toMs(lastSent.at))) return true;
  const since = nowMs - toMs(lastSent.at);
  if (since < -FUTURE_SLACK_MS) return true; // dated in the future (a clock set back, a bad file): due, and the claim rewrites it
  if (since < 0) return false; // a few seconds ahead: another run's claim, made after this run read its clock
  if (moved(lastSent.usage, next)) return since >= SEND_MIN_GAP_MS;
  return since >= SEND_IDLE_MS;
}

// ── the files ──
export const usagePaths = {
  saved: () => join(orbitHome(), 'usage.json'),
  mark: () => join(orbitHome(), 'usage-send.json'),
  lock: () => join(orbitHome(), 'usage-send.lock'),
};

/** Write `value` as JSON to `p`, whole and atomically (a temporary file in the same folder, renamed over it), 0600. */
export function writeJsonAtomic(p, value) {
  ensureHome();
  const tmp = `${p}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  try { chmodSync(tmp, 0o600); } catch { /* win32 */ }
  renameSync(tmp, p);
  return p;
}

/** A JSON file's value, or null when it is missing or not JSON (never trusted, never thrown). */
export function readJsonSoft(p) {
  try {
    if (!existsSync(p)) return null;
    const v = JSON.parse(readFileSync(p, 'utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

/** The saved figures: { usage, measuredAt, source }, or null. */
export function readSaved() {
  const v = readJsonSoft(usagePaths.saved());
  if (!v || !v.usage || typeof v.usage !== 'object') return null;
  return v;
}

/** Save `usage` as measured now by `source` ("statusline" | "session"). */
export function saveFigures(usage, source, nowMs = Date.now()) {
  return writeJsonAtomic(usagePaths.saved(), { usage, measuredAt: new Date(nowMs).toISOString(), source });
}

/** The last-send mark, or null. */
export function readMark() {
  return readJsonSoft(usagePaths.mark());
}

/** Merge `patch` into the mark (read, merge, write atomically). Used by the sender for its result; never throws. */
export function updateMark(patch) {
  try {
    const cur = readMark() ?? {};
    writeJsonAtomic(usagePaths.mark(), { ...cur, ...patch });
    return true;
  } catch {
    return false;
  }
}

/**
 * Is a Mission Control that answered 404 still being left alone at `nowMs`? Only within the hour: a remembered 404 dated more than
 * MC_OLD_MS ahead (a clock that was wrong) is none.
 */
export function mcTooOld(mark, nowMs = Date.now()) {
  if (!mark || typeof mark.mcOldUntil !== 'string') return false;
  const until = Date.parse(mark.mcOldUntil);
  return Number.isFinite(until) && until > nowMs && until - nowMs <= MC_OLD_MS;
}

/** Orbit's own temporary names in its folder: `<file>.json.<pid>.tmp` (store.js, session.js, the plugin) and `<file>.json.<pid>.<random>.tmp` (writeJsonAtomic). */
const ORBIT_TMP = /^[a-z][a-z0-9-]*\.json\.\d+(\.[a-z0-9]{1,8})?\.tmp$/;
/** t-0811: a lock a takeover renamed aside (lockfile.js, the plugin's hooks/lock.mjs), left by a kill before its unlink. */
const ORBIT_STALE_LOCK = /^[a-z][a-z0-9-]*\.lock\.stale-\d+-[0-9a-f]+$/;
/**
 * Sweep the temporary files a killed run left in Orbit's folder (only Orbit's own names, ORBIT_TMP: t-0804), and the locks a killed
 * takeover left renamed aside (`<lock>.stale-<pid>-<hex>`: t-0811), once they are over TMP_STALE_MS old. Never throws.
 */
export function sweepTmp(nowMs = Date.now()) {
  try {
    const home = orbitHome();
    for (const f of readdirSync(home)) {
      if (!ORBIT_TMP.test(f) && !ORBIT_STALE_LOCK.test(f)) continue;
      const p = join(home, f);
      try { const st = statSync(p); if (st.isFile() && nowMs - st.mtimeMs > TMP_STALE_MS) unlinkSync(p); } catch { /* gone */ }
    }
  } catch { /* no folder */ }
}

/**
 * §57.4: claim a send of `next` for this device. Under the lock: read the mark; when a 404 is still remembered, or no send is due
 * (dueToSend), nothing changes and the answer is false; otherwise the mark becomes { at: now, usage: next, source } (the claim) and
 * the answer is true, and only that caller starts the sender. A held lock (another run claiming at this moment) is false. Never throws.
 * `onStale`: lockfile.js' test seam.
 */
export function claimSend(next, { source = 'statusline', nowMs = Date.now(), onStale } = {}) {
  let release = null;
  try {
    ensureHome();
    release = takeLockFile(usagePaths.lock(), { onStale }).release ?? null; // no wait: a held lock is another run's claim at this moment
    if (!release) return false;
    const mark = readMark();
    if (mcTooOld(mark, nowMs)) return false;
    if (!dueToSend(mark, next, nowMs)) return false;
    writeJsonAtomic(usagePaths.mark(), { at: new Date(nowMs).toISOString(), usage: next, source, ...(mark?.mcOldUntil && { mcOldUntil: mark.mcOldUntil }) });
    return true;
  } catch {
    return false;
  } finally {
    if (release) release();
  }
}

/** A figure as the line shows it: 0.235 → "24%"; none → "—". */
export const pct = (f) => (typeof f === 'number' && Number.isFinite(f) ? `${Math.round(f * 100)}%` : '—');
