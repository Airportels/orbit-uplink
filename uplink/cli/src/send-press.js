// One press of `orbit send` makes one task (CONTRACT §104.11; R66-U2B). The id of a send is made before its first request and kept in
// $ORBIT_HOME/sends/ until that send has an answer: a file of its own for each different send, named by the sha256 of what is sent (title,
// brief, Orbiter, repo, the bundle's tip: all of the input but `session` and `press`), 0600, holding { press, at } and nothing else.
// So the same command typed again after an answer was lost (or after the first was stopped) asks for that send before it sends; two
// sends that were both answered share nothing and make two tasks, as ever. A file older than KEPT_MS is no press any more (Mission
// Control keeps one for 7 days). Whatever can't be read or written here costs only this: the send goes as one that has no file.
import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { orbitHome } from './store.js';
import { writeJsonAtomic, readJsonSoft } from './usage.js';

export const KEPT_MS = 24 * 60 * 60 * 1000;
const PRESS_RE = /^[a-z0-9-]{16,64}$/;
const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
const dir = () => join(orbitHome(), 'sends');

/**
 * The press of this very send → { press, again: a send before this one had no answer, done(): it has one now, fresh(): another id,
 * hold(): still no answer → true when its id is in its file, so that the same command finds it }. The same command in two terminals
 * shares the file: done() takes away its own id alone, and hold() puts back one that the other took away.
 */
export function pressOf(body, tip = null, now = Date.now()) {
  const path = join(dir(), `${createHash('sha256').update(JSON.stringify([sorted(body), tip])).digest('hex')}.json`);
  const had = readJsonSoft(path);
  const again = typeof had?.press === 'string' && PRESS_RE.test(had.press) && Number.isFinite(had.at) && Math.abs(now - had.at) < KEPT_MS; // a clock set back is no other send
  const keep = (press) => {
    try {
      mkdirSync(dir(), { recursive: true, mode: 0o700 });
      chmodSync(dir(), 0o700);
      writeJsonAtomic(path, { press, at: now }); // before the clearing: a file that another send takes away meanwhile must not cost this one
    } catch { return false; /* not kept: a repeat of the command is a send of its own, as before 0.25.0 */ }
    try {
      for (const f of readdirSync(dir())) try { if (now - statSync(join(dir(), f)).mtimeMs > KEPT_MS) rmSync(join(dir(), f), { force: true }); } catch { /* not ours to clear: the others still go */ }
    } catch { /* they stay */ }
    return true;
  };
  const one = { press: again ? had.press : randomUUID(), again };
  if (!again) keep(one.press);
  one.done = () => { try { if (readJsonSoft(path)?.press === one.press) rmSync(path, { force: true }); } catch { /* it ages out */ } };
  one.hold = () => readJsonSoft(path)?.press === one.press || keep(one.press);
  one.fresh = () => { one.press = randomUUID(); one.again = false; keep(one.press); };
  return one;
}
