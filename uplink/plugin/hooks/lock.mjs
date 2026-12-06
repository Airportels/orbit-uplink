// Orbit Uplink plugin (CONTRACT §57.4, v0.19.0; t-0804): the start hook's copy of the CLI's lock (uplink/cli/src/lockfile.js
// takeLockFile), with no wait. The plugin ships and updates apart from the CLI, so it can't import it. The start hook takes
// statusline.lock, the CLI's settings lock, to mark the notice shown, so it can't undo an `orbit statusline off` or `on` that commits
// between its read and its write.
import { closeSync, linkSync, openSync, readFileSync, renameSync, rmdirSync, statSync, unlinkSync, writeSync } from 'node:fs';
import { randomBytes } from 'node:crypto';

/** The lock is a crashed run's when older than this (the CLI's LOCK_STALE_MS), and is taken over. */
export const LOCK_STALE_MS = 10_000;
/**
 * Take the lock at `p`, with no wait: an exclusive
 * create holding a token; a stale lock is taken over by renaming it to a name of this run's own (only one rename wins; a lock that
 * turns out fresh is put back with a hard link); an empty folder at the path is removed. → a release function, or null (held, or
 * it can't be had). `onStale` is a test's seam.
 */
export function takeLock(p, { onStale } = {}) {
  const token = `${process.pid}-${randomBytes(8).toString('hex')}`;
  for (let i = 0; i < 4; i++) {
    try {
      const fd = openSync(p, 'wx', 0o600);
      try { writeSync(fd, token); } finally { closeSync(fd); }
      return () => { try { if (readFileSync(p, 'utf8') === token) unlinkSync(p); } catch {} };
    } catch (e) {
      if (e?.code !== 'EEXIST') return null;
    }
    let st;
    try { st = statSync(p); } catch (e) { if (e?.code === 'ENOENT') continue; return null; }
    if (st.isDirectory()) { try { rmdirSync(p); continue; } catch { return null; } }
    if (Date.now() - st.mtimeMs <= LOCK_STALE_MS) return null; // held: another run says it, or is changing the record
    if (onStale) onStale();
    const aside = `${p}.stale-${process.pid}-${randomBytes(4).toString('hex')}`;
    try { renameSync(p, aside); } catch { continue; } // another taker's rename won
    try {
      if (Date.now() - statSync(aside).mtimeMs <= LOCK_STALE_MS) {
        try { linkSync(aside, p); } catch {}
        unlinkSync(aside);
        return null;
      }
      unlinkSync(aside);
    } catch {}
  }
  return null;
}
