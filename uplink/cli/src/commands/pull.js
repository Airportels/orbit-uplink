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
import { rmSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { parseArgs } from '../args.js';
import { requireSeat } from '../store.js';
import { seatClient } from '../mc.js';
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
const runPage = (task) => `the run's page in the Console (Formations, then run ${task.formation?.runId ?? '?'})`;

/**
 * §56.9 R19: `orbit pull` on a no-repo Formation result: the run's line (the result task's startFrom.branch) fetched read-only from
 * the Factory into orbit/<taskId>. A task of the run that isn't its result, or a run that moved no line, is said in words.
 */
export function pullRunResult({ task, args, say }) {
  const taskId = task.id;
  const f = task.formation ?? {};
  if (!RESULT_PARTS.includes(f.part)) throw new OrbitError(`task ${taskId} is a ${f.part ?? 'Formation'} task of run ${f.runId ?? '?'}, not its result: orbit pull takes the run's result (orbit inbox lists it as a result row)`, { code: 'not_a_result', exitCode: 2 });
  const branch = typeof task.startFrom?.branch === 'string' && task.startFrom.branch ? task.startFrom.branch : null;
  if (!branch) {
    if (args.json) console.log(JSON.stringify({ taskId, kind: task.kind, runId: f.runId ?? null, nothing: true }));
    else console.log(`nothing to bring home: run ${f.runId ?? '?'} moved no work onto its line (no step pushed a branch). Its result is the final report: read it on the Desk, or on ${runPage(task)}`);
    return 0;
  }
  const repoPath = resolve(args.repo && args.repo !== true ? String(args.repo) : process.cwd());
  if (!isGitRepo(repoPath)) throw new OrbitError(`${repoPath} is not a git repository: run orbit pull ${taskId} in one (git init makes one), or pass --repo <path to one>, to fetch run ${f.runId ?? '?'}'s line ${branch}`, { exitCode: 2 });
  const root = repoRoot(repoPath);
  const local = `orbit/${taskId}`;
  try {
    git(root, ['fetch', '--no-tags', factoryUrl(), `refs/heads/${branch}:refs/heads/${local}`]);
  } catch (e) {
    const err = String(e.stderr || e.message || '');
    const why = err.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^hint:/.test(l)).slice(-2).join(' ');
    throw new OrbitError(`couldn't fetch run ${f.runId ?? '?'}'s line ${branch} from the Factory (${FACTORY_REPO}) into ${local}: ${why || 'git fetch failed'}`, {
      code: 'factory_fetch_failed', exitCode: 1,
      hint: `you need read access to ${FACTORY_REPO}, and a local ${local} git can move; or open ${runPage(task)} and accept the result on the Desk`,
    });
  }
  const sha = git(root, ['rev-parse', `refs/heads/${local}`]);
  say(`pulled run ${f.runId ?? '?'}'s line ${branch} from the Factory → local branch ${local} at ${sha.slice(0, 12)}. Review it; accept the result on the Desk. Orbit never pushes to your origin.`);
  if (args.json) console.log(JSON.stringify({ taskId, kind: task.kind, runId: f.runId ?? null, line: branch, branch: local, sha, from: 'factory', repoPath: root }));
  return 0;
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
export function pullRepoTask({ task, reports, args, say }) {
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
    git(root, ['fetch', '--no-tags', from, `refs/heads/${branch}:refs/heads/${local}`]);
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
  if (pr) say(`repo PR: ${pr}`);
  if (args.json) console.log(JSON.stringify({ taskId, kind: task.kind, repo: task.repo, repoBranch: branch, branch: local, sha, from: viaOrigin ? 'origin' : 'github', ...(pr && { repoPr: pr }), repoPath: root }));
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
    if (e instanceof McError && [403, 404].includes(e.status)) e.hint = `${e.hint ? `${e.hint}; ` : ''}if it is a Formation run's result, open the run's page in the Console (Formations) and accept it on the Desk`;
    throw e;
  }
  const { task, reports } = got;
  if (!task) throw new OrbitError(`no task ${taskId}`);
  if (typeof task.repo === 'string' && task.repo) return pullRepoTask({ task, reports, args, say: (m) => { if (!args.json) console.log(m); } }); // §60.8: before any bundle check (a repo run's result too)
  if (task.kind === 'formation' || (task.formation && typeof task.formation === 'object')) return pullRunResult({ task, args, say: (m) => { if (!args.json) console.log(m); } }); // §56.9 R19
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
      throw hinted(e, taskId);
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
