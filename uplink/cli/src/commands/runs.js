// orbit runs [--done | --all] [--limit N] [--station s] [--json] and orbit run <runId> [--station s] [--json] (§73.6, Uplink and
// Mission Control 0.21.15, t-1801): the Formation runs the signed-in person sent, and one run as its page shows it. Read-only:
// cancel, gates and decisions stay in the Console and orbit inbox / orbit answer.
//
// Both need the person's sign-in (person.json), as orbit inbox's items do: without it, exit 2 "orbit runs needs your sign-in: run
// orbit login" (orbit run's says "orbit run"). orbit runs is listMyRuns (a person call from 0.21.15): below 0.21.15 (whoami's
// `contract` when this device has a seat, else listMyRuns' 404 page) it says, exit 2, that this Mission Control lists runs per
// Formation only (the Console's Runs tab). orbit run is getRun (0.20.0): below 0.21.15 it prints the run without 73.6's new fields
// (settings, branches, landing, the steps' commits); a run the caller can't open is the one 404 body, in words (exit 1).
// A run another identity of this device sent is marked [<session>] (§52.7's marks): MyRunRow.session for a run of this seat's.
// §83.7 (Uplink 0.22.0, Mission Control 0.24.0): a parked run (state `parked`, `parked: { cardId, variable, equals, since }`) says where
// it waits, in both: `parked at 'Wait until deploying is Off' since 14:02` (the date too when it parked on another day).
// §84.4 (Uplink 0.22.1, Mission Control 0.24.1): orbit run shows which rule chose the way at a Condition decided by variables, from
// RunDetail.waits' { k: 'decided', cardId, title, outcome, rule, at }: `decided at 'Deploy result': rolled_back is On → Rolled back`,
// or `… no rule matched → Otherwise`. Below 0.24.1 there is no such line in waits, so none shows.
// §88.8 (Uplink 0.22.2, Mission Control 0.24.5): the parked line, the decided line and the run's parked line say a check in 88.2's
// words through one function, checkWords (`max_deploys ≥ 2`, `channel is "canary"`); a Boolean's as before.
// §90.6 (Uplink 0.22.4, t-10255): orbit run prints an ended run's `orbit pull` line only to its sender (run.senderHandle is the signed-in
// person's handle); to anyone else "Its sender has the result. orbit pull t-N works only if you may read the whole station." (pullLine).
// §93.11, §93.15 (Uplink 0.23.0, Mission Control 0.25.0, t-14353): a run a manager may not read comes as getRun's hidden detail (run.hidden
// set): orbit run prints its id, Formation, state and sender, then "You can't read this run." (hiddenRunLines), never the empty steps
// nor "result: none". Its 404 from 0.25.0 (whoami's contract; none read counts as 0.25.0) says "it isn't there, or its sender hasn't
// opened it to you"; below, as before. pullLine to anyone else is "Its sender has the result.": orbit pull brings home the sender's own.
import { parseArgs } from '../args.js';
import { readPerson, readSeat } from '../store.js';
import { seatClient, personClient } from '../mc.js';
import { getIdToken } from '../auth.js';
import { OrbitError, McError, wordsOf } from '../errors.js';
import { ownName } from '../session.js';
import { stationFor } from './seat.js';
import { atLeast } from './inbox.js';
import { ctx } from '../platform.js';

export const RUNS_MIN_CONTRACT = '0.21.15';
export const RUNS_WORDS = Object.freeze({
  signIn: (cmd) => `orbit ${cmd} needs your sign-in: run orbit login`,
  tooOld: 'this Mission Control lists runs per Formation only (the Console\'s Runs tab)',
  noFormations: 'this Mission Control has no Formations (they come with Mission Control 0.20.0)',
});
const RUNS_USAGE = 'usage: orbit runs [--done | --all] [--limit N] [--station s] [--json]';
const RUN_USAGE = 'usage: orbit run <runId> [--station s] [--json]';
const STATE_WORDS = { intake: 'Intake', parked: 'Parked', running: 'Running', awaiting_approval: 'Waiting at a gate', escalated: 'Escalated', wrapping_up: 'Wrapping up', done: 'Done', failed: 'Failed', cancelled: 'Cancelled' };
const METHOD_WORDS = { merge: 'merge commit', squash: 'squash', rebase: 'rebase', auto: 'merge, squash or rebase, as the repo allows' };
const LANDING_WORDS = { merged: 'merged', pushed_main: 'pushed to the default branch', not_merged: 'not merged' };

/** The person's client and station, or exit 2 in the words §73.6 gives. */
async function signedIn(cmd, args) {
  let person = null;
  try { person = readPerson(); } catch { person = null; }
  if (!person) throw new OrbitError(RUNS_WORDS.signIn(cmd), { code: 'not_signed_in', exitCode: 2 });
  const stationId = stationFor(args, person);
  let token;
  try { token = await getIdToken(); } catch (e) {
    if (e instanceof OrbitError && e.code === 'not_signed_in') throw new OrbitError(RUNS_WORDS.signIn(cmd), { code: 'not_signed_in', exitCode: 2 });
    throw e;
  }
  return { person, stationId, mc: personClient(token) };
}
/** This device's seat (or null) and Mission Control's contract from whoami (null when there is no seat, or it didn't say). */
async function seatAndContract() {
  let seat = null;
  try { seat = readSeat(); } catch { seat = null; }
  if (!seat?.seatKey) return { seat, contract: null };
  const contract = await seatClient(seat).call('whoami', {}).then((w) => (typeof w?.contract === 'string' ? w.contract : null), () => null);
  return { seat, contract };
}
const pad2 = (n) => String(n).padStart(2, '0');
/** An ISO time as "MM-DD HH:MM" (this computer's time). */
export function whenWords(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '?' : `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
const hhmm = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '?' : `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };
/** The round a step is on: its own Fail line's (or the line coming back to it) once one is used. */
function roundWords(run) {
  const id = run.currentStepId;
  const row = (run.rounds ?? []).find((r) => (r.from === id || r.to === id) && r.used > 0);
  return row ? ` (round ${row.used + 1} of ${row.max + 1})` : '';
}
/** §83.2: a Wait until card's title as a run's log and its page say it: `Wait until deploying is Off`. Pure. */
export const waitTitle = (variable, equals) => `Wait until ${variable} is ${equals ? 'On' : 'Off'}`;
/** §88.2: a Number check's operators as 88.2 writes them. */
export const OP_SIGNS = Object.freeze({ eq: '=', ne: '≠', lt: '<', le: '≤', gt: '>', ge: '≥' });
/** §88.2: a String as a check, a row and a set line print it: JSON text, with any format character (U+200B to U+200D, U+2060…) as
 *  `\uXXXX` (shown). Pure. */
export const quoted = (s) => shown(JSON.stringify(String(s)));
/**
 * §88.2's checkWords (Uplink 0.22.2): a check's words, the one function the parked line, the decided line and the run's lines use:
 * `deploying is On`, `max_deploys ≥ 2`, `channel is "canary"`, `channel is not "canary"`, `channel is empty`, `channel is not
 * empty`. A Boolean check is §83's `{ equals }` (`is On`, `is Off`). An `is` or `is not` whose value isn't a String (a hand-written or
 * damaged record) is `<variable> has no check`, as Mission Control's checkPhrase. An `op` this Uplink doesn't know prints as given, `<variable>
 * <op> <value as JSON text>` (no value: `<variable> <op>`), through `shown`, never `is Off` (88.11 item 5). Pure.
 */
export function checkWords(check) {
  const v = shown(check?.variable ?? '?');
  const op = check?.op;
  if (Object.hasOwn(OP_SIGNS, op ?? '')) return `${v} ${OP_SIGNS[op]} ${typeof check.value === 'number' ? String(check.value) : '?'}`;
  if ((op === 'is' || op === 'is_not') && typeof check.value !== 'string') return `${v} has no check`; // t-7462 (NIT-8): a damaged record, in Mission Control's words (varCheck.js checkPhrase)
  if (op === 'is') return `${v} is ${quoted(check.value)}`;
  if (op === 'is_not') return `${v} is not ${quoted(check.value)}`;
  if (op === 'empty') return `${v} is empty`;
  if (op === 'not_empty') return `${v} is not empty`;
  if (op !== undefined && op !== null) { // §88.11 item 5: an op this Uplink doesn't know, as given; never §83's `is Off`
    const o = shown(typeof op === 'string' ? op : String(JSON.stringify(op)));
    const val = check.value === undefined || check.value === null ? undefined : JSON.stringify(check.value); // §88.2: a null value is no value
    return val === undefined ? `${v} ${o}` : `${v} ${o} ${shown(val)}`;
  }
  return `${v} is ${check?.equals === true ? 'On' : 'Off'}`; // §83: equals alone
}
/** HH:MM for a time today, else MM-DD HH:MM (this computer's time). */
function sinceWords(iso, now = new Date()) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '?';
  return d.toDateString() === now.toDateString() ? hhmm(iso) : whenWords(iso);
}
/** §83.7: a parked run's words, `parked at 'Wait until deploying is Off' since 14:02`; `Parked` when the row has no `parked`. Pure. */
export function parkedWords(run, now = new Date()) {
  const p = run?.parked;
  if (!p || typeof p !== 'object' || typeof p.variable !== 'string') return STATE_WORDS.parked;
  return `parked at 'Wait until ${checkWords(p)}' since ${sinceWords(p.since, now)}`; // §88.8: 88.2's words, any type
}
/**
 * A name as the terminal shows it (t-6583, NIT-1): a control, format or line/paragraph separator character (a newline, an escape
 * sequence's ESC, a bidi override) written out as `\n`, `\r`, `\t` or `\uXXXX`, as Mission Control's `label` writes it, so a name
 * never moves the cursor or colours the terminal. Pure.
 */
export const shown = (s) => String(s ?? '').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (c) => {
  const cp = c.codePointAt(0);
  if (cp === 10) return '\\n';
  if (cp === 13) return '\\r';
  if (cp === 9) return '\\t';
  // t-6671 (Uplink 0.22.1's re-review NIT): an astral character as its UTF-16 pair, `\\udb40\\udc67`, as Mission Control's label,
  // never as five hex digits
  return [...Array(c.length).keys()].map((i) => `\\u${c.charCodeAt(i).toString(16).padStart(4, '0')}`).join('');
});
/** §84.4: a `decided` line of RunDetail.waits in words, `decided at 'Deploy result': rolled_back is On → Rolled back`, or `… no rule
 *  matched → Otherwise` (rule null); null for any other line. Pure. */
export function decidedWords(w) {
  if (!w || typeof w !== 'object' || w.k !== 'decided') return null;
  const why = w.rule && typeof w.rule === 'object' && typeof w.rule.variable === 'string' ? checkWords(w.rule) : 'no rule matched'; // §88.8: 88.2's words, any type
  return `decided at '${shown(w.title ?? w.cardId ?? '?')}': ${why} → ${shown(w.outcome ?? (w.rule ? '?' : 'Otherwise'))}`; // t-6583 (NIT-1): each name shown
}
/** A run's state and where it is: "Running: Review (round 2 of 3), Lapras"; a parked run's card (§83.7). */
export function stateWords(run) {
  if (run.state === 'parked') return parkedWords(run);
  const s = wordsOf(STATE_WORDS, run.state) ?? run.state;
  if (['running', 'awaiting_approval', 'escalated'].includes(run.state) && run.stepTitle) return `${s}: ${run.stepTitle}${run.state === 'running' ? roundWords(run) : ''}${run.seatName ? `, ${run.seatName}` : ''}`;
  return s;
}
/** §52.7's mark: [<session>] for a run another identity of this device (this seat) sent. */
function markOf(row, seat) {
  if (!seat?.seatId || row.seatId !== seat.seatId || !row.session) return '';
  const name = row.session.name ?? 'default';
  return name === ownName() ? '' : ` [${name}]`;
}
/** One MyRunRow in one line: id, state (the current step and its Orbiter), the title, the Formation, when it started. */
export function runLine(row, seat = null) {
  return `${row.id}  ${stateWords(row)}  "${row.title}"  ${row.formationName ?? row.formationId}  ${whenWords(row.startedAt)}${markOf(row, seat)}`;
}

export async function runRuns(argv) {
  const args = parseArgs(argv, { booleans: ['json', 'done', 'all'] });
  if (args._.length) throw new OrbitError(RUNS_USAGE, { exitCode: 2 });
  if (args.done && args.all) throw new OrbitError(`--done and --all don't go together\n${RUNS_USAGE}`, { exitCode: 2 });
  let limit;
  if (args.limit !== undefined) {
    limit = Number(args.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new OrbitError(`--limit is a whole number from 1 to 100\n${RUNS_USAGE}`, { exitCode: 2 });
  }
  const { stationId, mc } = await signedIn('runs', args);
  const { seat, contract } = await seatAndContract();
  const tooOld = () => new OrbitError(RUNS_WORDS.tooOld, { code: 'mc_too_old', exitCode: 2, hint: contract ? `Mission Control ${contract}; orbit runs comes with 0.21.15` : 'orbit runs comes with Mission Control 0.21.15' });
  if (contract && !atLeast(contract, RUNS_MIN_CONTRACT)) throw tooOld();
  const filter = args.all ? 'all' : args.done ? 'done' : 'open';
  let res;
  try {
    res = await mc.call('listMyRuns', { stationId, filter, ...(limit !== undefined && { limit }) });
  } catch (e) {
    if (e instanceof McError && e.code === 'http_404') throw tooOld();
    throw e;
  }
  const runs = Array.isArray(res?.runs) ? res.runs : [];
  if (args.json) { console.log(JSON.stringify({ stationId, filter, runs, ...(res?.next && { next: res.next }) })); return 0; }
  const what = { open: 'open runs', done: 'ended runs', all: 'runs' }[filter];
  if (!runs.length) {
    console.log(`no ${what} you sent in ${stationId}${filter === 'open' ? ' (orbit runs --all lists the ended ones too)' : ''}`);
    return 0;
  }
  console.log(`${what} you sent (${runs.length}${res?.next ? '+' : ''}), newest first:`);
  for (const r of runs) console.log(`  ${runLine(r, seat)}`);
  if (res?.next) console.log(`more: orbit runs${filter === 'open' ? '' : ` --${filter}`} --limit ${Math.min(100, runs.length + 50)}`);
  console.log('one run: orbit run <runId>');
  return 0;
}

/** RunSettings in words (§73.1): repo only, the PR, where the result lands. */
export function settingsWords(sv) {
  if (!sv || typeof sv !== 'object') return null;
  const out = [];
  if (sv.repoOnly) out.push('repo only');
  const pr = sv.pr;
  if (pr?.merge === 'branch_only') out.push(`no PR: the work stays on the run's branch${pr.pushMain ? '; the default branch is pushed to its tip at the end' : ''}`);
  else if (pr) {
    out.push(`PR opens ${pr.draft ? 'as a draft' : 'ready for review'}`);
    out.push(pr.merge === 'self_merge' ? `merged at the end (${wordsOf(METHOD_WORDS, pr.method) ?? pr.method ?? 'auto'})${pr.selfMergeGate === 'warn' ? ' without a gate' : ''}` : 'a person merges it');
  }
  if (Array.isArray(sv.lowered) && sv.lowered.length) out.push(`stricter for ${sv.lowered.length} member${sv.lowered.length === 1 ? '' : 's'}`);
  out.push(`result: ${sv.resultToGround ? 'Desk and the sending session' : 'Desk'}`);
  return out.join(' · ');
}
/**
 * §90.6 (Uplink 0.22.4, t-10255): an ended run's result line. Its sender (`mine`: run.senderHandle is the signed-in person's handle)
 * is told `orbit pull`; anyone else that the sender has it, since from Mission Control 0.24.9 only its sender, or a person who may
 * read the whole station, opens the result task.
 */
export const pullLine = (taskId, mine) => (mine ? `bring it home: orbit pull ${taskId}` : 'Its sender has the result.'); // §93.15: pull brings home the sender's own only
export const S93_RUNS_CONTRACT = '0.25.0';
/** 93.15: the words of a run's 404 from Mission Control 0.25.0 (93.11: the one 404 for anyone who may not read it), and before. */
export const RUN_404_WORDS = (runId, stationId, contract) => `there is no run ${runId} you can open in ${stationId}: it isn't there, or ${contract && !atLeast(contract, S93_RUNS_CONTRACT) ? "it is a Formation's you aren't in and didn't send to" : "its sender hasn't opened it to you"} [not_found]`;
export const HIDDEN_RUN_LINE = "You can't read this run.";
/** 93.11, 93.15: getRun's hidden detail (a manager who may not read the run): its id, Formation, state and sender, then that they can't read it. Pure. */
export function hiddenRunLines(d) {
  const run = d?.run ?? {};
  return [
    `${run.id} · ${shown(d?.formation?.name ?? run.formationName ?? run.formationId ?? '?')} · ${stateWords(run)}`,
    `sent by @${run.senderHandle ?? '?'} · ${whenWords(run.startedAt)}${run.endedAt ? ` · ended ${whenWords(run.endedAt)}` : ''}`,
    HIDDEN_RUN_LINE,
  ];
}
/** 93.4: a HiddenRun carries `hidden` ("secret", "private" or "old"). */
export const isHiddenRun = (d) => typeof d?.run?.hidden === 'string' && d.run.hidden !== '';
/**
 * RunDetail (getRun) as §73.6's sample; `sent` is the MyRunRow of a run this person sent, when listMyRuns found it; `mine` whether the
 * signed-in person sent it (§90.6: by run.senderHandle, not by whether listMyRuns found it).
 */
export function runDetailLines(d, { sent = null, seat = null, mine = false } = {}) {
  const run = d.run ?? {};
  const lines = [`${run.id} "${run.title}" · ${d.formation?.name ?? run.formationName ?? run.formationId}${d.formation?.archived ? ' (archived)' : ''} · ${stateWords(run)}`];
  let from = '';
  if (sent?.via === 'ground') from = seat?.seatId && sent.seatId === seat.seatId ? ` from this ${ctx().platform === 'darwin' ? 'Mac' : 'device'}${sent.session ? ` [${sent.session.name ?? 'default'}]` : ''}` : ' from another device of yours';
  else if (sent?.via === 'web') from = ' from the Console';
  lines.push(`sent by @${run.senderHandle ?? '?'}${from} · ${whenWords(run.startedAt)}${run.endedAt ? ` · ended ${whenWords(run.endedAt)}` : ''}`);
  const where = [];
  if (run.repo) {
    where.push(`repo: ${run.repo}`);
    if (run.repoBranch) where.push(`branch ${run.repoBranch}`);
    if (run.prUrl) where.push(`PR ${run.prUrl}${run.settings?.pr?.draft ? ' (draft)' : ''}`);
  } else {
    where.push('works in: the Factory');
    if (run.lineBranch) where.push(`line ${run.lineBranch}`);
  }
  if (run.resultBranch) where.push(`result branch ${run.resultBranch}`);
  lines.push(where.join(' · '));
  if (run.state === 'parked' && typeof run.parked?.variable === 'string') lines.push(`parked: it goes on by itself when ${checkWords(run.parked)} (orbit formation var get ${run.formationId ?? d.formation?.id ?? '<formation>'})`);
  for (const w of Array.isArray(d.waits) ? d.waits : []) { const l = decidedWords(w); if (l) lines.push(l); } // §84.4 (0.24.1)
  const sw = settingsWords(run.settings);
  if (sw) lines.push(`settings: ${sw}`);
  const steps = Array.isArray(d.steps) ? d.steps : [];
  lines.push(steps.length ? 'steps:' : 'steps: none yet');
  steps.forEach((s, i) => {
    const time = s.to ? `${hhmm(s.from)}–${hhmm(s.to)}` : `since ${hhmm(s.from)}`;
    const commit = (s.links ?? []).find((l) => l.label === 'commit' && typeof l.url === 'string');
    const sha = commit ? commit.url.split('/').pop().slice(0, 12) : null;
    lines.push(`  ${i + 1} ${s.stepTitle ?? s.stepId}  ${s.roleName || '?'}  ${s.seatName ?? s.seatId}  ${s.outcome}  ${time}${s.summary ? `  ${s.summary.replace(/\s*\n\s*/g, ' · ')}` : ''}${sha ? `  commit ${sha}` : ''}${!sha && s.branch ? `  branch ${s.branch}` : ''}`);
  });
  const ended = ['done', 'failed', 'cancelled'].includes(run.state);
  const rt = d.resultTask;
  if (!rt) lines.push(ended ? 'result: none (the run ended without one)' : 'result: none yet');
  else {
    lines.push(`result: task ${rt.id} (${rt.state})${rt.title ? ` "${rt.title}"` : ''}`);
    if (run.landing) lines.push(`landing: ${wordsOf(LANDING_WORDS, run.landing.state) ?? run.landing.state}${run.landing.sha ? ` at ${String(run.landing.sha).slice(0, 12)}` : ''}${run.landing.why ? ` (${run.landing.why})` : ''}${run.landing.allowed === false ? " · the run's settings didn't allow it" : ''}`);
    else if (ended && run.repo && run.settings) lines.push('landing: none (the PR, if any, waits for a person)');
    if (ended) lines.push(pullLine(rt.id, mine));
  }
  return lines;
}

export async function runRun(argv) {
  const args = parseArgs(argv, { booleans: ['json'] });
  const runId = args._[0];
  if (!runId || args._.length > 1) throw new OrbitError(RUN_USAGE, { exitCode: 2 });
  const { person, stationId, mc } = await signedIn('run', args);
  let d;
  try {
    d = await mc.call('getRun', { stationId, runId });
  } catch (e) {
    if (e instanceof McError && e.code === 'not_found') {
      const { contract } = await seatAndContract(); // §93.15: the words by version
      throw new OrbitError(RUN_404_WORDS(runId, stationId, contract), { code: 'not_found', exitCode: 1, hint: 'orbit runs lists the runs you sent; --station <s> for another station' });
    }
    if (e instanceof McError && e.code === 'http_404') throw new OrbitError(RUNS_WORDS.noFormations, { code: 'mc_too_old', exitCode: 1 });
    throw e;
  }
  if (isHiddenRun(d)) { // §93.11, §93.15: a manager who may not read it
    if (args.json) console.log(JSON.stringify(d));
    else for (const l of hiddenRunLines(d)) console.log(l);
    return 0;
  }
  const { seat, contract } = await seatAndContract();
  const mine = typeof d?.run?.senderHandle === 'string' && d.run.senderHandle !== '' && d.run.senderHandle === person.handle; // §90.6
  let sent = null; // best effort: where the run was sent from (MyRunRow.via, seatId, session), for a run this person sent
  if (mine && (!contract || atLeast(contract, RUNS_MIN_CONTRACT))) {
    sent = await mc.call('listMyRuns', { stationId, filter: 'all', limit: 100 }).then((r) => (r?.runs ?? []).find((x) => x.id === d.run.id) ?? null, () => null);
  }
  if (args.json) { console.log(JSON.stringify({ ...d, ...(sent && { sent: { via: sent.via, seatId: sent.seatId, ...(sent.session && { session: sent.session }) } }) })); return 0; }
  for (const l of runDetailLines(d, { sent, seat, mine })) console.log(l);
  return 0;
}
