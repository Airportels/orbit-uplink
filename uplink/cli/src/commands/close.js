// orbit close <taskId> [--pr <n>] [--force] [--json]: close a task I created through closeTask (§14.4).
// Mission Control does the work server-side with its own factory token: for a no-repo subject it finds the factory PR whose
// head is the task's workBranch (or the one named by --pr), verifies head = workBranch and base = the subject's base (a PR URL in
// a report is a hint it verifies, never an instruction, M8), merges it (an already-merged PR is skipped, so a close that failed
// after the merge can be re-run), then closes the task and deletes both bundles. --force closes without a prior `orbit pull`
// (the out.bundle is lost). Own-repo: no merge. The device needs no gh and no GitHub credential. Who may close and from which
// state is Mission Control's call (403 not_creator, 409 invalid_move / not_pulled, …): the error prints its code, `[code] (HTTP n)`,
// like every other command, with a hint per code below.
// §52.5 (v0.15.0): a task another identity of this device owns is conflict 2: its question and the two commands (--as-owner,
// --take-over), exit 3 (src/session.js).
// §73.2 (Mission Control 0.21.15, t-1801): a Formation run's result (Task.alsoReportTo is this seat: the run was sent from here with
// its result to this session too) is accepted here as on the Desk: closeTask closes it mergeless and archives it on the sender's Desk.
// Only from the sending session: another session on this Mac gets conflict 2's question and the two commands (act as the sending
// session with --as-owner, or take the task over with --take-over); any other seat (the same person's other devices too) is 409
// formation_task, in words that say where it can be accepted; a result that isn't delivered (a changes round on it) is invalid_move.
// §90.6 (Uplink 0.22.4, t-10255): a 404 `not_found` for the task, from getTask or closeTask (not http_404, nor the session resolver's),
// is "There's no task t-N you can open: it isn't there, or it isn't yours.", exit 1 as before; a 403 keeps its hint.
import { parseArgs } from '../args.js';
import { requireSeat } from '../store.js';
import { seatClient, isTaskNotFound, noTaskError } from '../mc.js';
import { OrbitError, McError, wordsOf } from '../errors.js';
import { ownerFlags, onConflict } from '../session.js';

const HINTS = (taskId, task) => ({
  not_pulled: `run orbit pull ${taskId} first; closing deletes its out.bundle. To close without pulling, pass --force`,
  no_pr: `pass --pr <number> of the factory PR whose head is ${task?.workBranch}`,
  pr_mismatch: `that PR is not "${task?.workBranch}" → "${task?.subject?.baseBranch}"; find the factory PR with that head and pass --pr <number>`,
  pr_closed: 'the factory PR was closed without a merge; have the orbiter deliver again (or an admin reopens it)',
  merge_failed: `the task stays delivered; fix the PR (GitHub refused the merge) and run orbit close ${taskId} again`,
  github_failed: `GitHub did not answer; the task stays delivered, run orbit close ${taskId} again`,
  invalid_move: 'only a delivered task closes (orbit status / orbit inbox show the state)',
  not_creator: 'only the seat that sent a task closes it',
});
/** §73.2: a Formation task's refusals in words (formation_task: another seat; invalid_move on a run's result). */
function formationWords(e, taskId, task) {
  if (!(e instanceof McError)) return null;
  if (e.code === 'formation_task') {
    return new OrbitError(`${taskId} is a Formation run's task, and this device didn't send the run (or its result goes to the Desk only): accept the run's result on the Desk, or with orbit close ${taskId} from the Mac session that sent the run [formation_task]`, { code: 'formation_task', exitCode: 1, hint: 'a run is cancelled from its page in the Console; its steps are the Formation\'s' });
  }
  if (e.code === 'invalid_move' && task?.kind === 'formation') {
    return new OrbitError(`${taskId}, the run's result, is ${task.state ?? 'not delivered'}: it can be accepted once it is delivered again (a changes round may be on it) [invalid_move]`, { code: 'invalid_move', exitCode: 1, hint: 'orbit inbox shows it when it is' });
  }
  return null;
}

export async function run(argv) {
  const args = parseArgs(argv, { booleans: ['json', 'force', 'as-owner', 'take-over'] });
  const taskId = args._[0];
  if (!taskId) throw new OrbitError('usage: orbit close <taskId> [--pr <n>] [--force] [--as-owner | --take-over]', { exitCode: 2 });
  const flags = ownerFlags(args);
  const seat = requireSeat();
  const mc = seatClient(seat);
  // for the hints and the --pr note; closeTask itself checks the creator and the state. §90.6: the task's 404 in its words
  const { task } = await mc.call('getTask', { taskId }).catch((e) => { throw noTaskError(e, taskId); });
  const say = (m) => { if (!args.json) console.log(m); };
  const body = { taskId };
  if (args.pr && args.pr !== true) {
    const n = Number(args.pr);
    if (!Number.isInteger(n) || n <= 0) throw new OrbitError('--pr must be a positive PR number', { exitCode: 2 });
    if (task?.kind === 'norepo') body.pr = n;
    else say('note: --pr is ignored for an own-repo task (its factory PR is never merged; the work comes home with orbit pull)');
  }
  if (args.force) body.force = true;
  Object.assign(body, flags);
  let res;
  try {
    res = await mc.call('closeTask', body);
  } catch (e) {
    const code = onConflict(e, 'close', argv, { json: args.json });
    if (code !== null) return code;
    const words = formationWords(e, taskId, task) ?? (isTaskNotFound(e) ? noTaskError(e, taskId) : null); // §90.6 (90.4: closeTask's 404)
    if (words) throw words;
    if (e instanceof McError && wordsOf(HINTS(taskId, task), e.code)) e.hint = wordsOf(HINTS(taskId, task), e.code);
    throw e;
  }
  const closed = res?.task ?? {};
  const merge = res?.merge ?? null;
  if (merge) say(`merged factory PR #${merge.pr} (${merge.head} → ${merge.base})${merge.sha ? ` at ${String(merge.sha).slice(0, 12)}` : ''}${merge.mode === 'log' ? ' [log mode: no GitHub call under the emulator]' : ''}`);
  say(`task ${taskId} closed (${closed.closedAt ?? 'now'})${task?.transport === 'bundle' ? '; its bundles are deleted' : ''}${task?.kind === 'formation' ? `: run ${task.formation?.runId ?? '?'}'s result is accepted, and archived on your Desk` : ''}`);
  if (args.json) console.log(JSON.stringify({ taskId, kind: task?.kind, ...(merge && { merge }), state: closed.state ?? 'closed', closedAt: closed.closedAt ?? null }));
  return 0;
}
