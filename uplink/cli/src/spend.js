// §69.2 (Uplink 0.21.13): the one transcript reader, for orbitctl and the orbit CLI. Spend is token counts, never "usage" (the plan's
// utilization, §44, §57.3), never dollars. This file is the source: scripts/gen-spend-reader.mjs copies it, between its two marker
// lines, into uplink/cloud/orbitctl.mjs (an Orbiter's orbitctl is one file, copied alone), and test/spend-reader.test.mjs proves the
// two agree. So it imports only node:fs, node:os and node:path as orbitctl does (default imports), and every top-level name starts
// with `spend` or `SPEND` (orbitctl's own names never collide).
// - What is counted (69.1): the session's transcript and every `<session>/subagents/*.jsonl` beside it. A model call is the
//   `type: "assistant"` entries sharing a `message.id`; the last of them holds the call's `message.usage`; the call counts once.
//   input, cacheWrite1h / cacheWrite5m (cache_creation's ephemeral_1h / _5m; when they don't add up to cache_creation_input_tokens,
//   all of it is 1h), cacheRead, output, calls, byModel. The day is the calendar day in Asia/Bangkok of the entry's timestamp.
//   Claude Code's own `<synthetic>` entries (no model call) are never counted.
// - A call is counted once it is settled: one of its entries has a stop_reason or a tool_use block (the message is whole), or a line
//   follows its last entry. The call still being written is left for the next collect, so the read mark never passes it.
// - Collect (69.2) reads the calls after the session's read mark, adds them to its pending counts by day and moves the mark, under one
//   lock (spend.lock), each file written whole (write, then rename): spend-mark.json { <sid>: { files: { <path>: <last counted
//   message.id> }, at } } and spend-pending.json { <sid>: { from, to, days: { <day>: counts } } }. No mark for the session: the calls
//   from `sinceMs` (an Orbiter's claim) or, without it, from the transcript's start (a ground session). A file new to a session that
//   has a mark (a subagent's) is read from its start. A mark whose message.id isn't in its file any more counts nothing there and
//   moves to the file's end (nothing is ever counted twice). t-1655 (NIT-3): the pending entry also carries the mark it was counted
//   up to ({ mark: { files, at } }), and is written first; the mark file after. A crash between the two leaves the pending entry's
//   mark the newer one, and the next collect starts from it, so nothing is counted twice and nothing is lost. `countNone` moves the
//   mark over every settled call and counts none of them (t-1655 SHOULD-1: a session turned back on skips what was made while off).
// - Send: spendBlock gives the block a call carries ({ from, to, days: [...] }, 1–31 days, the oldest first); spendClear takes
//   exactly that block's counts out of the pending ones once the call answered 2xx (counts collected meanwhile stay). A failed call
//   clears nothing: the next one carries them.
// - Only counts leave: never transcript text, prompts, tool output or file paths.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** §69.7: the Mission Control that takes spend and runsOn (postReport, heartbeat, postGroundUsage). Below it nothing new is sent. */
export const SPEND_MIN = '0.21.13';
/** §69.3: a model id is 1–80 of [A-Za-z0-9._-[]], starting with a letter or digit; effort a lowercase word of 1–20 letters. */
export const SPEND_MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._\-[\]]{0,79}$/;
export const SPEND_EFFORT_RE = /^[a-z]{1,20}$/;
/** §69.5's limits, so a block never meets a 400. */
export const SPEND_DAYS_MAX = 31;
export const SPEND_BY_MODEL_MAX = 10;
export const SPEND_CALLS_MAX = 1e6;
export const SPEND_COUNT_MAX = 1e10;
export const SPEND_COUNT_FIELDS = Object.freeze(['calls', 'input', 'cacheWrite1h', 'cacheWrite5m', 'cacheRead', 'output']);
/** §69.1: the day is Asia/Bangkok's (UTC+7). */
export const SPEND_DAY_OFFSET_MS = 7 * 3600_000;
/** A lock older than this is a crashed collect's; a collect waits this long at most for another. */
export const SPEND_LOCK_STALE_MS = 10_000;
export const SPEND_LOCK_WAIT_MS = 3_000;
/** §52.1: a Claude session id. */
export const SPEND_SESSION_RE = /^[A-Za-z0-9-]{8,64}$/;
/** The byModel key the models past the tenth add into. */
export const SPEND_OTHER_MODEL = 'other';

/** A day as §69.1 writes it: YYYY-MM-DD. */
export const SPEND_DAY_RE = /^\d{4}-\d\d-\d\d$/;
/**
 * §69.1's day of the instant `ms`; null when it has none in YYYY-MM-DD (t-7564, the UL-0223 review's NIT-8: an instant past Date's
 * range, or one whose year isn't four digits), so a collect counts that call as a bad line and goes on rather than throwing.
 */
export const spendDayOf = (ms) => {
  const d = new Date(ms + SPEND_DAY_OFFSET_MS);
  if (!Number.isFinite(d.getTime())) return null;
  const day = d.toISOString().slice(0, 10);
  return SPEND_DAY_RE.test(day) ? day : null;
};
export const spendIsModelId = (s) => typeof s === 'string' && SPEND_MODEL_RE.test(s);

/**
 * §69.3's checks on the three flags (`model`, `servedModel`, `effort`: strings or undefined). → runsOn ({ model?, servedModel?,
 * effort? }) or undefined when none is given. A bad one throws an Error whose `flag` names it (`--model`, `--served-model`,
 * `--effort`): orbitctl and the CLI turn it into exit 2 before any call.
 */
export function spendRunsOn({ model, servedModel, effort } = {}) {
  const out = {};
  const bad = (flag, why, v) => Object.assign(new Error(`${flag} ${why} (got ${JSON.stringify(String(v))})`), { flag });
  for (const [flag, key, v] of [['--model', 'model', model], ['--served-model', 'servedModel', servedModel]]) {
    if (v === undefined || v === null) continue;
    if (!spendIsModelId(v)) throw bad(flag, 'needs a model id: 1–80 of A–Z, a–z, 0–9, . _ - [ ], starting with a letter or digit', v);
    out[key] = v;
  }
  if (effort !== undefined && effort !== null) {
    if (typeof effort !== 'string' || !SPEND_EFFORT_RE.test(effort)) throw bad('--effort', 'needs a lowercase word of 1–20 letters', effort);
    out.effort = effort;
  }
  return Object.keys(out).length ? out : undefined;
}

const spendWhole = (v) => (Number.isInteger(v) && v >= 0 ? v : 0);

/** One call's counts from its `message.usage` (69.1's table); `model` the call's. */
export function spendCountsOf(usage, model) {
  const u = usage && typeof usage === 'object' ? usage : {};
  const cc = u.cache_creation && typeof u.cache_creation === 'object' ? u.cache_creation : {};
  const write = spendWhole(u.cache_creation_input_tokens);
  const h1 = spendWhole(cc.ephemeral_1h_input_tokens);
  const m5 = spendWhole(cc.ephemeral_5m_input_tokens);
  const split = h1 + m5 === write;
  return {
    calls: 1, input: spendWhole(u.input_tokens), cacheWrite1h: split ? h1 : write, cacheWrite5m: split ? m5 : 0,
    cacheRead: spendWhole(u.cache_read_input_tokens), output: spendWhole(u.output_tokens),
    byModel: spendIsModelId(model) ? { [model]: 1 } : {},
  };
}

/** §89.1: `o[k]` by its own key only, else undefined (a session id or a file named `constructor` reads nothing). Pure. */
const spendOwn = (o, k) => (o && typeof o === 'object' && Object.hasOwn(o, k) ? o[k] : undefined);

/** §89.1: a model's count in a byModel map by its own key only (a model named `constructor` is counted as a number, like any
 *  other), 0 when absent. Pure. */
export const spendModelCount = (byModel, m) => spendOwn(byModel, m) ?? 0;

/** Add counts `b` into `a` (both { the six counts, byModel }), in place. → a. */
export function spendAdd(a, b) {
  for (const k of SPEND_COUNT_FIELDS) a[k] = (a[k] ?? 0) + (b[k] ?? 0);
  a.byModel = a.byModel ?? {};
  for (const [m, n] of Object.entries(b.byModel ?? {})) a.byModel[m] = spendModelCount(a.byModel, m) + n; // §89.1: by its own key
  return a;
}
/** A day's total: input + both cache writes + cacheRead + output (69.1). */
export const spendTotal = (c) => (c.input ?? 0) + (c.cacheWrite1h ?? 0) + (c.cacheWrite5m ?? 0) + (c.cacheRead ?? 0) + (c.output ?? 0);

/**
 * The model calls in one transcript's text, in the order of their first entry. → { calls: [{ id, ms, model, usage, settled }], bad }
 * (`bad`: lines that aren't JSON, a last line still being written among them). Pure.
 */
export function spendCallsIn(text) {
  const lines = String(text).split('\n');
  const byId = new Map();
  const order = [];
  let bad = 0;
  let lastLine = -1;
  lines.forEach((raw, i) => {
    if (!raw.trim()) return;
    let e;
    try { e = JSON.parse(raw); } catch { bad += 1; lastLine = i; return; }
    lastLine = i;
    const m = e && e.type === 'assistant' && e.message && typeof e.message === 'object' ? e.message : null;
    if (!m || typeof m.id !== 'string' || !m.id) return;
    let c = byId.get(m.id);
    if (!c) { c = { id: m.id, ms: NaN, model: null, usage: null, whole: false, last: i }; byId.set(m.id, c); order.push(c); }
    c.last = i;
    const ms = Date.parse(e.timestamp);
    if (Number.isFinite(ms)) c.ms = ms;
    if (typeof m.model === 'string') c.model = m.model;
    if (m.usage && typeof m.usage === 'object') c.usage = m.usage;
    if (m.stop_reason || (Array.isArray(m.content) && m.content.some((b) => b && b.type === 'tool_use'))) c.whole = true;
  });
  const calls = order.map((c) => ({ id: c.id, ms: c.ms, model: c.model, usage: c.usage, settled: c.whole || c.last < lastLine }));
  return { calls, bad };
}

/** §69.1: the session's files: its transcript, then every `<dir>/<session>/subagents/*.jsonl`, by name. */
export function spendFiles(transcript) {
  const out = [transcript];
  const sub = path.join(path.dirname(transcript), path.basename(transcript, '.jsonl'), 'subagents');
  try {
    for (const f of fs.readdirSync(sub).filter((n) => n.endsWith('.jsonl')).sort()) out.push(path.join(sub, f));
  } catch { /* none */ }
  return out;
}

/** The Claude session id a transcript is named for (`<sid>.jsonl`), or null. */
export function spendSessionOf(transcript) {
  const b = typeof transcript === 'string' ? path.basename(transcript, '.jsonl') : '';
  return SPEND_SESSION_RE.test(b) ? b : null;
}

export const spendPaths = (home) => ({ mark: path.join(home, 'spend-mark.json'), pending: path.join(home, 'spend-pending.json'), lock: path.join(home, 'spend.lock'), send: path.join(home, 'spend-send.lock') });
/** A send's lock is held from the block's build to its clear, so two senders never send the same counts; older than this, a crash's. */
export const SPEND_SEND_STALE_MS = 60_000;

function spendReadJson(p) {
  try {
    const v = JSON.parse(fs.readFileSync(p, 'utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}
function spendWriteJson(p, value) {
  fs.mkdirSync(path.dirname(p), { recursive: true, mode: 0o700 });
  const tmp = `${p}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, p);
}
const spendSleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
/** Take the lock at `p` (an exclusive create; one older than `staleMs` is removed). → a release function, or null after `waitMs`. */
function spendLock(p, waitMs = SPEND_LOCK_WAIT_MS, staleMs = SPEND_LOCK_STALE_MS) {
  const end = Date.now() + waitMs;
  const token = `${process.pid}-${Math.random().toString(36).slice(2)}`;
  fs.mkdirSync(path.dirname(p), { recursive: true, mode: 0o700 });
  for (;;) {
    try {
      fs.writeFileSync(p, token, { flag: 'wx', mode: 0o600 });
      return () => { try { if (fs.readFileSync(p, 'utf8') === token) fs.unlinkSync(p); } catch { /* gone */ } };
    } catch (e) {
      if (e.code !== 'EEXIST') return null;
    }
    try { if (Date.now() - fs.statSync(p).mtimeMs > staleMs) { fs.unlinkSync(p); continue; } } catch { continue; }
    if (Date.now() >= end) return null;
    spendSleep(25);
  }
}

/** A read mark ({ files, at }) when `e` is one, else null. */
const spendMarkIn = (e) => (e && typeof e === 'object' && e.files && typeof e.files === 'object' && !Array.isArray(e.files) ? e : null);
/** Of the mark file's entry and the pending entry's copy (written first, NIT-3), the newer one; null when neither is a mark. */
function spendNewerMark(fromMark, fromPending) {
  const a = spendMarkIn(fromMark);
  const b = spendMarkIn(fromPending);
  if (!a || !b) return a ?? b;
  return (Date.parse(b.at) || 0) > (Date.parse(a.at) || 0) ? b : a;
}

/** Session `sid`'s read mark in Orbit home `home` ({ files, at }), or null: no mark yet (69.2: the claim, or the transcript's start). */
export function spendMarkOf(home, sid) {
  const P = spendPaths(home);
  return spendNewerMark(spendOwn(spendReadJson(P.mark), sid), spendOwn(spendReadJson(P.pending), sid)?.mark);
}

/**
 * The send lock (69.2: nothing sent twice): held from spendBlock to spendClear (or the failed call), so a second sender in the same
 * Orbit home waits, or sends without spend. → a release function, or null after `waitMs`. Never throws.
 */
export function spendSendLock(home, waitMs = 0) {
  try { return spendLock(spendPaths(home).send, waitMs, SPEND_SEND_STALE_MS); } catch { return null; }
}

/** The pending counts of session `sid` in Orbit home `home` ({ from, to, days }, without the mark's copy), or null. */
export function spendPendingOf(home, sid) {
  const e = spendOwn(spendReadJson(spendPaths(home).pending), sid);
  if (!(e && typeof e === 'object' && e.days && Object.keys(e.days).length)) return null;
  const { mark: _mark, ...counts } = e;
  return counts;
}

/**
 * §69.2's collect for Claude session `sessionId` from `transcript` (its main file; subagents beside it), into Orbit home `home`.
 * `sinceMs`: with no mark for the session, the calls from then (an Orbiter's claim); null reads from the start (a ground session).
 * → { pending, added: { calls, total }, bad } or { unread: reason } (no session id, no file, the lock busy). Never throws.
 */
export function spendCollect({ home, sessionId, transcript, sinceMs = null, nowMs = Date.now(), countNone = false }) {
  if (!sessionId || !SPEND_SESSION_RE.test(sessionId)) return { unread: 'no Claude session id' };
  if (!transcript) return { unread: 'no transcript' };
  let main;
  try { main = fs.readFileSync(transcript, 'utf8'); } catch (e) { return { unread: `transcript unreadable (${e.code ?? 'error'})` }; }
  const P = spendPaths(home);
  let release;
  try { release = spendLock(P.lock); } catch { release = null; }
  if (!release) return { unread: 'another collect holds spend.lock' };
  try {
    const marks = spendReadJson(P.mark);
    const pendings = spendReadJson(P.pending);
    const known = spendNewerMark(spendOwn(marks, sessionId), spendOwn(pendings, sessionId)?.mark); // NIT-3: the pending entry's copy when it is newer
    const had = Boolean(known);
    const mark = had ? { files: { ...known.files } } : { files: {} };
    const had0 = spendOwn(pendings, sessionId);
    const pend = had0 && typeof had0 === 'object' && had0.days ? had0 : { from: null, to: null, days: {} };
    const added = { calls: 0, total: 0 };
    let bad = 0;
    const named = new Set(Object.values(mark.files).filter((v) => typeof v === 'string')); // every call a mark of this session names
    for (const file of spendFiles(transcript)) {
      let text = main;
      if (file !== transcript) { try { text = fs.readFileSync(file, 'utf8'); } catch { continue; } }
      const read = spendCallsIn(text);
      bad += read.bad;
      const after = spendOwn(mark.files, file);
      let start = 0;
      if (typeof after !== 'string' && had) {
        // 69.2 (R56, Uplink 0.23.0): a file with no mark of its own, in a session that has one (its file copied to another folder),
        // starts after the last call that any mark names; with none of them in it (a new subagent's, a copy that ends before), at its start
        for (let i = read.calls.length - 1; i >= 0; i--) if (named.has(read.calls[i].id)) { start = i + 1; break; }
      }
      if (typeof after === 'string') {
        const at = read.calls.findIndex((c) => c.id === after);
        if (at < 0) { // a mark not found (the file rewritten): nothing counted here, the mark moves to its last settled call
          const lastSettled = [...read.calls].reverse().find((c) => c.settled);
          if (lastSettled) mark.files[file] = lastSettled.id;
          continue;
        }
        start = at + 1;
      }
      for (const c of read.calls.slice(start)) {
        if (!c.settled) break; // the call still being written: the next collect counts it
        mark.files[file] = c.id;
        if (countNone || c.model === '<synthetic>' || !c.usage) continue;
        const day = Number.isFinite(c.ms) ? spendDayOf(c.ms) : null;
        if (day === null) { bad += 1; continue; } // no time, or (NIT-8) one with no YYYY-MM-DD day: a bad line, the rest still counted
        if (!had && sinceMs !== null && c.ms < sinceMs) continue; // before the claim: an earlier task's, already sent or not ours
        const counts = spendCountsOf(c.usage, c.model);
        pend.days[day] = spendAdd(pend.days[day] ?? {}, counts);
        const iso = new Date(c.ms).toISOString();
        if (!pend.from || iso < pend.from) pend.from = iso;
        if (!pend.to || iso > pend.to) pend.to = iso;
        added.calls += 1;
        added.total += spendTotal(counts);
      }
    }
    const at = Math.max(nowMs, (Date.parse(known?.at) || 0) + 1); // later than the mark it moves from, so the newer one is plain
    marks[sessionId] = { files: mark.files, at: new Date(at).toISOString() };
    if (Object.keys(pend.days).length) pendings[sessionId] = { ...pend, mark: marks[sessionId] };
    // the pending counts first, with the mark they were counted up to; then the mark (NIT-3): a crash between the two leaves the
    // pending entry's mark the newer one, which the next collect starts from
    spendWriteJson(P.pending, pendings);
    spendWriteJson(P.mark, marks);
    const { mark: _m, ...counts } = pend;
    return { pending: Object.keys(pend.days).length ? counts : null, added, bad };
  } catch (e) {
    return { unread: `spend files unwritable (${e.code ?? e.message})` };
  } finally {
    release();
  }
}

/**
 * The block a call carries from pending counts `pend` (69.2): { from, to, days: [ { day, calls, input, cacheWrite1h, cacheWrite5m,
 * cacheRead, output, byModel } ] }, the oldest SPEND_DAYS_MAX days, each within §69.5's limits (byModel's eleventh model and on add
 * into "other"); days later than tomorrow (UTC, a wrong clock) wait. → the block, or null with nothing to send. Pure.
 */
export function spendBlock(pend, nowMs = Date.now()) {
  if (!pend || !pend.days) return null;
  const tomorrow = new Date(nowMs + 86_400_000).toISOString().slice(0, 10);
  const days = Object.keys(pend.days).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && d <= tomorrow).sort().slice(0, SPEND_DAYS_MAX).map((day) => {
    const c = pend.days[day];
    const row = { day };
    for (const k of SPEND_COUNT_FIELDS) row[k] = Math.min(spendWhole(c[k]), k === 'calls' ? SPEND_CALLS_MAX : SPEND_COUNT_MAX);
    const models = Object.entries(c.byModel ?? {}).filter(([m, n]) => spendIsModelId(m) && spendWhole(n) > 0).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
    const keep = models.length > SPEND_BY_MODEL_MAX ? models.slice(0, SPEND_BY_MODEL_MAX - 1) : models;
    row.byModel = Object.fromEntries(keep.map(([m, n]) => [m, Math.min(n, SPEND_CALLS_MAX)]));
    if (models.length > SPEND_BY_MODEL_MAX) row.byModel[SPEND_OTHER_MODEL] = (row.byModel[SPEND_OTHER_MODEL] ?? 0) + models.slice(SPEND_BY_MODEL_MAX - 1).reduce((s, [, n]) => s + n, 0);
    return row;
  }).filter((r) => r.calls > 0 || spendTotal(r) > 0);
  if (!days.length) return null;
  const from = typeof pend.from === 'string' ? pend.from : new Date(nowMs).toISOString();
  const to = typeof pend.to === 'string' && pend.to >= from ? pend.to : from;
  const block = { from, to, days };
  // What spendClear takes out: each sent day's counts with its whole byModel (the models "other" stands for among them). Not
  // enumerable, so it never leaves in the call's JSON.
  const sent = days.map((r) => ({ ...r, byModel: Object.fromEntries(Object.entries(pend.days[r.day].byModel ?? {}).filter(([m]) => spendIsModelId(m))) }));
  Object.defineProperty(block, 'sent', { value: sent, enumerable: false });
  return block;
}

/**
 * §69.2's clear after a 2xx: `block`'s counts out of session `sid`'s pending ones (a day left at zero goes; a session with no day
 * left goes). Counts collected while the call was out stay. → true, or false when the lock or the file couldn't be had (the counts
 * then go again: Mission Control never sees a block twice only when this holds, so it waits for the lock).
 */
export function spendClear(home, sid, block) {
  if (!block || !Array.isArray(block.days)) return true;
  const P = spendPaths(home);
  let release;
  try { release = spendLock(P.lock, 10_000); } catch { release = null; }
  if (!release) return false;
  try {
    const pendings = spendReadJson(P.pending);
    const pend = spendOwn(pendings, sid);
    if (!pend || !pend.days) return true;
    for (const d of block.sent ?? block.days) {
      const c = pend.days[d.day];
      if (!c) continue;
      for (const k of SPEND_COUNT_FIELDS) c[k] = Math.max(0, (c[k] ?? 0) - (d[k] ?? 0));
      for (const [m, n] of Object.entries(d.byModel ?? {})) {
        if (spendOwn(c.byModel, m) !== undefined) { c.byModel[m] -= n; if (c.byModel[m] <= 0) delete c.byModel[m]; } // §89.1: by its own key
      }
      if (c.calls <= 0 && spendTotal(c) <= 0) delete pend.days[d.day];
    }
    if (!Object.keys(pend.days).length) delete pendings[sid];
    else if (pend.to && block.to <= pend.to) pend.from = block.to; // what is left was counted at or after the sent block's end
    spendWriteJson(P.pending, pendings);
    return true;
  } catch {
    return false;
  } finally {
    release();
  }
}

/** A pending entry's sums, for a command's own output: { days, calls, total }. Pure. */
export function spendSummary(pend) {
  const out = { days: 0, calls: 0, total: 0 };
  for (const c of Object.values(pend?.days ?? {})) { out.days += 1; out.calls += c.calls ?? 0; out.total += spendTotal(c); }
  return out;
}

/** The home folder, for the default transcript root (~/.claude), as both callers resolve it. */
export const spendClaudeRoot = (env = process.env) => env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
