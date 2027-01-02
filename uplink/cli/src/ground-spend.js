// §69.4 (Uplink 0.21.13): a ground session's spend, through the one reader (./spend.js). Every post that goes anyway (the status line's
// postGroundUsage, orbit usage's, orbit task report / done's postReport) collects first and carries the pending counts; a 2xx clears
// exactly what it carried (spendClear), so nothing is lost and nothing is sent twice. No mark yet: the transcript's start (a ground
// session's every call is its own). Tracking off (orbit session untrack): nothing collected, nothing sent. Below Mission Control
// 0.21.13 (whoami's contract, kept an hour): nothing new is sent, and nothing is collected either (the counts would wait forever).
// R66-U3: from Mission Control 0.30.0 what goes has a name and is in spend-out.json until its answer, so a block whose answer never came goes
// again and counts once (./spend.js). postWithSpend is the one way a post with counts is sent: what its answer means for them is there.
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { orbitHome } from './store.js';
import { spendCollect, spendTake, spendEnd, spendRefused, spendSentSum, spendSendLock, spendClaudeRoot, spendRunsOn, SPEND_SESSION_RE, SPEND_NAMED_MIN } from './spend.js';
import { isUntracked, readHookSkipped, takeHookSkipped, accountPart, contractAtLeast } from './ground-task.js';
import { McError } from './errors.js';

/** The Claude session's transcript: ORBIT_TRANSCRIPT, else <CLAUDE_CONFIG_DIR, else ~/.claude>/projects/<dir>/<sid>.jsonl. Or null. */
export function transcriptOf(sid, env = process.env) {
  if (env.ORBIT_TRANSCRIPT) return env.ORBIT_TRANSCRIPT;
  if (typeof sid !== 'string' || !SPEND_SESSION_RE.test(sid)) return null;
  const root = join(spendClaudeRoot(env), 'projects');
  try {
    for (const d of readdirSync(root)) {
      const p = join(root, d, `${sid}.jsonl`);
      if (existsSync(p)) return p;
    }
  } catch { /* none */ }
  return null;
}

/**
 * Take the send lock, then collect session `sid` from `transcript`. → { fields, took, release, unread?, sid } where `fields` holds
 * what the post carries (spend, spendId and spendAgain when there are counts, hookSkipped when some were counted, account when it can be
 * read). `contract` is Mission Control's: what has a name goes from 0.30.0 on. Send the post with postWithSpend, or pass the answer to
 * `spendDone` when none goes: it releases the lock. Never throws.
 * t-1655 (NIT-2): the send lock comes first and the hook-skipped count is read under it, so two posts at once never both carry the
 * same skips; a post that can't have the lock carries neither spend nor hookSkipped (the next one does).
 */
export function prepareSpend({ sid, transcript, contract, waitMs = 0, env = process.env, withAccount = true } = {}) {
  const fields = { ...(withAccount ? accountPart(env) : {}) };
  const release = spendSendLock(orbitHome(), waitMs);
  if (!release) return { fields, took: null, release: null, sid, skipped: 0, unread: 'another send holds spend-send.lock' };
  const skipped = readHookSkipped();
  if (skipped) fields.hookSkipped = skipped;
  const prep = { fields, took: null, release, sid, skipped };
  if (!sid || !SPEND_SESSION_RE.test(sid)) return { ...prep, unread: 'no Claude session id' };
  if (isUntracked(sid)) return { ...prep, unread: 'this session is not tracked' };
  if (!transcript) return { ...prep, unread: 'no transcript' };
  const got = spendCollect({ home: orbitHome(), sessionId: sid, transcript, sinceMs: null });
  if (got.unread) return { ...prep, unread: got.unread };
  if (!got.pending) return prep;
  const took = spendTake({ home: orbitHome(), sid, named: contractAtLeast(contract, SPEND_NAMED_MIN) });
  if (!took) return prep;
  if (took.unread) return { ...prep, unread: took.unread };
  Object.assign(fields, took.fields);
  return { ...prep, took, bad: got.bad };
}

/**
 * §69.2's Off rule for session `sid` (t-1655 SHOULD-1). `off` true (orbit session untrack): what was made while it was on is
 * collected first, so it stays pending. `off` false (orbit session track): the read mark moves over everything made while it was off,
 * counting none of it, so it is never sent. → spendCollect's answer, or { unread }. Never throws.
 */
export function spendAtTracking(sid, transcript, off) {
  if (!sid || !SPEND_SESSION_RE.test(sid) || !transcript) return { unread: 'no Claude session id or transcript' };
  return spendCollect({ home: orbitHome(), sessionId: sid, transcript, sinceMs: null, countNone: !off });
}

/**
 * After the call: on a 2xx (`ok`) the counts that went and the sent hook-skipped count are taken off; else `error` says whether the counts
 * were refused or nobody knows (spendRefused). The lock goes either way. → what the call carried of the counts, new and sent again together
 * ({ days, calls, total }), for a command's own line; null when it carried none or wasn't taken.
 */
export function spendDone(prep, ok, error) {
  const took = prep?.took;
  try {
    if (took) spendEnd(orbitHome(), prep.sid, took, ok ? 'counted' : error instanceof McError && spendRefused(error) ? 'refused' : 'unknown', prep.release);
    if (ok && prep?.fields?.hookSkipped) takeHookSkipped(prep.fields.hookSkipped);
    return ok && took ? spendSentSum(took.fields) : null;
  } finally {
    prep?.release?.();
    if (prep) { prep.release = null; prep.took = null; }
  }
}

/**
 * Send a post that carries `prep`'s counts in `body`: `call()` makes the call. → { res, sent }, `sent` spendDone's. A 400 that names spend
 * never holds the post back (as orbitctl's report): it goes once more without the counts, which stay; `alone(body)` false says that nothing
 * is left of it then. Any other failure is thrown, the counts seen to.
 */
export async function postWithSpend(prep, body, call, { alone = () => true, say = () => {} } = {}) {
  try {
    let res;
    try {
      res = await call();
    } catch (e) {
      if (!(prep?.took && e instanceof McError && e.status === 400 && /spend/.test(e.message))) throw e;
      spendEnd(orbitHome(), prep.sid, prep.took, 'refused', prep.release);
      prep.took = null;
      for (const k of ['spend', 'spendId', 'spendAgain']) delete body[k];
      if (!alone(body)) throw e;
      say(`spend: refused (${e.message}); it goes without, the counts stay in spend-pending.json`);
      res = await call();
    }
    return { res, sent: spendDone(prep, true) };
  } catch (e) {
    spendDone(prep, false, e);
    throw e;
  }
}

/** runsOn from flags or the status line's input; a bad value throws an Error with `flag` (the caller's exit 2). */
export { spendRunsOn };
