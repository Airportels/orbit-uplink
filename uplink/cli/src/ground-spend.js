// §69.4 (Uplink 0.21.13): a ground session's spend, through the one reader (./spend.js). Every post that goes anyway (the status line's
// postGroundUsage, orbit usage's, orbit task report / done's postReport) collects first and carries the pending counts; a 2xx clears
// exactly what it carried (spendClear), so nothing is lost and nothing is sent twice. No mark yet: the transcript's start (a ground
// session's every call is its own). Tracking off (orbit session untrack): nothing collected, nothing sent. Below Mission Control
// 0.21.13 (whoami's contract, kept an hour): nothing new is sent, and nothing is collected either (the counts would wait forever).
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { orbitHome } from './store.js';
import { spendCollect, spendBlock, spendClear, spendSendLock, spendPendingOf, spendSummary, spendClaudeRoot, spendRunsOn, SPEND_SESSION_RE } from './spend.js';
import { isUntracked, readHookSkipped, takeHookSkipped, accountPart } from './ground-task.js';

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
 * Take the send lock, then collect session `sid` from `transcript`. → { fields, block, release, unread?, sid } where `fields` holds
 * what the post carries (spend when there is a block, hookSkipped when some were counted, account when it can be read). Pass the
 * answer to `spendDone` after the call, whatever happened: it releases the lock. Never throws.
 * t-1655 (NIT-2): the send lock comes first and the hook-skipped count is read under it, so two posts at once never both carry the
 * same skips; a post that can't have the lock carries neither spend nor hookSkipped (the next one does).
 */
export function prepareSpend({ sid, transcript, waitMs = 0, env = process.env, withAccount = true } = {}) {
  const fields = { ...(withAccount ? accountPart(env) : {}) };
  const release = spendSendLock(orbitHome(), waitMs);
  if (!release) return { fields, block: null, release: null, sid, skipped: 0, unread: 'another send holds spend-send.lock' };
  const skipped = readHookSkipped();
  if (skipped) fields.hookSkipped = skipped;
  const prep = { fields, block: null, release, sid, skipped };
  if (!sid || !SPEND_SESSION_RE.test(sid)) return { ...prep, unread: 'no Claude session id' };
  if (isUntracked(sid)) return { ...prep, unread: 'this session is not tracked' };
  if (!transcript) return { ...prep, unread: 'no transcript' };
  const got = spendCollect({ home: orbitHome(), sessionId: sid, transcript, sinceMs: null });
  if (got.unread) return { ...prep, unread: got.unread };
  if (!got.pending) return prep;
  const block = spendBlock(spendPendingOf(orbitHome(), sid));
  if (!block) return prep;
  fields.spend = block;
  return { ...prep, block, bad: got.bad };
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

/** After the call: on a 2xx (`ok`) the block's counts and the sent hook-skipped count are taken off; the lock goes either way. */
export function spendDone(prep, ok) {
  try {
    if (ok && prep?.block) spendClear(orbitHome(), prep.sid, prep.block);
    if (ok && prep?.fields?.hookSkipped) takeHookSkipped(prep.fields.hookSkipped);
  } finally {
    prep?.release?.();
    if (prep) prep.release = null;
  }
}

/** The block's sums for a command's own line: { days, calls, total }. */
export const blockSummary = (block) => spendSummary({ days: Object.fromEntries((block?.days ?? []).map((d) => [d.day, d])) });

/** runsOn from flags or the status line's input; a bad value throws an Error with `flag` (the caller's exit 2). */
export { spendRunsOn };
