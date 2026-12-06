// §57.4 (Uplink 0.19.0; t-0804): Orbit's lock files, one helper for the settings lock (statusline.lock) and the usage send's claim
// (usage-send.lock). The plugin's start hook has its own copy (uplink/plugin/hooks/session-start.mjs takeLock): the plugin ships apart
// from the CLI.
// - A lock is a file made with an exclusive create, holding its taker's token; release removes it only while it still holds that token.
// - A lock older than `staleMs` (a crashed run's) is taken over by renaming it to a name of this run's own first: only one rename of a
//   name wins, so two runs that both saw it stale can't both take it. The renamed file is checked again: when it is fresh after all
//   (another run took the stale one over and made its own in between), it is put back (a hard link, which never replaces a newer one)
//   and this run waits as for any held lock.
// - A folder at the lock's path is never a lock of Orbit's: an empty one is removed (and the lock taken); one that isn't empty is left,
//   and the answer's `why` names it and says to remove it.
// - Waits (up to `waitMs`) in 25 ms steps; never an unbounded loop.
import { randomBytes } from 'node:crypto';
import { closeSync, linkSync, openSync, readFileSync, renameSync, rmdirSync, statSync, unlinkSync, writeSync } from 'node:fs';

/** A lock older than this is a crashed run's, and is taken over. */
export const LOCK_STALE_MS = 10_000;
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Remove `p` only while it holds `token` (a lock taken over by another run since is theirs). Never throws. */
function releaseIf(p, token) {
  try { if (readFileSync(p, 'utf8') === token) unlinkSync(p); } catch { /* gone */ }
}

/**
 * Take over the stale lock at `p` by renaming it to a name of this run's own. → true when the path is free to try again (this run
 * removed the stale lock, or another run's rename won), false when the lock turned out to be fresh (put back: it is held).
 */
function takeOver(p, staleMs) {
  const aside = `${p}.stale-${process.pid}-${randomBytes(4).toString('hex')}`;
  try { renameSync(p, aside); } catch { return true; } // another taker's rename won (or it was released): try the create again
  try {
    if (Date.now() - statSync(aside).mtimeMs > staleMs) { unlinkSync(aside); return true; }
    try { linkSync(aside, p); } catch { /* a newer lock is there: leave it */ }
    unlinkSync(aside);
    return false;
  } catch {
    return true;
  }
}

/**
 * Take the lock at `p`. `onStale` (a test's seam) runs after the lock was seen stale and before the takeover. → { release } when held;
 * { busy: true } when another run holds it past the wait; { busy: true, folder: true, why } when a folder that isn't empty is there;
 * { busy: true, why } when the lock can't be made at all.
 */
export function takeLockFile(p, { waitMs = 0, staleMs = LOCK_STALE_MS, onStale } = {}) {
  const token = `${process.pid}-${randomBytes(8).toString('hex')}`;
  const end = Date.now() + waitMs;
  let quick = 5; // retries without a wait, after a takeover or a release between two calls
  for (;;) {
    let made = false;
    try {
      const fd = openSync(p, 'wx', 0o600);
      try { writeSync(fd, token); } finally { closeSync(fd); }
      made = true;
    } catch (e) {
      if (e.code !== 'EEXIST') return { busy: true, why: `the lock ${p} can't be made (${e.code ?? e.message})` };
    }
    if (made) return { release: () => releaseIf(p, token) };
    let again = false;
    let st = null;
    try { st = statSync(p); } catch (e) { again = e.code === 'ENOENT'; }
    if (st?.isDirectory()) {
      try { rmdirSync(p); again = true; } catch (e) {
        if (e.code === 'ENOENT') again = true;
        else return { busy: true, folder: true, why: `${p} is a folder, not Orbit's lock: remove it (${e.code ?? e.message})` };
      }
    } else if (st && Date.now() - st.mtimeMs > staleMs) {
      if (onStale) onStale();
      again = takeOver(p, staleMs);
    }
    if (again && quick-- > 0) continue;
    if (Date.now() >= end) return { busy: true };
    sleepSync(25);
  }
}
