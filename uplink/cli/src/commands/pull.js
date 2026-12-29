// orbit pull <taskId> [--repo <path>] [--out <dir>] [--json]: bring the work home from out.bundle (§14.7).
// getResultDownload → GET to $ORBIT_HOME/tmp/<taskId>-out.bundle → verify (refs/heads/work, complete history) → own-repo full:
// local branch orbit/<taskId>; own-repo snapshot: the orbiter's commits beyond the cut point (links.base) as patches on a new
// branch orbit/<taskId>; no-repo subject: tasks/<taskId>/ copied into --out (default ./orbit-pull). The bundle file is deleted
// afterwards. Uplink never pushes to the user's origin; its one factory URL is a run result's read-only fetch (R19). The mode comes from the task, except that a
// task recorded `full` whose bundle carries a snapshot history (a resumed send switched modes; Mission Control keeps `full`) is
// pulled as a snapshot, and says so.
// §52.5 (v0.15.0): a task another identity of this device owns is conflict 2: its question and the two commands (--as-owner,
// --take-over), exit 3 (src/session.js).
// §60.8 (Uplink 0.21.7): a repo task (`repo` set: its code went to the Orbiter's attached repo, not the Factory) is pulled from
// GitHub: `git fetch` of its repoBranch into local branch orbit/<taskId>, in the clone --repo names or this folder's, through the
// clone's origin when it is that repo (the person's own GitHub access), else https://github.com/<repo>.git. A failure (no access,
// the branch not pushed yet, a local orbit/<taskId> that isn't behind it) names the repo, the branch and the repo's PR when the
// Orbiter reported one. It never asks for a Factory bundle. t-1252: a clone whose origin is another GitHub repo is refused (exit 2,
// S1); a local orbit/<taskId> the fetch can't move (its own commits, or checked out) is named as the cause (N2).
// t-1256 (S1): which repo the clone is comes from its origin as written in the config, never through insteadOf (git.js originRepo).
// §56.9 R19 (t-1742): a Formation run's result (the task `orbit inbox` lists as a result row). A repo run's is a repo task (§60.8's
// path above, unchanged). A no-repo run has no bundle: its work is the run's line, which the result task starts from
// (startFrom.branch), and that branch is fetched read-only from the Factory into local branch orbit/<taskId> of the clone --repo
// names or this folder's. Only getTask is read. A refused read or fetch says so and points to the run's page in the Console; a run
// whose steps moved no line has nothing to fetch. Accepting stays on the Desk. Never a push.
// t-1837 (R19 SHOULD-1/2, NITs): a run's task is checked first (a repo run's step task is not_a_result, exit 2, before the repo
// path); a result whose run hasn't finished (not delivered or closed) is refused, exit 2; a no-repo result is the line at its final's
// links.base, never the line's tip: the line is fetched into FETCH_HEAD only and orbit/<taskId> created or fast-forwarded to that
// commit, never forced (a diverged or checked-out one is refused, nothing moved); a refused getTask (403, 404) exits 2.
// t-1851 (V928): a repo run's result is the run at its wrap-up's formation.landHead (the head its steps ended on), never the branch as
// it stands now: the branch into FETCH_HEAD only, landHead fetched by its sha when the branch moved on or is gone, orbit/<taskId> moved
// to landHead as above. A result with no landHead (a run sent before 0.21.15, a changes round's) is pulled as before, and says so.
// §90.6 (Uplink 0.22.4, t-10255): a 404 `not_found` for the task (getTask's, exit 2, and getResultDownload's, exit 1, as before; not
// http_404, nor the session resolver's) is "There's no task t-N you can open: it isn't there, or it isn't yours. If it's a Formation
// run's result, open the run in the Console.": a crewmate's task and a run's result read alike to a seat that may not open them. A
// 403 keeps its hint.
// §93.15 (Uplink 0.23.0, t-14353): `orbit pull` brings home the sender's own results only, as the rule was. From Mission Control 0.25.0
// a crewmate's device can read the task. So for every kind of task (t-15469), before its transport and its bundle are looked at, its
// createdBy.personUid is compared with whoami's seat.personUid: another person's task is "t-12 is another person's task: only its
// sender brings its work home. Read it: orbit task show t-12", exit 2, at every version. A task with no createdBy.personUid (an old
// one) is pulled as today, with no whoami. A whoami that fails ends the pull with its own exit. The bundle path keeps
// getResultDownload's own check too (and conflict 2, §52.5).
import { rmSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { parseArgs } from '../args.js';
import { requireSeat } from '../store.js';
import { seatClient, isTaskNotFound, noTaskError, RUN_RESULT_LINE } from '../mc.js';
import { OrbitError, McError } from '../errors.js';
import { pullFullFromBundle, pullSnapshotFromBundle, pullSubjectFromBundle, bundleIsForeign, tmpDir } from '../factory.js';
import { getBundle } from '../bundle.js';
import { git, isGitRepo, repoRoot, originRepo, sameRepo } from '../git.js';
import { ownerFlags, onConflict } from '../session.js';

/** §56.9 R19: the Factory, read-only (ORBIT_FACTORY_URL stands in for it in tests). Uplink only fetches from it, never pushes. */
export const FACTORY_REPO = 'Airportels/orbit-factory';
export const factoryUrl = (env = process.env) => env.ORBIT_FACTORY_URL || `https://github.com/${FACTORY_REPO}.git`;
/** The Formation parts whose final is the run's result (56.4): the wrap-up, and a changes round's new wrap-up. */
export const RESULT_PARTS = Object.freeze(['wrapup', 'changes']);
/** 93.15: pull's words for another person's task. */
export const NOT_SENDER_WORDS = (taskId) => `${taskId} is another person's task: only its sender brings its work home. Read it: orbit task show ${taskId}`;
/**
 * 93.15: a task's work is brought home by its sender only: createdBy.personUid against whoami's seat.personUid. A task
 * with none (an old one) passes, as today; anyone else's is exit 2, not_the_sender.
 */
export async function senderCheck(mc, task, taskId = task?.id) {
  const sender = task?.createdBy?.personUid;
  if (typeof sender !== 'string' || sender === '') return;
  const w = await mc.call('whoami', {});
  const me = w?.seat?.personUid;
  if (typeof me === 'string' && me !== '' && me === sender) return;
  throw new OrbitError(NOT_SENDER_WORDS(taskId), { code: 'not_the_sender', exitCode: 2 });
}
const runPage = (task) => `the run's page in the Console (Formations, then run ${task.formation?.runId ?? '?'})`;

/**
 * §56.9 R19: `orbit pull` on a no-repo Formation result: the run's line (the result task's startFrom.branch) fetched read-only from
 * the Factory into orbit/<taskId>. A task of the run that isn't its result, or a run that moved no line, is said in words.
 */
export function pullRunResult({ task, reports, args, say }) {
  const taskId = task.id;
  const f = task.formation ?? {};
  const runId = f.runId ?? '?';
  // t-1837 (R19 SHOULD-1): checked before the repo path, so a repo run's step task is refused too, with the Desk's words for its result
  if (!RESULT_PARTS.includes(f.part)) {
    const repoWords = typeof task.repo === 'string' && task.repo
      ? ` A repo run's result is its one PR on ${task.repo}${task.repoBranch ? ` (branch ${task.repoBranch})` : ''}: it reaches your Desk, with the PR linked, when the run finishes.`
      : '';
    throw new OrbitError(`task ${taskId} is a ${f.part ?? 'Formation'} task of run ${runId}, not its result: orbit pull takes the run's result (orbit inbox lists it as a result row).${repoWords}`, { code: 'not_a_result', exitCode: 2 });
  }
  // t-1837 (R19 SHOULD-2): a result whose run hasn't finished (its wrap-up still open, or cancelled) has nothing to bring home yet
  if (!RESULT_STATES.includes(task.state)) {
    const now = task.state === 'cancelled' ? `was cancelled: run ${runId} didn't finish, so there is no result to bring home` : `is ${task.state ?? 'not finished'}: run ${runId} hasn't finished, so there is no result to bring home yet`;
    throw new OrbitError(`task ${taskId}, run ${runId}'s result, ${now}. orbit inbox lists the result as a result row when the run ends; follow the run on ${runPage(task)}`, { code: 'run_not_finished', exitCode: 2 });
  }
  if (typeof task.repo === 'string' && task.repo) { // §60.8: a repo run's result is a repo task
    // t-1851 (t-1837's choice (2), V928): pinned to the wrap-up's formation.landHead, the head the run's steps ended on, never the PR
    // branch as it stands now; a result with no landHead (a run sent before 0.21.15, or a changes round's) is pulled as today, and says so
    const landHead = f.part === 'wrapup' && SHA_RE.test(String(f.landHead ?? '')) ? f.landHead : null;
    if (landHead) return pullRepoRunAt({ task, reports, args, say, landHead });
    return pullRepoTask({ task, reports, args, say, note: `run ${runId}'s result carries no landHead (the head its steps ended on: ${f.part === 'wrapup' ? 'a run sent before 0.21.15' : `a ${f.part} round's result`}), so its branch is pulled as it stands now` });
  }
  const branch = typeof task.startFrom?.branch === 'string' && task.startFrom.branch ? task.startFrom.branch : null;
  if (!branch) {
    if (args.json) console.log(JSON.stringify({ taskId, kind: task.kind, runId: f.runId ?? null, nothing: true }));
    else console.log(`nothing to bring home: run ${runId} moved no work onto its line (no step pushed a branch). Its result is the final report: read it on the Desk, or on ${runPage(task)}`);
    return 0;
  }
  // t-1837 (SHOULD-2): the result is the line as the result's final recorded it (links.base: a wrap-up is cut from the line and never
  // moves it, 56.7), never the line's current tip, which a later round may have moved on
  const pinned = resultCommitOf(reports);
  if (!pinned) throw new OrbitError(`run ${runId}'s result (task ${taskId}) names no commit of its line ${branch} (its final report carries no links.base), and orbit pull never takes a line's current tip as a result: read the result on the Desk, or on ${runPage(task)}`, { code: 'no_result_commit', exitCode: 2 });
  const repoPath = resolve(args.repo && args.repo !== true ? String(args.repo) : process.cwd());
  if (!isGitRepo(repoPath)) throw new OrbitError(`${repoPath} is not a git repository: run orbit pull ${taskId} in one (git init makes one), or pass --repo <path to one>, to fetch run ${runId}'s line ${branch}`, { exitCode: 2 });
  const root = repoRoot(repoPath);
  const local = `orbit/${taskId}`;
  try {
    // into FETCH_HEAD only: no local ref is written by the fetch, so nothing of the person's is ever forced (R19 NIT-2, Mu3)
    git(root, ['fetch', '--no-tags', factoryUrl(), `refs/heads/${branch}`]);
  } catch (e) {
    const err = String(e.stderr || e.message || '');
    const why = err.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^hint:/.test(l)).slice(-2).join(' ');
    throw new OrbitError(`couldn't fetch run ${runId}'s line ${branch} from the Factory (${FACTORY_REPO}): ${why || 'git fetch failed'}`, {
      code: 'factory_fetch_failed', exitCode: 1,
      hint: `you need read access to ${FACTORY_REPO}, where the line must still be; or open ${runPage(task)} and accept the result on the Desk`,
    });
  }
  const tip = git(root, ['rev-parse', 'FETCH_HEAD']);
  if (git(root, ['merge-base', '--is-ancestor', pinned, tip], { allowFail: true }) === null) {
    throw new OrbitError(`run ${runId}'s line ${branch} on the Factory no longer holds the result's commit ${pinned.slice(0, 12)} (it is at ${tip.slice(0, 12)}): nothing pulled, nothing moved`, { code: 'result_commit_gone', exitCode: 1, hint: `read the result on the Desk, or on ${runPage(task)}` });
  }
  const moved = moveLocal(root, local, pinned, { runId });
  const later = tip !== pinned ? ` The line has moved on since (now ${tip.slice(0, 12)}); that later work isn't the result and wasn't pulled.` : '';
  if (moved === 'kept') say(`local branch ${local} already holds run ${runId}'s result (${pinned.slice(0, 12)}), with commits of its own on top: nothing moved.${later}`);
  else say(`pulled run ${runId}'s result from the Factory: its line ${branch} at the result's commit → local branch ${local} at ${pinned.slice(0, 12)}. Review it; accept the result on the Desk. Orbit never pushes to your origin.${later}`);
  if (args.json) console.log(JSON.stringify({ taskId, kind: task.kind, runId: f.runId ?? null, line: branch, branch: local, sha: pinned, lineTip: tip, ...(moved === 'kept' && { kept: true }), from: 'factory', repoPath: root }));
  return 0;
}

/** The states of a result whose run has finished (56.4: the run ends when its result's final is delivered; then it can be closed). */
export const RESULT_STATES = Object.freeze(['delivered', 'closed']);
const SHA_RE = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
/** The result's commit: links.base of its newest final report (the line's commit its wrap-up was cut from), or null. */
export const resultCommitOf = (reports) => [...(reports ?? [])].reverse().find((r) => r?.kind === 'final' && SHA_RE.test(r?.links?.base ?? ''))?.links.base ?? null;

/**
 * local branch `local` set to `sha`, never forced (t-1837, R19 NIT-2): created when missing, fast-forwarded when behind, left as it
 * is when it already holds `sha`. One with commits the result hasn't (diverged), or checked out where it would have to move, is
 * refused with exit 2 (t-1858, t-1854 NIT-2: a refusal, the caller's to fix, as every refusal here is), and nothing moves. → 'created' | 'moved' | 'same' | 'kept'.
 */
function moveLocal(root, local, sha, { runId }) {
  const ref = `refs/heads/${local}`;
  const now = git(root, ['rev-parse', '--verify', '-q', ref], { allowFail: true });
  if (now === null) { git(root, ['update-ref', ref, sha, '']); return 'created'; }
  if (now === sha) return 'same';
  if (git(root, ['merge-base', '--is-ancestor', sha, now], { allowFail: true }) !== null) return 'kept';
  const keep = `keep yours under another name (git branch -m ${local} ${local}-mine), then pull again`;
  if (git(root, ['merge-base', '--is-ancestor', now, sha], { allowFail: true }) === null) {
    throw new OrbitError(`your local branch ${local} (at ${now.slice(0, 12)}) has commits that run ${runId}'s result (${sha.slice(0, 12)}) hasn't: orbit pull never forces it, and nothing moved`, { code: 'local_branch_diverged', exitCode: 2, hint: keep });
  }
  const out = git(root, ['worktree', 'list', '--porcelain'], { allowFail: true }) ?? '';
  if (out.split(/\r?\n/).includes(`branch ${ref}`)) {
    throw new OrbitError(`your local branch ${local} is checked out, and run ${runId}'s result (${sha.slice(0, 12)}) is ahead of it: orbit pull doesn't move a checked-out branch, and nothing moved`, { code: 'local_branch_checked_out', exitCode: 2, hint: `switch off it (git switch -), or ${keep}` });
  }
  git(root, ['update-ref', ref, sha, now]);
  return 'moved';
}

function hinted(e, taskId) {
  if (e instanceof McError) {
    if (e.code === 'no_bundle') e.hint = `the orbiter has not uploaded out.bundle for ${taskId} yet (its final or blocked report names it); check orbit inbox`;
    if (e.code === 'bundle_gone') e.hint = `the bundle is gone (the 7-day lifecycle, or the task was closed); ask the orbiter to deliver again, or re-send the task`;
  }
  return e;
}

/**
 * getResultDownload with conflict 2's flags (§52.5), then the GET. A re-mint after a refused GET sends no flags: the first call already
 * settled the owner (as the owner, or taken over), so a second never asks again. `get` is the tests' stand-in for getBundle.
 */
export async function downloadOut({ mc, taskId, flags = {}, file, get = getBundle }) {
  const dl = await mc.call('getResultDownload', { taskId, ...flags });
  const got = await get(dl.download, file, { remint: async () => (await mc.call('getResultDownload', { taskId })).download });
  return { dl, got };
}

/** links.repoPr from the newest report that carries one (§51.4), else null. */
const repoPrOf = (reports) => [...(reports ?? [])].reverse().find((r) => typeof r?.links?.repoPr === 'string' && r.links.repoPr)?.links.repoPr ?? null;

/** §60.8: `orbit pull` on a repo task: its repoBranch from GitHub into orbit/<taskId>; never a Factory bundle. */
export function pullRepoTask({ task, reports, args, say, note = null }) {
  const taskId = task.id;
  const branch = task.repoBranch;
  const pr = repoPrOf(reports);
  const where = `${branch ?? 'its branch'} of ${task.repo}${pr ? ` (PR ${pr})` : ''}`;
  if (typeof branch !== 'string' || !branch) throw new OrbitError(`task ${taskId} goes to ${task.repo} but names no branch there yet; nothing to pull`, { exitCode: 1 });
  const repoPath = resolve(args.repo && args.repo !== true ? String(args.repo) : process.cwd());
  if (!isGitRepo(repoPath)) throw new OrbitError(`${repoPath} is not a git repository: run orbit pull ${taskId} in a clone of ${task.repo}, or pass --repo <path to one>, to fetch ${where}`, { exitCode: 2 });
  const root = repoRoot(repoPath);
  // t-1252 (S1): a clone whose origin is another GitHub repo never takes the task's branch (it would land in an unrelated history)
  const origin = originRepo(root);
  if (origin && !sameRepo(origin, task.repo)) throw new OrbitError(`${root} is a clone of ${origin}, not of ${task.repo}: run it in a clone of ${task.repo}, or pass --repo <path to one>, to fetch ${where}`, { code: 'wrong_clone', exitCode: 2 });
  const viaOrigin = !!origin;
  const from = viaOrigin ? 'origin' : `https://github.com/${task.repo}.git`;
  const local = `orbit/${taskId}`;
  const hadLocal = git(root, ['rev-parse', '--verify', '-q', `refs/heads/${local}`], { allowFail: true }) !== null;
  try {
    // t-1858 (t-1854 NIT-1): --refmap= (empty): git's opportunistic update of refs/remotes/origin/<branch> is off, so no other ref moves
    git(root, ['fetch', '--no-tags', '--refmap=', from, `refs/heads/${branch}:refs/heads/${local}`]);
  } catch (e) {
    const err = String(e.stderr || e.message || '');
    const why = err.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^hint:/.test(l)).slice(-2).join(' ');
    // t-1252 (N2): a local orbit/<taskId> the fetch can't move (it has commits of its own, or it is checked out) is the cause, not GitHub
    const stuck = hadLocal && /non-fast-forward|\[rejected\]|refusing to fetch into|checked out/i.test(err);
    const hint = stuck
      ? `your local branch ${local} already exists and git can't move it to ${branch}: it has commits of its own, or it is checked out. Switch off it, or keep it under another name (git branch -m ${local} ${local}-mine), then pull again`
      : `the branch is on GitHub once the Orbiter pushes it; you need read access to ${task.repo}${pr ? `; or open the PR: ${pr}` : ''}. Orbit never falls back to a Factory bundle for a repo task`;
    throw new OrbitError(`couldn't fetch ${where} into ${local}: ${why || 'git fetch failed'}`, { code: 'repo_fetch_failed', exitCode: 1, hint });
  }
  const sha = git(root, ['rev-parse', `refs/heads/${local}`]);
  say(`pulled ${branch} from ${task.repo}${viaOrigin ? ' (origin)' : ''} → local branch ${local} at ${sha.slice(0, 12)}. Review it, then merge it yourself or through the PR; Orbit never pushes to your origin.`);
  if (note) say(`note: ${note}.`);
  if (pr) say(`repo PR: ${pr}`);
  if (args.json) console.log(JSON.stringify({ taskId, kind: task.kind, repo: task.repo, repoBranch: branch, branch: local, sha, from: viaOrigin ? 'origin' : 'github', ...(pr && { repoPr: pr }), ...(note && { note }), repoPath: root }));
  return 0;
}

/**
 * t-1851 (V928): a repo run's result at `landHead`, the head its steps ended on (the wrap-up's formation.landHead), never the branch as it
 * stands now. The run's branch is fetched into FETCH_HEAD only; when it no longer holds landHead (moved on by force, or deleted after the
 * merge), landHead itself is fetched by its sha. orbit/<taskId> is then created or fast-forwarded to landHead, never forced (moveLocal).
 */
function pullRepoRunAt({ task, reports, args, say, landHead }) {
  const taskId = task.id;
  const runId = task.formation?.runId ?? '?';
  const branch = typeof task.repoBranch === 'string' && task.repoBranch ? task.repoBranch : null;
  const pr = repoPrOf(reports);
  const where = `run ${runId}'s result in ${task.repo} at ${landHead.slice(0, 12)}${branch ? ` (branch ${branch})` : ''}${pr ? ` (PR ${pr})` : ''}`;
  const repoPath = resolve(args.repo && args.repo !== true ? String(args.repo) : process.cwd());
  if (!isGitRepo(repoPath)) throw new OrbitError(`${repoPath} is not a git repository: run orbit pull ${taskId} in a clone of ${task.repo}, or pass --repo <path to one>, to fetch ${where}`, { exitCode: 2 });
  const root = repoRoot(repoPath);
  const origin = originRepo(root);
  if (origin && !sameRepo(origin, task.repo)) throw new OrbitError(`${root} is a clone of ${origin}, not of ${task.repo}: run it in a clone of ${task.repo}, or pass --repo <path to one>, to fetch ${where}`, { code: 'wrong_clone', exitCode: 2 });
  const viaOrigin = !!origin;
  const from = viaOrigin ? 'origin' : `https://github.com/${task.repo}.git`;
  const local = `orbit/${taskId}`;
  const lastLine = (e) => String(e?.stderr || e?.message || '').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^hint:/.test(l)).slice(-2).join(' ');
  let tip = null;
  let why = '';
  if (branch) {
    try {
      git(root, ['fetch', '--no-tags', '--refmap=', from, `refs/heads/${branch}`]); // into FETCH_HEAD only: no local ref is written, refs/remotes/origin/* included (t-1858, NIT-1)
      tip = git(root, ['rev-parse', 'FETCH_HEAD']);
    } catch (e) {
      why = lastLine(e);
    }
  }
  const has = () => git(root, ['cat-file', '-e', `${landHead}^{commit}`], { allowFail: true }) !== null;
  const onBranch = tip !== null && has() && git(root, ['merge-base', '--is-ancestor', landHead, tip], { allowFail: true }) !== null;
  if (!onBranch) {
    try {
      git(root, ['fetch', '--no-tags', '--refmap=', from, landHead]); // by its sha: the branch moved on without it, or is gone (deleted after the merge)
    } catch (e) {
      why = why || lastLine(e);
    }
  }
  if (!has()) {
    const branchNow = branch ? (tip ? `its branch ${branch} is at ${tip.slice(0, 12)} without it` : `its branch ${branch} couldn't be fetched${why ? ` (${why})` : ''}`) : 'it names no branch';
    throw new OrbitError(`couldn't fetch ${where}: ${branchNow}, and ${task.repo} didn't serve ${landHead.slice(0, 12)} itself: nothing pulled, nothing moved`, {
      code: 'result_commit_gone', exitCode: 1,
      hint: `you need read access to ${task.repo}${pr ? `; or open the PR: ${pr}` : ''}. orbit pull never takes the branch as it stands now as a run's result`,
    });
  }
  const moved = moveLocal(root, local, landHead, { runId });
  const later = tip && tip !== landHead ? ` The branch has moved on since (now ${tip.slice(0, 12)}); that later work isn't the result and wasn't pulled.` : '';
  if (moved === 'kept') say(`local branch ${local} already holds run ${runId}'s result (${landHead.slice(0, 12)}), with commits of its own on top: nothing moved.${later}`);
  else say(`pulled run ${runId}'s result from ${task.repo}${viaOrigin ? ' (origin)' : ''}: the head its steps ended on (landHead) → local branch ${local} at ${landHead.slice(0, 12)}. Review it; accept the result on the Desk. Orbit never pushes to your origin.${later}`);
  if (pr) say(`repo PR: ${pr}`);
  if (args.json) console.log(JSON.stringify({ taskId, kind: task.kind, runId, repo: task.repo, repoBranch: branch, branch: local, sha: landHead, landHead, ...(tip && { branchTip: tip }), ...(moved === 'kept' && { kept: true }), from: viaOrigin ? 'origin' : 'github', ...(pr && { repoPr: pr }), repoPath: root }));
  return 0;
}

export async function run(argv) {
  const args = parseArgs(argv, { booleans: ['json', 'as-owner', 'take-over'] });
  const taskId = args._[0];
  if (!taskId) throw new OrbitError('usage: orbit pull <taskId> [--repo <path>] [--out <dir>] [--as-owner | --take-over]', { exitCode: 2 });
  const flags = ownerFlags(args);
  const seat = requireSeat();
  const mc = seatClient(seat);
  let got;
  try {
    got = await mc.call('getTask', { taskId });
  } catch (e) {
    // §56.9 R19: a refused read says so; a run's result can still be seen and accepted in the Console and on the Desk
    if (e instanceof McError && [403, 404].includes(e.status)) {
      e.exitCode = 2; // t-1837 (R19 NIT-1): a refused read is the caller's to fix, as every refusal here is
      if (isTaskNotFound(e)) throw noTaskError(e, taskId, { also: RUN_RESULT_LINE }); // §90.6 (t-10255): the task's own 404, exit 2 as before
      e.hint = `${e.hint ? `${e.hint}; ` : ''}if it is a Formation run's result, open the run's page in the Console (Formations) and accept it on the Desk`;
    }
    throw e;
  }
  const { task, reports } = got;
  if (!task) throw new OrbitError(`no task ${taskId}`);
  await senderCheck(mc, task, taskId); // §93.15: the sender's own, for every kind of task, before the transport and the bundle
  // §56.9 R19, t-1837 (SHOULD-1): a run's task first, a repo run's too, so its step task is refused before the repo path
  if (task.kind === 'formation' || (task.formation && typeof task.formation === 'object')) return pullRunResult({ task, reports, args, say: (m) => { if (!args.json) console.log(m); } });
  if (typeof task.repo === 'string' && task.repo) return pullRepoTask({ task, reports, args, say: (m) => { if (!args.json) console.log(m); } }); // §60.8: before any bundle check
  if (task.transport !== 'bundle') throw new OrbitError(`task ${taskId} is a v0.1 push task (no bundles); this Uplink pulls from bundles only`, { code: 'push_task', hint: 'its work branch stays in the factory; close the task with orbit close' });
  if (!task.bundles?.out) throw new OrbitError(`task ${taskId} is ${task.state} and has no out.bundle yet; nothing to pull`, { exitCode: 1 });
  const say = (m) => { if (!args.json) console.log(m); };
  // the report that claimed out.bundle (final, or blocked) carries links.base, the sha the work branch was cut from (§14.4)
  const claiming = [...(reports ?? [])].reverse().find((r) => ['final', 'blocked'].includes(r.kind) && r.links?.bundle === 'out') ?? [...(reports ?? [])].reverse().find((r) => r.kind === 'final');
  const base = claiming?.links?.base ?? null;

  const dir = tmpDir(`pull-${taskId}`);
  const file = join(dir, `${taskId}-out.bundle`);
  try {
    let got;
    try {
      ({ got } = await downloadOut({ mc, taskId, flags, file }));
    } catch (e) {
      const code = onConflict(e, 'pull', argv, { json: args.json });
      if (code !== null) return code;
      throw hinted(noTaskError(e, taskId, { also: RUN_RESULT_LINE }), taskId); // §90.6: getResultDownload's 404 for the task (90.4), exit 1 as before
    }
    say(`out.bundle: ${got.bytes} bytes (refs/heads/work = ${task.workBranch})`);
    let out;
    if (task.kind === 'ownrepo') {
      const repoPath = resolve(args.repo && args.repo !== true ? String(args.repo) : process.cwd());
      if (!isGitRepo(repoPath)) throw new OrbitError(`${repoPath} is not a git repository; pass --repo <path to project ${task.project?.name}>`, { exitCode: 2 });
      const root = repoRoot(repoPath);
      let mode = task.project?.mode ?? 'full';
      const recorded = mode;
      if (mode === 'full' && bundleIsForeign({ repoPath: root, bundle: file })) { // a resumed send switched to snapshot; the task still says full
        mode = 'snapshot';
        say(`note: Mission Control records ${taskId} as mode full, but out.bundle carries a snapshot history (the send was resumed as a snapshot); pulling it as a snapshot`);
      }
      if (mode === 'full') {
        out = pullFullFromBundle({ repoPath: root, bundle: file, taskId, workBranch: task.workBranch });
        say(`pulled ${task.workBranch} (full) → local branch ${out.branch} at ${out.sha.slice(0, 12)} (${out.newCommits} new commit${out.newCommits === 1 ? '' : 's'}). Review it, then merge it yourself; Orbit never pushes to your origin. A re-run refuses to overwrite commits of your own on ${out.branch}.`);
      } else {
        out = pullSnapshotFromBundle({ repoPath: root, bundle: file, taskId, workBranch: task.workBranch, base });
        say(`pulled ${task.workBranch} (snapshot) → ${out.applied} patch${out.applied === 1 ? '' : 'es'} applied on new branch ${out.branch} (from ${out.from.slice(0, 12)}, now ${out.sha.slice(0, 12)}; you are on it; cut point ${out.base.slice(0, 12)}${base ? '' : ', found by the Orbit-Task trailer'}). Orbit never pushes to your origin.`);
      }
      out = { ...out, mode, ...(recorded !== mode && { recordedMode: recorded }), repo: root };
    } else {
      const outDir = resolve(args.out && args.out !== true ? String(args.out) : 'orbit-pull');
      try {
        out = pullSubjectFromBundle({ bundle: file, taskId, outDir });
      } catch (e) {
        if (e?.code !== 'nothing_to_pull') throw e;
        // §53.8 (V193): a no-repo delivery with no files under tasks/<taskId>/: nothing written, exit 0
        if (args.json) console.log(JSON.stringify({ taskId, kind: task.kind, workBranch: task.workBranch, nothing: true }));
        else console.log(`nothing to bring home: ${taskId} delivered no files`);
        return 0;
      }
      say(`pulled ${task.workBranch} → ${out.outDir} (${out.files.length} file${out.files.length === 1 ? '' : 's'}: ${out.files.map((f) => f.replace(`tasks/${taskId}/`, '')).slice(0, 8).join(', ')}${out.files.length > 8 ? ', …' : ''})`);
    }
    if (task.after?.taskId) say(`stacked after ${task.after.taskId}: its work is in ${task.workBranch} too (the orbiter cut this task from it); review them together, or pull ${task.after.taskId} first`);
    if (claiming?.links?.pr) say(`factory PR: ${claiming.links.pr}`);
    if (args.json) console.log(JSON.stringify({ taskId, kind: task.kind, workBranch: task.workBranch, bundle: { bytes: got.bytes, base }, ...(task.after && { after: task.after }), ...out }));
    return 0;
  } finally {
    rmSync(dir, { recursive: true, force: true }); // the bundle file never outlives the command
  }
}
