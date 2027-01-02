// orbit send <orbiterId> --title "…" [--brief-file f | --brief "…"] [--subject <label> | --continue <taskId> [--no-bring-files] | --repo <path>
//            --project <name> [--mode full|snapshot] [--line <branch>] [--after <taskId>] [--touches a/,b/] [--install-cmd c] [--test-cmd c])
//            [--space <spaceId>] [--secret | --only <handles> | --share <handles>] [--review-by x] [--json]
// orbit send --resume <taskId> [--repo <path>] [--json]
// orbit send --formation <name> [--repo owner/name] --title "…" [--brief-file f | --brief "…"] [--space <spaceId>] [--result here|desk]
//            [--secret | --only <handles> | --share <handles>] [--json]
// orbit send --formation <name> [--repo owner/name] [--space <spaceId>] [--result here|desk] --check [--json]
// orbit send <orbiterId> --to-repo [Owner/name] [--after <taskId> | --line <branch>] [--continue <taskId> [--no-bring-files]] --title "…"
//            [--brief-file f | --brief "…"] [--space <spaceId>] [--secret | --only <handles> | --share <handles>] [--json]
// orbit send --help
// §32.1 line 9 (v0.12.0, the manager's R1): `--space <spaceId>` names the station (a space, §25) the task lives in: createTask takes
// `spaceId` (§25.3), and without it Mission Control files the task in the sender's personal space. Its refusals read: 404 "you
// aren't in that station", 409 station_archived and too_many_open_here in words. `--json` carries the task's spaceId. The flag
// isn't `--station`, which names Mission Control's station elsewhere in the CLI (seat, slot, admin, answer, clear).
// §24 (v0.10.0): Mission Control builds every name. An own-repo send carries `base` (the line's tip on the repo's remote, after
// fetching that one branch) plus `start` (HEAD, when it isn't base: commits not yet pushed), or `start` alone in snapshot mode
// (one root commit of HEAD's tree); a subject carries its root commit as `base` (24.3, src/repo.js). The input is project
// { name, branch, repo, mode, installCmd?, testCmd? } or subject { name }, without baseBranch; the answer names baseBranch, line and
// workBranch, which are printed. The repo identity never holds a credential: user info is stripped from the remote's URL and the
// URL is never printed.
// §14.7: in.bundle is built in a throw-away repo under $ORBIT_HOME/tmp → createTask { transport: "bundle" } (the task is `sending`;
// the upload comes back minted) → PUT → confirmUpload (→ ready; Mission Control rings the assignee). The device never touches the
// factory. A failure after createTask says `orbit send --resume <taskId>`, which rebuilds the bundle, re-mints the upload
// (createUpload), PUTs and confirms; a task created before §24 (no `layout`) resumes with its §6 bundle, as before.
// §24.5: `--after <taskId>` stacks the task on one of your own tasks in the same project; `--touches a/,b/` (one comma-separated
// value: a repeated flag keeps only the last) names the folders it writes (absent: the whole repo). Mission Control's folder check
// may stack it by itself (after, auto) or refuse it (folder_busy: the ids, and both ways out). A waiting send says so.
// §41 G8 (v0.13.5): a new send checks the Orbiter first (checkPick), once every usage check has passed (the --mode and --line values
// among them, moved up from ownRepoRefs; the --subject or --project name; the --repo path) and before anything is fetched, built or
// created: listSendChoices as the signed-in person (one 10 s deadline with the token refresh). An id not among its choices is
// orbiter_not_yours, a choice with ok: false its why, each in Mission Control's words (PICK_WORDS); listSendChoices' not_allowed, and
// with --space its 404 or station_archived, are refused as today. Anything else skips the check with one note: Mission Control is
// the gate, and createTask's own refusals for these codes print the same line (withSendHints). Never on --resume.
// §56.9 (v0.20.0, t-0818): `--formation <name>` sends work to a Formation (a team of Orbiters with roles and a map, §56) instead of
// an Orbiter: createTask { formation: { name, repo? }, title, brief, spaceId? } (56.7) finds the unarchived Formation by name
// (ignoring case) and answers { runId, state: "intake" }; its orchestrator takes the work in. No Orbiter is named, nothing is built
// or uploaded. `--repo` names one of the Formation's repos as owner/name, https://github.com/owner/name (with .git or a trailing
// slash) or git@github.com:owner/name(.git); a local path and any other form are refused, as are an Orbiter id, --project,
// --subject, --after, --touches, --mode, --line, --review-by, --install-cmd, --test-cmd and --brief beside --brief-file, each before
// any call (t-0830: what a Formation send would otherwise ignore). createTask's session (§52.3) makes the
// sending session the run's ownerSession, so its items and the result ring this session. The refusals read in plain words
// (FORMATION_WORDS); with --space, its 404 and station_archived read as a normal send's.
// §60.8 (Uplink 0.21.7, Mission Control 0.21.7): `--to-repo [Owner/name]` sends the work to the Orbiter's attached repo, not the
// Factory: createTask { repo } (null with no name: the Orbiter's setting picks), no transport, nothing built or uploaded. `--after`
// (one of your own repo tasks on the same repo) or `--line` (the repo branch to start from) may come with it, never both. Inside a
// clone whose origin is the named repo (HTTPS or SSH, without regard to case), commits on HEAD that no origin/* ref holds (a
// detached HEAD's too) are refused before any call: the Orbiter starts from the repo on GitHub and would never see them. Anywhere
// else the brief goes alone. The answer's target is printed ("Goes to Owner/name (branch …)"). A Factory send to a repo_only
// Orbiter (409 repo_only) gets a hint naming --to-repo (errors.js workTargetHint).
// §73.2, §73.5 (Uplink and Mission Control 0.21.15, t-1801): a Formation send reads whoami's `contract` first (Mission Control's
// version). `--result here|desk` sends createTask's formation.resultToGround (true: the run's result is this session's task as well
// as the Desk's; false: the Desk only), only from 0.21.15: below it, exit 2 before the send, in CONTROL_WORDS.result. From 0.21.15,
// with the person's sign-in (orbit login, as orbit inbox reads items), the ready check runs before createTask: listFormations finds the
// Formation by name, checkFormationSend { formationId, repo?, spaceId?, resultToGround? } answers FormationReadiness, and the "Ready
// check" block prints the members (name · role · state · repo), where it works, the PR, where the result lands and each item. A block
// refuses before createTask (exit 2) in words naming what and who (READY_WORDS); waits print and the send goes on. `--check` prints the
// block and sends nothing (exit 0 when ok, else 1). Not signed in, another person's sign-in, Mission Control below 0.21.15 (or without
// the call), or a check that fails: one line, "ready check skipped: <why>", and the send goes on as before (--check then exits 1). The
// new refusals of the send (formation_repo_only, pick_repo, member_too_old, no_writer, self_merge_needs_gate, …) read in words
// (FORMATION_WORDS).
// §90.6 (Uplink 0.22.4, t-10255): `--resume` on a 404 `not_found` for the task (getTask, createUpload, confirmUpload; not http_404, nor
// the session resolver's) says "There's no task t-N you can open: it isn't there, or it isn't yours.", exit 1 as before.
// §93.15, §96.3, §96.4, §96.8 (Uplink 0.23.0, Mission Control 0.25.0, t-14353; R42 2.3):
// - `--secret | --only <handles> | --share <handles>`, one of the three (a comma list of handles, `@` optional), on a new send, --to-repo
//   and --formation, never with --resume (exit 2): createTask's `reading` and `readers` (93.5) at the top level, beside the title.
//   --secret is "named"; --only "named" with names; --share "space" with names. --secret takes no value (it is one of run's booleans:
//   a flag that isn't takes the next word, args.js), and --no-secret is no flag: only `=== true` counts. --only or --share with no
//   value is exit 2. The answer must hold `readableBy.reading` as sent (t-15023): while Mission Control deploys, whoami can say 0.25.0
//   while an older createTask ignores `reading`, so without it the send stops: exit 1, mc_too_old, "<id> was made without <flag>: this
//   station's Mission Control ignored it, so other people may read it", before --continue's check and before any upload. The send takes
//   such a task back itself (V1767, V1774, t-15469; takenBack): setTaskState { to: "cancelled" }, once, as the seat that made it, and the
//   same when the earlier task's files weren't taken (96.8), or no repo (60.8), base (24) or upload (14) is named. When that is refused
//   (a 4xx), or its answer has another state, the hint says that the task still stands (V1794); when no answer came, or none that can be
//   read, that it may still stand (V1813). Both name Cancel on the task's page in the Console, with its address. A run isn't taken back:
//   its page in the Console, then `orbit task reading <runId>`.
//   --json stops the same way.
// - `--continue <taskId>` (96.4), on a no-repo send and a --to-repo send: createTask's `continues`. Not with --repo (that names
//   the code: --after), --after, --formation or --resume (exit 2). The answer must hold `continues`: an older createTask
//   ignores the key, so without it the send stops (mc_too_old) and uploads nothing.
// - `--no-bring-files` (96.4, R56), beside --continue only: createTask's `bringFiles: false`, so the files sent with the earlier task
//   stay behind; its folder comes along all the same. It takes no value. Without the flag the key isn't sent: they come along. When
//   they are too many for one task (400 too_many_files with details.brought), the hint names the flag.
// - With one of these four, Mission Control's version is read first (whoami, once, with --ring-progress's own read), after the usage
//   checks and before the pick and the bundle: below 0.25.0 "<flag> needs Mission Control 0.25.0 or later (this station runs
//   <version>): nothing was sent", exit 2, mc_too_old. A whoami that fails ends the send with its own exit: only a version that was
//   read is too old. A send with none of them asks nothing more.
// - `--subject` is optional and a label only (96.3): with no --repo, --to-repo or --formation the send is a no-repo task, with or
//   without it, and the body has no `subject` when none was given (an older Mission Control's missing_subject gets a hint). The
//   root commit of a no-repo task's in.bundle names nothing (factory.js). --project, --line, --mode, --after or --touches without
//   --repo stay usage errors; --repo or --subject with no value too.
// - A flag that `orbit send` doesn't know, in any capitals, or a second loose word is exit 2 before any call, on every way and with
//   --resume (V1767, t-15469; knownInput): passed over, `--Secret` or `--secrte` would send the task open, and `--only ann, bob`
//   would drop bob. args.js still takes any flag, for every other command.
// - So is a value that would eat a flag (V1794, t-15579; typedInput): `--review-by -secret`, with any dash, sent the task open.
//   `--flag=-value` passes, and a value with a plain space after its first dash, as a list has (V1813). And --secret, --no-secret, --only
//   or --share twice or against each other: "say once who may read it" (args.js keeps the last of two, so `--only ann --only bob`
//   dropped ann).
// - So are (V1813, t-15706): a lone `-` (no way of a send reads standard input: the whole brief was "-"); one of those four right behind a
//   space that isn't the plain one, or a character that prints nothing, in the same word (a no-break space: the flag became text and the
//   task went open); and with --resume any of the four in any form (`--secret=true` was dropped without a word) and any loose word.
// - Every way's createTask gets 60 s, the function's own limit, and when its own answer never came (a timeout, a cut connection, an
//   answer that can't be read, a 5xx) the send says that the task, or the run, may be there and where to look, and with a reading flag to
//   look who may read it (104.7, V1794, t-15579; createWith). Before it says so it asks with the send's `press` alone, and sends
//   once more only where nothing was made (104.11, R66-U2B). A refusal keeps its words.
// - Every send prints `readableBy.words` when the answer has it, and --json carries `readableBy` (and `continues`, with base.sha
//   its base). A createTask 404 that names `details.taskId` is that task's, never the station's (spaceRefusal).
import { readFileSync, rmSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { parseArgs } from '../args.js';
import { requireSeat, readPerson, readSeat, isGroundSeat } from '../store.js';
import { seatClient, personClient, noTaskError, isTaskNotFound, isOverUse, consoleTaskUrl } from '../mc.js';
import { getIdToken } from '../auth.js';
import { OrbitError, McError, workTargetHint, wordsOf } from '../errors.js';
import { makeSubjectBundle, makeRepoBundle, prePushCheck, checkName, sendDir } from '../factory.js';
import { resolveSendRefs, lineFor } from '../repo.js';
import { putBundle } from '../bundle.js';
import { isGitRepo, repoRoot, isClean, originRepo, sameRepo, unpushedOnHead, githubRepoOf } from '../git.js';
import { completeSeat } from './seat.js';
import { atLeast } from './inbox.js';
import { ownName } from '../session.js';
import { pressOf } from '../send-press.js'; // §104.11 (R66-U2B)

const USAGE = 'orbit send <orbiterId> --title "…" [--brief-file f | --brief "…"] [--subject <label>] [--continue <taskId> [--no-bring-files] | --repo <path> --project <name> [--mode full|snapshot] [--line <branch>] [--after <taskId>] [--touches a/,b/]] [--space <id>] [--secret | --only <handles> | --share <handles>] [--ring-progress] | orbit send --resume <taskId> [--repo <path>] | orbit send --formation <name> [--repo owner/name] --title "…" [--brief-file f] [--space <id>]';
const FORMATION_USAGE = 'orbit send --formation <name> [--repo owner/name] --title "…" [--brief-file f | --brief "…"] [--space <id>] [--result here|desk] [--secret | --only <handles> | --share <handles>] [--check] [--json]';
export const SEND_HELP = `usage: orbit send <orbiterId> --title "…" [--continue <taskId> [--no-bring-files] | --repo <path> --project <name>] [options]
       orbit send --resume <taskId> [--repo <path>]
       orbit send --formation <name> [--repo owner/name] --title "…" [--brief-file f] [--space <id>] [--result here|desk] [--check]

  --title "…"           the task's title (≤ 120 characters)
  --brief-file <f>      the brief, from a file (or --brief "…"; default: the title)
                        Without --repo, --to-repo or --formation it is a no-repo task (research, writing, a plan): no code
                        goes along, it starts empty, and its files come back under tasks/<taskId>/
                        For a value that starts with a dash and no space after it (this or any other), write --brief=…
                        A lone - is refused: orbit send reads no standard input
  --subject <label>     a label only: it joins no tasks, and the task still starts empty (Mission Control 0.25.0)
  --continue <taskId>   go on from a delivered or closed task you can read: its folder (and the ones it carried) comes along
                        in tasks/<taskId>/ (Mission Control 0.25.0). With --to-repo too; not with --repo, --after or --formation
                        (for a repo's code, stack with --after). The files that were sent with that task come along too
  --no-bring-files      with --continue: leave the files that were sent with that task behind; its folder still comes along
  --secret              only you can read the task; others see "Secret task", its state, its Orbiter and that you sent it
  --only <handles>      only you and these people (a comma list, like kai,mo) can read it
  --share <handles>     whoever may read it in its station, and these people too
                        One of the three, with an Orbiter, --to-repo or --formation; not with --resume (Mission Control
                        0.25.0: an older one is refused before anything is sent). Without one, a task in your own station
                        is yours alone, and one in a team's station is its people's (and whoever may see all the work)
  --repo <path>         an own-repo task: the repo it works on (with --project <name>)
  --project <name>      the project's name in the station
  --mode full|snapshot  how the repo's history travels (default: the pre-push check decides)
  --line <branch>       the repo branch whose shared base the task starts from (default: the current branch)
  --after <taskId>      stack on one of your own tasks in the same project (§24.5)
  --touches a/,b/       the folders the task writes (default: the whole repo)
  --space <id>          the station (a space) the task lives in (default: your own; see orbit stations)
  --install-cmd <c>, --test-cmd <c>
  --review-by <x>       who reviews it. A handle there doesn't let them read the task: --share or --only does
  --resume <taskId>     finish an interrupted send
                        No answer to a send? Run the same command again within a day: it asks for that send first, and sends
                        only where nothing was made (Mission Control 0.30.0). Once answered, the same command is a new send
  --to-repo [Owner/name] send the work to the Orbiter's attached repo instead of the Factory (Mission Control 0.21.7):
                        no Owner/name lets the Orbiter's setting pick. Nothing is built or uploaded: the Orbiter starts from
                        the repo on GitHub, so push your work first. With --after <taskId> (your repo task on the same repo)
                        or --line <branch> (the branch to start from), or --continue <taskId> (its report's folder comes
                        along); no --subject, --repo, --project, --touches or --mode
  --formation <name>    send to a Formation (a team of Orbiters, Mission Control 0.20.0) instead of an Orbiter: its
                        orchestrator takes the work in and runs the Formation's map. No Orbiter id, --subject, --continue,
                        --no-bring-files, --project, --mode, --after, --touches, --line, --review-by, --install-cmd or --test-cmd;
                        --repo is then one of the Formation's repos, as owner/name, https://github.com/owner/name or git@github.com:owner/name.git.
                        Nothing is built or uploaded. The run's gates and questions come to your inbox; a run's result comes
                        to your Desk, and to this session when the Formation (or --result here) says so (a ring, and orbit
                        inbox lists it: orbit pull <taskId> brings the work home; accept it on the Desk, or with orbit close
                        <taskId> from this session)
  --result here|desk    with --formation (Mission Control 0.21.15): here makes the run's result this session's task as well
                        as the Desk's; desk sends it to the Desk only. Without it, the Formation's own setting decides
  --check               with --formation (Mission Control 0.21.15, signed in): print the ready check (who is on the team, where
                        it works, the PR, where the result lands, what blocks or waits) and send nothing; exit 0 when ready.
                        Every Formation send runs the same check first: a block stops it before anything is sent
  --ring-progress       ring this session on the Orbiter's progress reports too, not only on its final or blocked one
                        (Mission Control 0.22.1; at most one progress ring every 5 minutes). To follow progress, send with it
                        and arm orbit watch; never poll orbit inbox. Not with --formation or --resume
  --json                one JSON line: the task, its branches, its spaceId and the bundle (with --formation: the run), and
                        readableBy (who can read it) and continues when Mission Control answers them

  The Orbiter is checked before anything is built: one you hold (orbit orbiters), the station's own, or the web default.
`;
const s12 = (sha) => String(sha).slice(0, 12);

/** The first line of a no-repo send (96.3): no code goes along. */
export const NO_REPO_LINE = (b) => `a no-repo task: no code goes along; in.bundle holds one root commit (README.md, ${s12(b.sha)}, ${b.size} bytes)`;
/** in.bundle for a spec: { kind: "norepo" } or { kind: "ownrepo", project: { name, mode }, repoPath, refs? }. */
function buildBundle(spec, out, say) {
  if (spec.kind === 'norepo') {
    const b = makeSubjectBundle({ out }); // 96.3 (t-14353): the root commit names nothing
    say(NO_REPO_LINE(b));
    return b;
  }
  const b = makeRepoBundle({ repoPath: spec.repoPath, mode: spec.project.mode, name: spec.project.name, out, refs: spec.refs ?? null });
  if (!spec.refs) say(`project ${spec.project.name}: in.bundle in ${b.mode} mode (${s12(b.sha)}${b.snapshotOf ? `, snapshot of ${s12(b.snapshotOf)}` : ''}, ${b.size} bytes)`);
  else if (b.mode === 'snapshot') say(`project ${spec.project.name}: in.bundle in snapshot mode (start ${s12(b.sha)}, snapshot of ${s12(b.snapshotOf)}, ${b.size} bytes; the shared base is not read)`);
  else {
    const r = spec.refs;
    const from = r.remote ? `${r.remote}/${r.branch}` : `${r.branch} (no remote: base is HEAD)`;
    say(`project ${spec.project.name}: in.bundle in full mode (base ${s12(b.sha)} from ${from}${b.start ? `, start ${s12(b.start)} = HEAD, ahead of it` : ''}; ${b.size} bytes)`);
  }
  return b;
}

/** --line, the pre-push check and §24.3's refs for an own-repo send → { mode, refs }. `resumed`: the task that a resume goes on with. */
function ownRepoRefs({ root, args, say, line = null, mode: given = null, resumed = null }) {
  const check = prePushCheck(root, 'HEAD');
  const mode = given ?? (args.mode && args.mode !== true ? String(args.mode) : check.mode);
  if (!['full', 'snapshot'].includes(mode)) throw new OrbitError('--mode must be full or snapshot', { exitCode: 2 });
  if (mode === 'full' && check.mode === 'snapshot') {
    if (resumed) throw new OrbitError(`this task was sent in full mode, but the repo now fails the pre-push check (${check.reasons.join('; ')})`, { exitCode: 2, hint: `${CANCEL_ON_PAGE(resumed)}. Then send again: it goes in snapshot mode` });
    throw new OrbitError(`--mode full refused: ${check.reasons.join('; ')}`, { exitCode: 2, hint: 'use --mode snapshot (or leave --mode out)' });
  }
  if (check.mode === 'snapshot' && mode === 'snapshot' && !args.mode && !given) say(`pre-push check: switching to snapshot mode (${check.reasons.join('; ')})`);
  const refs = resolveSendRefs({ repoPath: root, line: line ?? (args.line && args.line !== true ? String(args.line) : null), mode });
  if (refs.fetchWarning) say(`note: ${refs.fetchWarning}`);
  return { mode, refs };
}

/** R66-U2D: a call of a task that is made already. Told to wait (§75.5), it throws the line, so that what goes on with the task is named beside it. */
const ofMade = (mc, fn, taskId, more = {}) => mc.call(fn, { taskId }, { ...more, overUse: 'throw' });
/** The task itself, when a refusal has to be told from a send that went through; null when it can't be read, and a wait is said. */
const readOf = (mc, taskId) => ofMade(mc, 'getTask', taskId).then((x) => x?.task, (e) => { if (isOverUse(e)) process.stderr.write(`orbit: ${e.message}\n`); return null; });

/** confirmUpload, asked once more when its answer never came (it answers `already` for a task it has made ready); `unconfirmed` on the error when the second try can't tell either. */
async function confirmed(mc, taskId, say) {
  try {
    const conf = await ofMade(mc, 'confirmUpload', taskId);
    if (conf && typeof conf === 'object') return conf; // a 200 with a page is no answer
  } catch (e) {
    if (!isLost(e)) throw e;
  }
  say('no answer to the confirm; asking once more');
  try {
    const conf = await ofMade(mc, 'confirmUpload', taskId, { timeoutMs: SEND_MS });
    if (!conf || typeof conf !== 'object') throw new OrbitError("confirmUpload: Mission Control's answer can't be read", { code: 'bad_answer', exitCode: 1 });
    return conf;
  } catch (e) {
    e.unconfirmed = true;
    if (e.code !== 'invalid_state') throw e;
    const task = await readOf(mc, taskId);
    if (!task?.bundles?.in || task.state === 'cancelled') throw e;
    return { task, already: true }; // its Orbiter has claimed it already: the first one went through
  }
}

/** What goes on with a task whose upload or confirm failed. */
const goOn = (taskId, resumeWith, e) => (e.unconfirmed ? `Task ${taskId} may be sent: ${resumeWith} says so, or uploads again` : `Task ${taskId} is still "sending": run ${resumeWith} to upload again`);

async function uploadAndConfirm({ mc, taskId, upload, file, say }) {
  const remint = async () => {
    say('the upload URL was refused or the network failed once; minting a fresh one');
    return (await ofMade(mc, 'createUpload', taskId)).upload;
  };
  const put = await putBundle(upload, file, { remint });
  say(`in.bundle uploaded (${put.bytes} bytes); confirming…`);
  return { put, conf: await confirmed(mc, taskId, say) };
}

function print(result, args) {
  if (args.json) { const { task, ...rest } = result; console.log(JSON.stringify({ ...rest, ...(task?.after && { after: task.after }) })); return; }
  console.log(`task ${result.taskId} ${result.resumed ? 'resumed and ' : ''}sent to ${result.orbiterId}: "${result.title}"`);
  if (result.spaceId) console.log(`station (space): ${result.spaceId}`);
  if (wordsLine(result.readableBy)) console.log(wordsLine(result.readableBy)); // §93.15
  console.log(`bundle: ${result.bundle.mode}, ${result.bundle.size} bytes, tip ${s12(result.bundle.tip)}${result.bundle.start && result.bundle.start !== result.bundle.tip ? `, start ${s12(result.bundle.start)}` : ''} (confirmed; the orbiter lands it on ${result.base.branch})`);
  if (result.continues) console.log(continuesLine(result.continues)); // §96.4
  if (result.layout === 2) {
    console.log(`baseBranch: ${result.baseBranch}`);
    console.log(`line: ${result.line}`);
  }
  for (const l of stackLines(result.task, result.waitsOn)) console.log(l);
  if (result.ringProgress) console.log(RING_PROGRESS_LINE); // §75.6
  console.log(`taskId: ${result.taskId}`);
  console.log(`workBranch: ${result.workBranch}`);
  if (result.ring) console.log(result.ring.ok ? `ring: ok (${result.ring.target}${result.ring.mode ? `, ${result.ring.mode}` : ''})` : `ring: failed (${result.ring.error}); the orbiter will see the task on its next poll`);
  console.log('next: arm `orbit watch` as a background command (skill orbit-watch); it exits when the orbiter reports.');
}

/** §25.3's refusals of `--space` (§32.1 line 9), in words: → an OrbitError, or null when `e` isn't one of them. */
function spaceRefusal(e, { space, after }) {
  if (!(e instanceof McError) || !space) return null;
  if (e.code === 'not_found' && typeof e.details?.taskId === 'string') return null; // §96.5 (t-14353): a task's 404 (--continue's), never the station's
  const words = wordsOf({
    not_found: [`you aren't in that station: ${space} isn't a station (a space) of yours`, 'see orbit stations for the ones you are in'],
    station_archived: [`that station is archived: ${space} takes no new tasks`, 'send it to another station (orbit stations), or leave --space out for your own'],
    too_many_open_here: [`you have too many open tasks in that station: ${space} is at its limit (maxOpen)`, 'close or cancel one of your tasks there first, or send it to another station'],
  }, e.code);
  if (!words) return null;
  if (e.code === 'not_found' && after && !/space/i.test(e.message)) return null; // --after's 404 (a task of yours), not the space's
  return new OrbitError(words[0], { code: e.code, exitCode: 1, hint: words[1] });
}

/**
 * §41 G8: the pick's refusals in Mission Control's words, one table (a listSendChoices choice carries only its `why` code), so a
 * refusal for an orbiter seat of the station reads the same whichever side caught it: code → [words(id, pool), hint]. The words are
 * §30's, unchanged (G3; orbiter_not_yours is G3's device template, byte for byte). account_held never names the account.
 */
export const PICK_WORDS = Object.freeze({
  orbiter_not_yours: [(id) => `${id} isn't an Orbiter you may send to here: send to one you hold (the Console's Orbiter page lists them), the space's own Orbiter, or the web default where the space has none`, 'see orbit orbiters for the Orbiters you hold'],
  account_held: [(id) => `${id}'s cloud account is on hold: it finishes what it's on and takes no new tasks until an admin releases it`, 'send to another of yours (orbit orbiters)'],
  pool_paused: [(id, pool) => `${id} runs on the ${pool} pool, which is paused: it takes no new tasks until an admin resumes it`, 'send to another of yours (orbit orbiters)'],
  orbiter_not_connected: [(id) => `your Orbiter ${id} isn't connected (no doorbell, or it has never run): start it, or pick another`, 'see orbit orbiters'],
  station_orbiter_gone: [() => "this station's Orbiter is no longer available; a manager picks another in its settings", 'send to one you hold (orbit orbiters)'],
  no_default_orbiter: [(id) => `the web default orbiter ${id} is gone or retired: an admin sets another (setWebConfig)`, 'send to one you hold (orbit orbiters)'],
  no_doorbell: [(id) => `orbiter ${id} has no doorbell registered: it must call heartbeat with { doorbell: { repo, pr } } before it can be rung`, 'see orbit orbiters'],
});
/** G8's skip: the one note, when the check can't be run (Mission Control checks anyway). */
export const PICK_SKIP_NOTE = 'note: Mission Control checks the Orbiter when the task is created';
const PICK_CHECK_MS = 10_000;

/** A local refusal of the pick: Mission Control's words, ending ` [<code>]` as its own do (mc.js), exit 1. */
function pickRefusal(code, id, pool) {
  const [words, hint] = wordsOf(PICK_WORDS, code) ?? [(x) => `${x} can't take a task now (${code})`, 'see orbit orbiters'];
  return new OrbitError(`${words(id, pool)} [${code}]`, { code, exitCode: 1, hint });
}

/**
 * §41 G8: the Orbiter the sender picked, checked as Mission Control will (listSendChoices { stationId, spaceId? }, the pick it runs,
 * G4) before anything is fetched, built or created. Throws on a refusal; prints the skip note (say) and returns when it can't ask:
 * no person.json (or one that can't be read), another person's seat, no token, or any answer but a refusal (it never refuses without
 * Mission Control's answer).
 */
async function checkPick({ seat, orbiterId, space, say }) {
  let answer;
  try {
    const person = readPerson(); // in the try: a person.json that isn't valid JSON (bad_store_file) is a skip, as none is
    if (!person || (seat.handle && seat.handle !== person.handle)) { say(PICK_SKIP_NOTE); return; }
    const until = Date.now() + PICK_CHECK_MS; // one deadline: the token refresh and the call
    const token = await getIdToken({ timeoutMs: PICK_CHECK_MS });
    const left = until - Date.now();
    if (left <= 0) { say(PICK_SKIP_NOTE); return; }
    answer = await personClient(token, { timeoutMs: left }).call('listSendChoices', { stationId: seat.stationId, ...(space !== undefined && { spaceId: space }) });
  } catch (e) {
    if (e instanceof McError && e.code === 'not_allowed') throw e; // the permission hint, as it is
    if (space !== undefined && e instanceof McError && (e.code === 'not_found' || e.code === 'station_archived')) throw spaceRefusal(e, { space });
    say(PICK_SKIP_NOTE);
    return;
  }
  const choices = Array.isArray(answer?.choices) ? answer.choices : null;
  if (!choices) { say(PICK_SKIP_NOTE); return; }
  const c = choices.find((x) => x?.id === orbiterId);
  if (!c) throw pickRefusal('orbiter_not_yours', orbiterId); // any id not listed, a typo included (createTask: bad_assignee)
  if (c.ok === false) throw pickRefusal(typeof c.why === 'string' && c.why ? c.why : 'unknown', orbiterId, c.pool);
}

/** createTask's §24 refusals, with what to do next (the codes and details are Mission Control's, §24.2, 24.5, 24.6); §41's pick
 *  refusals as one line in Mission Control's words, as the check prints them. */
function withSendHints(e, { after, space, orbiterId, cont, noSubject = false }) {
  const earlier = continuesRefusal(e, cont); // §96.5, §96.7: before the station's words (the 404 names the earlier task)
  if (earlier) return earlier;
  const words = spaceRefusal(e, { space, after });
  if (words) return words;
  if (!(e instanceof McError)) return e;
  if (readersHint(e)) { e.hint = readersHint(e); return e; } // §93.8
  if (noSubject && isMissingSubject(e)) { e.hint = MISSING_SUBJECT_HINT; return e; } // §96.3: an older Mission Control
  if (wordsOf(PICK_WORDS, e.code)) { // §41 G8: Mission Control's message as it came, without the `createTask:` prefix and the HTTP status
    const message = typeof e.body === 'object' && typeof e.body?.error?.message === 'string' ? e.body.error.message : e.message;
    return new OrbitError(`${message} [${e.code}]`, { code: e.code, exitCode: 1, hint: wordsOf(PICK_WORDS, e.code)[1] });
  }
  const d = (e.body && typeof e.body === 'object' ? e.body.error?.details : null) ?? {};
  const ids = Array.isArray(d.taskIds) ? d.taskIds : [];
  switch (e.code) {
    case 'too_many_files': if (cont && Number.isInteger(d.brought)) e.hint = NO_BRING_HINT(cont); break; // §96.4: the files that came along with --continue
    case 'folder_busy':
      e.hint = `your busy task${ids.length === 1 ? '' : 's'} ${ids.join(', ')} write${ids.length === 1 ? 's' : ''} the same folders on this line. Stack on one with --after <id> (${ids.join(' or ')}), or narrow --touches to folders ${ids.length === 1 ? 'it does' : 'they do'} not write`;
      break;
    case 'repo_registered': e.hint = `this repo is the station's project "${d.project}": send with --project ${d.project}`; break;
    case 'project_taken': e.hint = `"${d.project}" already names another repo (or a no-repo subject) in this station: pick another --project`; break;
    case 'line_clash': e.hint = `line "${d.line}" of this project already comes from another branch of the repo: send from that branch, or name another with --line`; break;
    case 'orbiter_too_old':
      if (broughtTooOld(e, cont)) e.hint = NO_BRING_HINT(cont); // §101.4: only the files that came along ask for 0.22.5
      else e.hint = 'that orbiter runs an Uplink below 0.10.0 and cannot take a task on a shared base: it updates at its next session start; send to another orbiter meanwhile';
      break;
    case 'bad_after': e.hint = '--after names one of your own full-mode own-repo tasks in the same project, not cancelled'; break;
    case 'not_found': if (after) e.hint = `--after ${after}: no such task of yours`; break;
    case 'bad_touches': e.hint = 'one comma-separated value of folder prefixes relative to the repo root, each ending in /, like --touches console/,docs/'; break;
    case 'repo_only': e.hint = workTargetHint(e.code, e.body, { orbiterId }); break; // §60.8: a Factory pick to a repo_only Orbiter
    default: break;
  }
  return e;
}

// ── §93.15, §96 (Uplink 0.23.0, Mission Control 0.25.0, t-14353): who may read it, --continue, the subject a label ──
export const S93_MIN_CONTRACT = '0.25.0';
/** 93.15's refusal below 0.25.0, naming the flags given: "--secret needs Mission Control 0.25.0 or later (this station runs 0.24.10): nothing was sent". */
export const S93_WORDS = (flags, contract) => `${listWords(flags)} ${flags.length === 1 ? 'needs' : 'need'} Mission Control ${S93_MIN_CONTRACT} or later (this station runs ${contract ?? 'one that names no contract'}): nothing was sent`;
/** 96.3: --subject with no --continue. */
export const SUBJECT_LABEL_LINE = '--subject is a label only: this task starts empty. To go on from an earlier task, use --continue <taskId>.';
/** 96.3: an older Mission Control's refusal of a no-repo send with no subject. */
export const MISSING_SUBJECT_HINT = `this station's Mission Control runs a contract below ${S93_MIN_CONTRACT}, where a no-repo task needs a subject: send again with --subject <name>`;
const isMissingSubject = (e) => e instanceof McError && e.status === 400 && (e.code === 'missing_subject' || (e.code === 'bad_request' && /subject/i.test(e.message)));
/** 96.4, 104.7: a send's createTask gets the function's own limit, not the client's 15 s (with --continue it makes about nine calls to GitHub). */
export const SEND_MS = Number(process.env.ORBIT_TEST_CONTINUE_MS) > 0 ? Number(process.env.ORBIT_TEST_CONTINUE_MS) : 60_000;
/** 104.7, 93.15 (V1794): a send whose own answer never came (`how`): what may be there, and where to look. `orbit inbox` doesn't list a
 *  run that asks for nothing yet, so a run's words name `orbit runs`. `reading`: with one of 93.15's flags, whose task may be open. */
export const NO_ANSWER_WORDS = (how, { run = false, reading = false } = {}) => `${how}: the ${run ? 'run' : 'task'} may be there: look in ${run ? 'orbit runs' : 'orbit inbox'} before you send again${reading ? ', and look who may read it' : ''}`;
export const READERS_MAX = 20;
/** readableBy.words (93.5), when the answer has them, else null. */
export const wordsLine = (rb) => (rb && typeof rb === 'object' && typeof rb.words === 'string' && rb.words.trim() ? rb.words.trim() : null);
/** 96.4: the line after a send that goes on from an earlier task: "goes on from t-12: its files are in tasks/t-12/", and
 *  how many of the files sent with it came along (`files`: absent with --no-bring-files, or when it had none). */
export const continuesLine = (c) => {
  const brings = Array.isArray(c?.brings) && c.brings.length ? c.brings.filter((x) => typeof x === 'string') : [c?.taskId];
  const n = Number.isInteger(c?.files) && c.files > 0 ? c.files : 0;
  return `goes on from ${c?.taskId}: its files are in ${listWords(brings.map((id) => `tasks/${id}/`))}${n ? `, and ${n} ${n === 1 ? 'file' : 'files'} sent with it came along` : ''}`;
};
/**
 * 93.15: `--secret | --only <handles> | --share <handles>` → { flag, part: { reading, readers? } }, or null when none is given. Only
 * `--secret === true` counts (--no-secret is false); a value after it, two of the three, or --only / --share with no handle are exit 2.
 */
export function readingOf(args, usage = USAGE) {
  const u = (m) => new OrbitError(`${m}\nusage: ${usage}`, { exitCode: 2 });
  if (args.secret !== undefined && typeof args.secret !== 'boolean') throw u(`--secret takes no value (got ${JSON.stringify(String(args.secret))}): only you can read the task`);
  const given = [...(args.secret === true ? ['--secret'] : []), ...['only', 'share'].filter((f) => args[f] !== undefined).map((f) => `--${f}`)];
  if (!given.length) return null;
  if (given.length > 1) throw u(`give one of --secret, --only and --share, not ${listWords(given)}: --secret is you alone, --only you and the people named, --share the task's station and the people named`);
  const flag = given[0];
  if (flag === '--secret') return { flag, part: { reading: 'named' } };
  const f = flag.slice(2);
  const raw = args[f] === true ? '' : String(args[f]);
  const handles = [...new Set(raw.split(',').map((x) => x.trim().replace(/^@/, '').toLowerCase()).filter(Boolean))];
  if (!handles.length) throw u(`${flag} needs the handles of the people who may read it, as one comma list (like kai,mo)`);
  const bad = handles.filter((x) => !/^[a-z0-9][a-z0-9._-]*$/.test(x));
  if (bad.length) throw u(`${flag}: ${bad.map((x) => JSON.stringify(x)).join(', ')} ${bad.length === 1 ? "isn't a handle" : "aren't handles"}: give one comma list of handles (like kai,mo)`);
  if (handles.length > READERS_MAX) throw u(`${flag} names at most ${READERS_MAX} people (it names ${handles.length})`);
  return { flag, part: { reading: f === 'only' ? 'named' : 'space', readers: handles } };
}
/** 96.4: `--continue <taskId>` → the id, or undefined without the flag; no value, or one that isn't a task id, is exit 2. */
export function continueOf(args, usage = USAGE) {
  if (args.continue === undefined) return undefined;
  const v = args.continue === true ? '' : String(args.continue).trim();
  if (!v) throw new OrbitError(`--continue needs the id of a delivered or closed task you can read, like t-12\nusage: ${usage}`, { exitCode: 2 });
  if (!/^t-\d+$/.test(v)) throw new OrbitError(`--continue ${v} isn't a task id: give one like t-12\nusage: ${usage}`, { exitCode: 2 });
  return v;
}
/** 96.4 (R56): `--no-bring-files` → true, or false without it; with a value, or without --continue (`cont`), it is exit 2. */
export function noBringOf(args, cont, usage = USAGE) {
  const v = args['no-bring-files'];
  if (v === undefined) return false;
  if (v !== true) throw new OrbitError(`--no-bring-files takes no value: it leaves the files that were sent with the earlier task behind\nusage: ${usage}`, { exitCode: 2 });
  if (cont === undefined) throw new OrbitError(`--no-bring-files goes with --continue <taskId>: it leaves the files that were sent with that task behind\nusage: ${usage}`, { exitCode: 2 });
  return true;
}
/** 96.4: createTask's too_many_files when files came along with --continue (details.brought), and its orbiter_too_old for them. */
export const NO_BRING_HINT = (cont) => `send again with --no-bring-files to leave the files that were sent with ${cont} behind (its folder still comes along)`;
/** 101.4 step 3: createTask refuses an Orbiter that can't fetch the files that came along with --continue (`cont`): below 0.22.5. */
const broughtTooOld = (e, cont) => cont !== undefined && e.code === 'orbiter_too_old' && e.body?.error?.details?.needs === '0.22.5';
/** 96.4's usage refusals beside --after: both say where the task starts. */
const CONTINUE_AFTER = '--continue and --after both say where the task starts: --continue brings an earlier task\'s files, --after starts from its code (a repo task\'s branch). Give one';
/**
 * Mission Control's version, read once (whoami) for the flags that need one: --ring-progress (0.22.1) and 93.15's and 96.4's (0.25.0),
 * after the usage checks and before the pick and the bundle. A send with none of them asks nothing. A whoami that fails ends the send
 * with its own exit (t-4131: an unread version isn't an older one); only a version that was read is mc_too_old, exit 2.
 * → createTask's ringProgress part ({} or { ringProgress: true }).
 */
async function contractGate(mc, args, flags) {
  const ring = args['ring-progress'] === true;
  if (!ring && !flags.length) return {};
  let w;
  try {
    w = await mc.call('whoami', {});
  } catch (e) {
    e.message = `${listWords([...(ring ? ['--ring-progress'] : []), ...flags])}: Mission Control's version couldn't be read, so nothing was sent (${e.message})`;
    throw e;
  }
  const contract = typeof w?.contract === 'string' ? w.contract : null;
  if (ring && !atLeast(contract, RING_PROGRESS_MIN_CONTRACT)) throw new OrbitError(RING_PROGRESS_WORDS(contract), { code: 'mc_too_old', exitCode: 2 });
  if (flags.length && !atLeast(contract, S93_MIN_CONTRACT)) throw new OrbitError(S93_WORDS(flags, contract), { code: 'mc_too_old', exitCode: 2 });
  return ring ? { ringProgress: true } : {};
}
/** 96.5, 96.7: --continue's refusals → an OrbitError in Mission Control's words, or null. The earlier task's 404 (details.taskId)
 *  says so, never "you aren't in that station"; cant_continue prints Mission Control's words. */
function continuesRefusal(e, cont) {
  if (!(e instanceof McError) || !cont) return null;
  const d = e.details ?? {};
  if (e.status === 404 && e.code === 'not_found' && typeof d.taskId === 'string') {
    return new OrbitError(`There's no task ${d.taskId} you can open: it isn't there, or it isn't yours to read. [not_found]`, { code: 'not_found', exitCode: 1 });
  }
  if (e.code === 'cant_continue') {
    const m = typeof e.body?.error?.message === 'string' && e.body.error.message ? e.body.error.message : `${d.taskId ?? cont} can't be gone on from (${d.why ?? 'cant_continue'}).`;
    return new OrbitError(`${m} [cant_continue]`, { code: 'cant_continue', exitCode: 1 });
  }
  return null;
}
/** 93.8's bad_readers → a hint naming the handles that aren't in the station, else null. */
function readersHint(e) {
  if (!(e instanceof McError) || e.code !== 'bad_readers') return null;
  const hs = Array.isArray(e.details?.handles) ? e.details.handles.filter((x) => typeof x === 'string') : [];
  return hs.length ? `${listWords(hs.map((x) => `@${x}`))} ${hs.length === 1 ? "isn't" : "aren't"} in this station: name people who are (the Console's People page lists them)` : 'name at most 20 people who are in this station, by their handles';
}
/** The answer's fields of 93.5 and 96.4, as a send keeps them for --json. */
const readingAnswer = (created) => ({ ...(created?.readableBy && typeof created.readableBy === 'object' && { readableBy: created.readableBy }), ...(created?.continues && typeof created.continues === 'object' && { continues: created.continues }) });
/** No answer of its own came back: a timeout, a cut connection, a 5xx. A refusal (4xx) and a call that never left this device are none. */
const isLost = (e) => e instanceof McError && !e.neverLeft && !(e.status > 0 && e.status < 500);
const isMade = (x, run) => Boolean(x && typeof x === 'object' && (x.taskId || (run && x.runId)));
/** 104.11: after this, the same command typed again is safe: this Mission Control knows a press. */
export const AGAIN_WORDS = 'Or run the same command again: it asks for this very send first, so it makes no second one';
const ENDED = ['cancelled', 'closed', 'done', 'failed']; // a send that somebody has dealt with since: the command typed again is a new one
/**
 * createTask of every way of a send (104.11, R66-U2B): one press, one task. The id is made and kept before the request (send-press.js). When
 * the send's own answer never comes, or can't be read, it asks with the press alone: that makes nothing at any Mission Control. What the
 * press made is the answer (`already`); "nothing" (404) sends once more, the same press; any other answer, as an older Mission Control's
 * 400, says nothing, and the send ends in 104.7's words, as before. `tip`: the bundle's, so that other commits are another send.
 */
async function createWith(mc, body, { run = false, tip = null } = {}) {
  const say = (line) => process.stderr.write(`${line}\n`); // --json's stdout stays one object
  const lost = (how, code, known) => Object.assign(new OrbitError(NO_ANSWER_WORDS(how, { run, reading: body.reading !== undefined }), { code, exitCode: 1 }), known && one.hold() && { hint: AGAIN_WORDS }); // no promise where the id can't be kept
  const one = pressOf(body, tip);
  /** → what the press made, null (nothing), or undefined (it can't be told). After a lost answer a `too_many_calls` says its line here, and the send's own words follow. */
  const asked = (after = false) => mc.call('createTask', { press: one.press }, { timeoutMs: Math.min(SEND_MS, 15_000), ...(after && { overUse: 'throw' }) }).then((x) => (isMade(x, run) ? x : undefined), (e) => { if (after && isOverUse(e)) say(`orbit: ${e.message}`); return isTaskNotFound(e) ? null : undefined; }); // that 404 alone: not a missing function's, a proxy's page or the session's
  const there = (x) => { say(`${x.taskId ?? x.runId} is there already (${x.state}): it was made by this send, whose answer was lost`); one.done(); return x; };
  /** One request → its answer, or the error of an answer that never came; a refusal is thrown. */
  const send = async () => {
    try {
      const x = await mc.call('createTask', { ...body, press: one.press }, { timeoutMs: SEND_MS });
      return isMade(x, run) ? { x } : { how: "Mission Control's answer to the send can't be read", code: 'bad_answer' };
    } catch (e) {
      if (!isLost(e)) throw e; // the id stays kept: a wait or a wrong key says nothing of a send before this one
      if (e.timedOut) return { how: `Mission Control didn't answer the send within ${Math.round(SEND_MS / 1000)} s`, code: e.code };
      return { how: e.status > 0 ? `Mission Control can't say whether the send went through (${e.message})` : `Mission Control's answer to the send was lost on the way (${e.why})`, code: e.code };
    }
  };
  let known = false;
  if (one.again) {
    const was = await asked();
    if (was && !ENDED.includes(was.state)) return there(was);
    if (was) one.fresh();
    known = was !== undefined;
  }
  for (let n = 1; ; n++) {
    const got = await send();
    if (got.x?.already && one.again && ENDED.includes(got.x.state)) { one.fresh(); n = 0; continue; } // the question before it had no answer: the send brings what it would have said
    if (got.x?.already) return there(got.x);
    if (got.x) { one.done(); return got.x; }
    const was = n === 1 ? await asked(true) : undefined;
    if (was) return there(was);
    known ||= was === null;
    if (was !== null) throw lost(got.how, got.code, known);
    say('no answer to the send, and nothing was made by it: sending once more');
  }
}
/**
 * §93.15 (t-15023): a send with --secret, --only or --share whose answer doesn't hold readableBy.reading as sent. While Mission Control
 * deploys, whoami can say 0.25.0 while an older createTask ignores `reading`: then stop, exit 1, mc_too_old. Only the reading is
 * compared, never the names (Mission Control refuses an unknown one and drops the sender's own). → the error, or null; its hint is the
 * caller's (takenBack for a task, the run's own words for a run).
 */
function readingNotTaken(id, reading, created) {
  if (!reading || created?.already) return null; // 104.11: a send found again was taken as sent; who may read it now may have been changed since
  const by = created?.readableBy;
  if (by && typeof by === 'object' && by.reading === reading.part.reading) return null;
  return new OrbitError(`${id} was made without ${reading.flag}: this station's Mission Control ignored it, so other people may read it`, { code: 'mc_too_old', exitCode: 1 });
}
/** The reading flag as given again, for `orbit task reading <id> …`: --secret, or --only / --share with the handles. */
const readingFlag = (reading) => `${reading.flag}${reading.part.readers ? ` ${reading.part.readers.join(',')}` : ''}`;
/** 96.8: an answer without `continues` (an older createTask ignores the key). */
const withoutFiles = (taskId, cont) => new OrbitError(`${taskId} was made without ${cont}'s files: this station's Mission Control ignored --continue (it runs a contract below ${S93_MIN_CONTRACT})`, { code: 'mc_too_old' });
/** What a send says once it has taken its own task back. */
export const TAKEN_BACK = 'it was cancelled at once; send again once Mission Control has finished updating';
/** With a reading that wasn't taken, on a task that was ready: an Orbiter may have read it in between. */
export const TAKEN_BACK_READ = 'It was ready before that, so its Orbiter may have read it';
/** Cancel in the Console, which shows it only to the owner and admins, with the task's address (`orbit cancel` takes a blocked task alone). */
export const CANCEL_ON_PAGE = (taskId) => `Use Cancel on the task's page in the Console, ${consoleTaskUrl(taskId)}: it shows there only to the owner and admins, so ask one of them if you don't see it`;
/** The cancel was refused (a 4xx), or its answer has another state (V1794): the task is there. */
export const STILL_STANDS = (taskId, why) => `${taskId} still stands: its cancel failed (${why}). ${CANCEL_ON_PAGE(taskId)}`;
/** V1813 (t-15706): the cancel's own answer never came, or is no answer: the task may be cancelled all the same. */
export const MAY_STAND = (taskId, why) => `${taskId} may still stand: its cancel wasn't confirmed (${why}). ${CANCEL_ON_PAGE(taskId)}`;
/**
 * §93.15 (V1767, V1774; t-15469): a task that went otherwise than asked (`err`: its reading, the earlier task's files or its repo wasn't
 * taken) is taken back by the send itself: setTaskState { to: "cancelled" }, once, as the seat that made it (`orbit cancel` takes a
 * blocked task alone). Nothing is called after it. `ready`: the answer said so. `flag`: the reading flag, when that is what wasn't
 * taken; `set`: name `orbit task reading` second when the task isn't known to be cancelled. → `err` with its hint; its exit and code stay.
 */
async function takenBack(mc, err, { taskId, ready = false, flag = null, set = false }) {
  let stands = null; // what is said of a task that isn't known to be cancelled (V1794: never "cancelled" without looking)
  try {
    const state = (await mc.call('setTaskState', { taskId, to: 'cancelled' }))?.state;
    if (typeof state !== 'string') stands = MAY_STAND(taskId, 'setTaskState answered no state');
    else if (state !== 'cancelled') stands = STILL_STANDS(taskId, `setTaskState answered the state ${JSON.stringify(state)}`);
  } catch (e) {
    const refused = e instanceof McError && e.status >= 400 && e.status < 500; // V1813: anything else says nothing of the task
    stands = (refused ? STILL_STANDS : MAY_STAND)(taskId, e?.message ?? String(e));
  }
  if (stands === null) err.hint = `${TAKEN_BACK}${flag && ready ? `. ${TAKEN_BACK_READ}` : ''}`;
  else err.hint = `${stands}${flag && set ? `. Or set who may read it: orbit task reading ${taskId} ${flag}` : ''}`;
  return err;
}

/** --after and --touches for a --repo send (§24.5) → { after?, touches? }. */
function stacking(args, noRepo) {
  const out = {};
  for (const flag of ['after', 'touches']) {
    if (args[flag] === undefined) continue;
    if (noRepo) throw new OrbitError(`--${flag} is for --repo sends (a no-repo task never stacks and shares no folders)`, { exitCode: 2 });
    if (args[flag] === true || String(args[flag]).trim() === '') throw new OrbitError(`--${flag} needs a value\nusage: ${USAGE}`, { exitCode: 2 });
  }
  if (args.after !== undefined) out.after = String(args.after).trim();
  if (args.touches !== undefined) out.touches = String(args.touches).split(',').map((x) => x.trim()).filter(Boolean);
  return out;
}

/**
 * The lines a send prints about its stacking: waiting, auto-stacked, or blocked at once. §52.5 (v0.15.0): a send stacked after a
 * task another identity owns never asks; createTask's waitsOn names that owner, and the line names a named one.
 */
export function stackLines(task, waitsOn = null) {
  const lines = [];
  const on = task?.after?.taskId;
  const whose = on && waitsOn?.taskId === on && waitsOn.ownerSession?.name ? `, ${waitsOn.ownerSession.name}'s task` : '';
  if (task?.state === 'waiting' && on) {
    lines.push(`waiting on ${on}${whose}; it starts when that task delivers`);
    if (task.after.auto) lines.push(`(stacked by Mission Control: it writes the same folders as your busy ${task.after.taskId}; --touches can let tasks run side by side)`);
  } else if (task?.state === 'blocked') {
    lines.push('blocked: the task it was to wait for was cancelled (see orbit inbox); re-ready it to start from your own sent code, or cancel it');
  } else if (task?.after?.taskId) {
    lines.push(`stacked after ${on} (delivered${whose}): the orbiter starts from its work`);
  }
  return lines;
}

const bundleOf = (b) => ({ size: b.size, tip: b.sha, mode: b.mode, ...(b.start && { start: b.start }), ...(b.snapshotOf && { snapshotOf: b.snapshotOf }) });

async function resume({ args, seat, mc, say }) {
  const taskId = String(args.resume);
  const again = (e) => { if (isOverUse(e) || e.unconfirmed) e.hint = goOn(taskId, `orbit send --resume ${taskId}${spec.repoPath ? ` --repo ${spec.repoPath}` : ''}`, e); return gone(e); };
  const gone = (e) => noTaskError(e, taskId); // §90.6 (t-10255): the task's 404 (getTask, createUpload, confirmUpload) in its words
  const { task } = await mc.call('getTask', { taskId }).catch((e) => { throw gone(e); });
  if (task.createdBy?.seatId !== seat.seatId) throw new OrbitError(`task ${taskId} was created by ${task.createdBy?.seatId}, not by this seat`, { exitCode: 1 });
  if (task.transport !== 'bundle') throw new OrbitError(`task ${taskId} is a v0.1 push task; nothing to resume`, { exitCode: 1 });
  const layout2 = task.layout === 2;
  const baseBranch = task.subject?.baseBranch ?? task.project?.baseBranch;
  if (['ready', 'waiting'].includes(task.state) && task.bundles?.in) {
    say(`task ${taskId} is already ${task.state} (in.bundle ${task.bundles.in.size} bytes, tip ${s12(task.bundles.in.tip)}, confirmed ${task.bundles.in.uploadedAt}); nothing to resume`);
    if (args.json) console.log(JSON.stringify({ orbiterId: task.assignedSeatId, title: task.title, stationId: task.stationId, spaceId: task.spaceId ?? null, taskId, workBranch: task.workBranch, state: task.state, resumed: false, already: true, bundle: { size: task.bundles.in.size, tip: task.bundles.in.tip } }));
    return 0;
  }
  if (task.state !== 'sending') throw new OrbitError(`task ${taskId} is ${task.state}, not sending; only an interrupted send resumes`, { exitCode: 1 });
  let spec;
  if (task.kind === 'norepo') spec = { kind: 'norepo' };
  else {
    const repoPath = resolve(args.repo && args.repo !== true ? String(args.repo) : process.cwd());
    if (!isGitRepo(repoPath)) throw new OrbitError(`${repoPath} is not a git repository; pass --repo <path to project ${task.project.name}>`, { exitCode: 2 });
    const root = repoRoot(repoPath);
    if (layout2) { // §24.3 again, on the line the task was registered with
      const { mode, refs } = ownRepoRefs({ root, args, say, line: task.project.branch, mode: task.project.mode ?? 'full', resumed: taskId });
      spec = { kind: 'ownrepo', project: { name: task.project.name, mode }, repoPath: root, refs };
    } else {
      let mode = task.project.mode ?? 'full';
      const check = prePushCheck(root, 'HEAD'); // the repo may have changed since createTask (a clone made shallow, a big blob)
      if (mode === 'full' && check.mode === 'snapshot') {
        say(`pre-push check: switching to snapshot mode (${check.reasons.join('; ')}); the task keeps mode full on Mission Control`);
        mode = 'snapshot';
      }
      spec = { kind: 'ownrepo', project: { name: task.project.name, mode }, repoPath: root };
    }
  }
  const dir = sendDir();
  const file = join(dir, 'in.bundle');
  try {
    const bundle = buildBundle(spec, file, say);
    const { upload } = await ofMade(mc, 'createUpload', taskId).catch((e) => { throw again(e); });
    const { conf } = await uploadAndConfirm({ mc, taskId, upload, file, say }).catch((e) => { throw again(e); });
    const result = { orbiterId: task.assignedSeatId, title: task.title, stationId: task.stationId, spaceId: conf.task?.spaceId ?? task.spaceId ?? null, taskId, workBranch: task.workBranch, ...(layout2 && { layout: 2, baseBranch, line: task.project?.line ?? 'main' }), state: conf.task?.state ?? 'ready', resumed: true, bundle: bundleOf(bundle), base: { branch: baseBranch, sha: task.continues ? task.continues.base ?? null : bundle.sha, mode: bundle.mode }, ring: conf.ring ?? null, ...(spec.refs?.fetchWarning && { fetchWarning: spec.refs.fetchWarning }), ...(conf.already && { already: true }), ...(task.continues && typeof task.continues === 'object' && { continues: task.continues }), task: conf.task }; // §96.4: base.sha is continues.base
    print(result, args);
    return 0;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── §56.9: orbit send --formation ──
const FORMATION_NAME_MAX = 60; // 56.1: a Formation's name, in code points
const RUN_TITLE_MAX = 120; // 56.1: a run's title
const BRIEF_MAX = 20000;
const cps = (v) => Array.from(String(v)).length;
const GH_OWNER = '[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})';
const GH_NAME = '[A-Za-z0-9._-]{1,100}';
const REPO_RE = new RegExp(`^(${GH_OWNER})/(${GH_NAME})$`);
const REPO_URL_RE = new RegExp(`^https://github\\.com/(${GH_OWNER})/(${GH_NAME}?)(?:\\.git)?/?$`, 'i');
const REPO_SSH_RE = new RegExp(`^git@github\\.com:(${GH_OWNER})/(${GH_NAME}?)(?:\\.git)?$`, 'i');
/** The forms --repo takes with --formation, in the words of every refusal (t-0830). */
const REPO_FORMS = 'owner/name, https://github.com/owner/name (with .git or a trailing slash) or git@github.com:owner/name.git';
/**
 * --repo for a Formation send: one of the Formation's repos → owner/name. It takes owner/name, https://github.com/owner/name (with
 * .git or a trailing slash) and git@github.com:owner/name(.git), the forms a person pastes. A local path (absolute, ./ or ../, ~, a
 * backslash or a drive, more than one /, or a folder that exists here) is refused before any call: the Formation's members work in
 * the repo attached to them, never in this device's clone. An owner/name that is also a folder here says so (t-0830), and any other
 * URL (another host, a page under the repo, http, ssh://) names the forms taken.
 */
/** t-2410 (UL-0217 NIT-1): bad_repo's hint on the paths that don't know the Formation's settings (the local --repo checks, and
 *  createTask's refusal when the ready check was skipped): leaving --repo out works in the Factory only when the Formation isn't
 *  repo-only, so the words hold either way. */
export const BAD_REPO_HINT = "the Formation's Repos tab in the Console lists them; or leave --repo out (a Formation that works on its repos only then picks its one repo, or asks you to name one)";
export function formationRepoOf(v) {
  if (v === true || String(v).trim() === '') throw new OrbitError(`--repo needs one of the Formation's repos, as owner/name\nusage: ${FORMATION_USAGE}`, { exitCode: 2 });
  const raw = String(v).trim();
  const local = () => new OrbitError(`--repo ${raw} looks like a local path: with --formation, --repo names one of the Formation's repos on GitHub, as ${REPO_FORMS} (its members work in the copy attached to them)`, { code: 'bad_repo', exitCode: 2, hint: BAD_REPO_HINT });
  const notAForm = () => new OrbitError(`--repo ${raw} isn't a form --formation takes: give one of the Formation's repos as ${REPO_FORMS}`, { code: 'bad_repo', exitCode: 2, hint: BAD_REPO_HINT });
  for (const re of [REPO_URL_RE, REPO_SSH_RE]) {
    const url = re.exec(raw);
    if (url && url[2] && url[2] !== '.' && url[2] !== '..' && url[2].replace(/\.git$/i, '')) return `${url[1]}/${url[2].replace(/\.git$/i, '')}`;
  }
  if (/^[a-z][a-z0-9+.-]*:\/\/|^[^/\s]+@[^/\s]+:|^(?:www\.)?github\.com(?:\/|$)/i.test(raw)) throw notAForm(); // a URL, but not one of the forms
  if (/^(?:\/|\.{1,2}(?:\/|$)|~)|\\|^[A-Za-z]:/.test(raw)) throw local();
  const m = REPO_RE.exec(raw);
  if (!m || m[2] === '.' || m[2] === '..') {
    if (raw.includes('/') || existsSync(raw)) throw local();
    throw notAForm();
  }
  if (existsSync(raw)) { // owner/name that is also a folder here: it is the repo the person means, but say how to name it unmistakably
    throw new OrbitError(`--repo ${raw} is also the name of a folder here: with --formation, --repo names one of the Formation's repos on GitHub, never a folder. Give it as https://github.com/${raw}, or run orbit send from another folder`, { code: 'bad_repo', exitCode: 2 });
  }
  return raw;
}
/** t-2517 (UL-0217 review NIT-1): not_attached_everywhere's hint. It never says "leave --repo out": on a repo-only Formation that
 *  picks the same repo (or asks for one) and gets the same refusal, and this path doesn't know repoOnly. */
export const NOT_ATTACHED_HINT = "the station's owner attaches it (Settings → Repos); send again once it is";
/** createTask { formation }'s refusals (56.7, sendToFormation's checks) in plain words: code → (name, details, repo) → [words, hint]. */
export const FORMATION_WORDS = Object.freeze({
  not_found: (name) => [`there's no Formation called "${name}" that you can send to in this station`, 'the Console lists your Formations (Formations); a person Formation takes work from its owner only'],
  formation_archived: (name) => [`the Formation "${name}" is archived: it takes no new work`, 'send to another Formation, or ask its managers'],
  not_allowed: (name) => [`you may not send work to the Formation "${name}": a station Formation takes work from its managers and anyone allowed to send tasks (task.send); a person Formation from its owner`, 'ask an admin of your organisation'],
  no_map: (name, d) => [Array.isArray(d.roles) && d.roles.length
    ? `the Formation "${name}" can't take work yet: no member holds the role${d.roles.length === 1 ? '' : 's'} ${d.roles.join(', ')}`
    : `the Formation "${name}" can't take work yet: it has no map`, 'its managers finish it in the Console (Formations): a map, and a member for every role on it'],
  bad_repo: (name, _d, repo) => [`${repo ?? 'that repo'} isn't one of the Formation "${name}"'s repos (or it is being removed)`, BAD_REPO_HINT],
  not_attached_everywhere: (name, d, repo) => [`${repo ?? 'that repo'} isn't attached to every member of the Formation "${name}" yet${Array.isArray(d.waiting) && d.waiting.length ? `: still waiting for ${d.waiting.join(', ')}` : ''}`, NOT_ATTACHED_HINT],
  too_many_open: () => ['you have as many open tasks and runs as a person may have (each run counts as one)', 'close or cancel one first'],
  // §73.3, §73.4, §73.5 (Mission Control 0.21.15): the send's new refusals, and the ready check's other block codes
  formation_repo_only: (name, d) => [Array.isArray(d.repos) && d.repos.length
    ? `the Formation "${name}" works on its repos only: a run of it never works in the Factory. Name one of ${d.repos.join(', ')} with --repo`
    : `the Formation "${name}" works on its repos only and has no repo yet`, 'its managers add a repo (the Repos tab in the Console), or turn "Work on the repo only" off'],
  pick_repo: (name, d) => [`the Formation "${name}" works on its repos only and has several${Array.isArray(d.repos) && d.repos.length ? ` (${d.repos.join(', ')})` : ''}: name the one this run works in with --repo`, "the Formation's Repos tab in the Console lists them"],
  member_too_old: (name, d) => [`${listWords(namesIn(d))} ${namesIn(d).length === 1 ? 'runs' : 'run'} an Uplink below ${d.needs ?? '0.21.15'}, which this run of "${name}" needs`, `${namesIn(d).length === 1 ? 'it updates' : 'they update'} first (orbit orbiters update <id>, or at the next session start); then send again`],
  no_writer: (name, d) => [`no member of ${listWords(Array.isArray(d.roles) ? d.roles : [])} in "${name}" may push to the run's repo${namesIn(d).length ? ` (${listWords(namesIn(d))} ${namesIn(d).length === 1 ? 'has' : 'have'} read access there)` : ''}`, "the Orbiter's holder (or the station's owner) gives it push access to the repo, or the Formation's managers add a member who has it"],
  self_merge_needs_gate: (name, d) => [`the Formation "${name}" merges a run's PR at the end only after a person's OK, but ${linesWords(d.lines)} into End ${Array.isArray(d.lines) && d.lines.length === 1 ? 'has' : 'have'} no gate`, 'its managers put a gate on every line into End, or allow the merge without a gate (the Settings tab in the Console)'],
  member_repo_only: (name, d) => [`${listWords(namesIn(d))} in "${name}" ${namesIn(d).length === 1 ? 'takes' : 'take'} repo work only, so the run can't work in the Factory`, "name one of the Formation's repos with --repo"],
  member_factory_only: (name, d, repo) => [`${listWords(namesIn(d))} in "${name}" ${namesIn(d).length === 1 ? 'sends' : 'send'} work to the Factory only, so the run can't work in ${repo ?? 'a repo'}`, 'send without --repo, or the holder changes Where work goes'],
  already_retired: () => ['your web seat is retired, so Mission Control takes no run from you', 'ask an admin of your organisation'],
});
/** details.names (else the members' names) of a refusal or a ready item. */
const namesIn = (d) => (Array.isArray(d?.names) ? d.names : Array.isArray(d?.members) ? d.members.map((m) => (typeof m === 'string' ? m : m?.name ?? m?.seatId)).filter(Boolean) : []);
/** "a", "a and b", "a, b and c". */
const listWords = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
/** §73.4's details.lines (each a line into End with no gate) in words, read in Mission Control's shape (formations/settings.js
 *  ungatedEndLines: { from, title, via: pass | fail | outcome, outcome?, implicit? }) and worded as its linesWords words them:
 *  "Build's Fail line", "Test (no Pass line: it goes to End)", "Ready?'s No outcome", "Ship's Pass line" (t-2410, UL-0217 SHOULD-1). */
function linesWords(lines) {
  if (!Array.isArray(lines) || !lines.length) return 'a line';
  const one = (l) => {
    if (typeof l === 'string') return l;
    const t = l?.title || l?.from || 'a step';
    if (l?.via === 'outcome') return typeof l.outcome === 'string' && l.outcome ? `${t}'s ${l.outcome} outcome` : `${t}'s outcome`;
    if (l?.via === 'fail') return `${t}'s Fail line`;
    return l?.implicit ? `${t} (no Pass line: it goes to End)` : `${t}'s Pass line`;
  };
  return listWords(lines.map(one));
}
/** A createTask refusal of a Formation send → an OrbitError in plain words (exit 1), or the error as it came. */
function formationRefusal(e, { name, repo, space }) {
  if (!(e instanceof McError)) return e;
  const d = (e.body && typeof e.body === 'object' ? e.body.error?.details : null) ?? {};
  if (e.status === 400 && ['bad_transport', 'bad_request'].includes(e.code) && /transport|kind must be|norepo|ownrepo/i.test(e.message)) {
    return new OrbitError('this station\'s Mission Control takes no Formation sends: it runs a contract below 0.20.0', { code: 'mc_too_old', exitCode: 1, hint: 'Formations come with Mission Control 0.20.0; send to an Orbiter meanwhile (orbit send <orbiterId> …)' });
  }
  const spaceWords = e.code === 'not_found' && !/space/i.test(e.message) ? null : spaceRefusal(e, { space });
  if (spaceWords) return spaceWords;
  const words = wordsOf(FORMATION_WORDS, e.code);
  if (!words) return e;
  const [msg, hint] = words(name, d, repo);
  return new OrbitError(`${msg} [${e.code}]`, { code: e.code, exitCode: 1, hint });
}
/** The usage checks of a Formation send, before any call (the seat file is read, nothing is asked). → { name, repo, title, brief }. */
function formationInput(args) {
  const usage = (m) => new OrbitError(`${m}\nusage: ${FORMATION_USAGE}`, { exitCode: 2 });
  if (args.formation === true || String(args.formation).trim() === '') throw usage('--formation needs the Formation\'s name');
  const name = String(args.formation).trim();
  if (cps(name) > FORMATION_NAME_MAX) throw usage(`a Formation's name is at most ${FORMATION_NAME_MAX} characters`);
  if (args._.length) throw usage(`--formation names no Orbiter (${args._[0]}): the Formation's map decides who works on it`);
  for (const flag of ['project', 'subject', 'after', 'touches', 'mode']) {
    if (args[flag] !== undefined) throw usage(`--${flag} isn't for a Formation send: the Formation's map decides the work${flag === 'project' || flag === 'subject' ? ' (--repo names one of its repos)' : ''}`);
  }
  if (args.continue !== undefined) throw usage('--continue isn\'t for a Formation send: a run starts from its brief (put what it needs there)'); // §96.4: --continue on an Orbiter's send only
  if (args['no-bring-files'] !== undefined) throw usage('--no-bring-files isn\'t for a Formation send: it goes with --continue, and a run starts from its brief');
  // t-0830: what a Formation send would otherwise ignore is refused, as --touches is
  const ignored = { line: 'a run\'s branch is Mission Control\'s (with --repo, its members work on the repo\'s branch for the run)', 'review-by': 'the Formation\'s gates and its managers decide who approves', 'install-cmd': 'the Formation\'s roles say how its members build and test', 'test-cmd': 'the Formation\'s roles say how its members build and test' };
  for (const [flag, why] of Object.entries(ignored)) if (args[flag] !== undefined) throw usage(`--${flag} isn't for a Formation send: ${why}`);
  if (args.brief !== undefined && args['brief-file'] !== undefined) throw usage('give the brief once: --brief-file or --brief, not both');
  if (args.resume !== undefined) throw usage('--resume finishes an interrupted Orbiter send; a Formation send uploads nothing');
  const repo = args.repo === undefined ? null : formationRepoOf(args.repo);
  let resultToGround; // §73.2: --result here|desk
  if (args.result !== undefined) {
    const v = args.result === true ? '' : String(args.result).trim().toLowerCase();
    if (v !== 'here' && v !== 'desk') throw usage('--result is here (this session and the Desk) or desk (the Desk only)');
    resultToGround = v === 'here';
  }
  const reading = readingOf(args, FORMATION_USAGE); // §93.15: with a Formation too
  const check = Boolean(args.check);
  const title = args.title && args.title !== true ? String(args.title).trim() : '';
  if (check && !title && args.brief === undefined && args['brief-file'] === undefined) return { name, repo, title: null, brief: null, resultToGround, check, reading }; // --check sends nothing
  if (!title) throw usage('missing --title');
  if (cps(title) > RUN_TITLE_MAX) throw new OrbitError(`title is ${cps(title)} characters; the limit is ${RUN_TITLE_MAX}`, { exitCode: 2 });
  let brief;
  if (args['brief-file'] && args['brief-file'] !== true) brief = readFileSync(String(args['brief-file']), 'utf8');
  else if (args.brief && args.brief !== true) brief = String(args.brief);
  else brief = title;
  if (!brief.trim()) throw usage('the brief is empty');
  if (cps(brief) > BRIEF_MAX) throw new OrbitError(`brief is ${cps(brief)} characters; the limit is 20,000`, { exitCode: 2 });
  return { name, repo, title, brief, resultToGround, check, reading };
}
/** orbit send --formation: whoami's contract, the ready check (§73.5), then createTask { formation } → the run id and "intake". */
async function sendFormation({ args, argv, space, say }) {
  const { name, repo, title, brief, resultToGround, check, reading } = formationInput(args);
  const seat = await completeSeat(requireSeat());
  const mc = seatClient(seat);
  // whoami once: a failed one is "no version" for the ready check, but with one of 93.15's flags it ends the send there, with its
  // own exit (only a version that was read is too old)
  let whoErr = null;
  const contract = await mc.call('whoami', {}).then((w) => (typeof w?.contract === 'string' ? w.contract : null), (e) => { whoErr = e; return null; });
  if (reading && whoErr) { whoErr.message = `${reading.flag}: Mission Control's version couldn't be read, so nothing was sent (${whoErr.message})`; throw whoErr; }
  if (reading && !atLeast(contract, S93_MIN_CONTRACT)) throw new OrbitError(S93_WORDS([reading.flag], contract), { code: 'mc_too_old', exitCode: 2 }); // §93.15: before the ready check and the send
  const control = atLeast(contract, CONTROL_MIN_CONTRACT);
  if (resultToGround !== undefined && !control) throw new OrbitError(CONTROL_WORDS.result, { code: 'mc_too_old', exitCode: 2 }); // §73.2: before the send
  const ready = await readyCheck({ seat, contract, control, name, repo, space, resultToGround, say: args.json && !check ? () => {} : say });
  if (check) {
    if (args.json) console.log(JSON.stringify(ready.readiness ? { ready: ready.readiness.ok === true, readiness: ready.readiness } : { ready: false, skipped: ready.skipped }));
    else say(ready.readiness ? (ready.readiness.ok ? 'ready: a send would go (nothing was sent: --check)' : 'not ready: a send would be refused (nothing was sent: --check)') : 'nothing was sent (--check)');
    return ready.readiness?.ok === true ? 0 : 1;
  }
  if (ready.blocks?.length) throw readyRefusal(ready, { name, repo });
  let created;
  try {
    created = await createWith(mc, { formation: { name, ...(repo && { repo }), ...(control && resultToGround !== undefined && { resultToGround }) }, title, brief, ...(space !== undefined && { spaceId: space }), ...reading?.part }, { run: true });
  } catch (e) {
    if (readersHint(e)) { e.hint = readersHint(e); throw e; } // §93.8
    throw formationRefusal(e, { name, repo, space });
  }
  if (!created?.runId) throw new OrbitError('Mission Control answered the Formation send without a run: it speaks a contract below 0.20.0', { code: 'mc_too_old', exitCode: 1, hint: 'Formations come with Mission Control 0.20.0; send to an Orbiter meanwhile (orbit send <orbiterId> …)' });
  // §93.15 (t-15023): a run's reading not taken; a run isn't taken back (V1774): its sender has Cancel on its page
  const notTaken = readingNotTaken(created.runId, reading, created);
  if (notTaken) {
    notTaken.hint = `cancel the run on its page in the Console first (its sender may). Or set who may read it, once Mission Control has finished updating: orbit task reading ${created.runId} ${readingFlag(reading)}`;
    throw notTaken;
  }
  const state = created.state ?? 'intake';
  sayWentAsText(argv, reading, created.runId); // §93.15
  if (args.json) { console.log(JSON.stringify({ runId: created.runId, state, formation: name, title, stationId: seat.stationId, spaceId: space ?? null, repo, ...readingAnswer(created) })); return 0; }
  say(`run ${created.runId} sent to the Formation "${name}": "${title}" (${state})`);
  if (space !== undefined) say(`station (space): ${space}`);
  if (wordsLine(created.readableBy)) say(wordsLine(created.readableBy)); // §93.15
  if (repo) say(`repo: ${repo}`);
  say(`runId: ${created.runId}`);
  say(`state: ${state}`);
  say(`next: its orchestrator takes it in. Its gates and questions come to your inbox (orbit inbox), and the result to your Desk${ready.readiness?.result?.ground ? ' and to this session (orbit inbox lists it; orbit close <taskId> accepts it here)' : ''}.`);
  return 0;
}

// ── §73.5: the ready check before a Formation send (Mission Control 0.21.15) ──
export const CONTROL_MIN_CONTRACT = '0.21.15';
export const CONTROL_WORDS = Object.freeze({
  result: '--result needs Mission Control 0.21.15: this one sends the result to your Desk only.',
});
const READY_CHECK_MS = 10_000;
const STATE_WORDS = { idle: 'idle', on_step: 'on a step', asleep: 'asleep' };
/** A member's state in words. §97.4 (Uplink 0.23.0, R48 2.12): a member with `overdue` is "gone quiet" in place of idle, and "on a
 *  step, gone quiet"; asleep stands alone. Pure. */
export function memberStateWords(m) {
  const w = wordsOf(STATE_WORDS, m?.state) ?? m?.state;
  if (!m?.overdue || typeof m.overdue !== 'object') return w;
  if (m.state === 'idle') return 'gone quiet';
  if (m.state === 'on_step') return `${w}, gone quiet`;
  return w;
}
const REPO_STATE_WORDS = { attached: 'attached', pending: 'attach pending', missing: 'not attached' };
const LOWERED_WHAT = { pr: "the run's PR", draft: 'a draft PR', merge: 'the merge at the end', pushMain: 'the push to the default branch' };
const LOWERED_WHY = { setting: 'its own setting for the repo', access: 'its read access to the repo', uplink: 'its Uplink is below 0.21.15' };
/**
 * One `lowered` entry in words (§73.5). A whole entry: "<what> <from> → <to>, for <member> (<why>)". A hidden one (V955: the
 * caller may not open that Orbiter, so `to` and `why` are null): "<what> <from> lowered by its own setting, for <member>",
 * never naming the setting.
 */
export function loweredWords(l, members) {
  const who = (members ?? []).find((m) => m.seatId === l.seatId)?.name ?? l.seatId;
  const head = `${wordsOf(LOWERED_WHAT, l.what) ?? l.what} ${l.from === null || l.from === undefined ? '' : `${l.from} `}`;
  if ((l.to === null || l.to === undefined) && (l.why === null || l.why === undefined)) return `${head}lowered by its own setting, for ${who}`;
  return `${head}→ ${l.to ?? '?'}, for ${who}${l.why === null || l.why === undefined ? '' : ` (${wordsOf(LOWERED_WHY, l.why) ?? l.why})`}`;
}
/** A ready item's members as "Name (Role)", the role from the readiness' members. */
const whoOf = (item, members) => (Array.isArray(item.members) ? item.members : []).map((x) => {
  const m = (members ?? []).find((y) => y.seatId === x.seatId);
  return `${x.name ?? m?.name ?? x.seatId}${m?.role ? ` (${m.role})` : ''}`;
});
const isAre = (n) => (n === 1 ? 'is' : 'are');
/** §73.5's items in words a person can act on, naming what and who: code → (item, { name, repo, who, r }) → words. */
export const READY_WORDS = Object.freeze({
  already_retired: () => 'your web seat is retired, so Mission Control takes no run from you: ask an admin of your organisation.',
  formation_archived: (_i, c) => `the Formation "${c.name}" is archived: it takes no new work.`,
  no_map: (i, c) => (Array.isArray(i.roles) && i.roles.length ? `no member of "${c.name}" holds the role${i.roles.length === 1 ? '' : 's'} ${listWords(i.roles)} yet: its managers add one, then send again.` : `the Formation "${c.name}" has no map yet: its managers save one, then send again.`),
  too_many_open: () => 'you have as many open tasks and runs as a person may have (each run counts as one): close or cancel one, then send again.',
  too_many_open_here: () => 'that station (space) has as many open tasks as it may: close one there, or send to another station.',
  station_archived: () => 'that station (space) is archived: it takes no new work.',
  // t-2242: Mission Control's bad_repo item names the Formation's own repos (the ones to pick from, as pick_repo's), never the
  // repo asked: that one is the send's own --repo. t-2260 (NIT-3): with none of them live (none yet, or each one's removal asked),
  // there is none to name. t-2274 (NIT-1): the item can't tell "not one of" from "being removed", so a manager adds *a* repo (never
  // "adds it": one being removed is still the Formation's), and the Factory is offered only when the readiness says Work on the
  // repo only is off (a repo-only Formation refuses a send with no repo: formation_repo_only)
  // t-2300 (t-2281's note): "or leave --repo out" with live repos too only when Work on the repo only is off: on a repo-only Formation
  // with several live repos, leaving it out is 409 pick_repo (control.js:39)
  bad_repo: (i, c) => (Array.isArray(i.repos) && i.repos.length
    ? `${c.repo ?? 'that repo'} isn't one of the Formation "${c.name}"'s repos (or it is being removed): name one of ${listWords(i.repos)} with --repo${c.r.settings?.repoOnly === false ? ', or leave --repo out' : ''}.`
    : `${c.repo ?? 'that repo'} isn't one of the Formation "${c.name}"'s repos (or it is being removed), and it has no other repo: a manager adds a repo to the Formation (its Repos tab)${c.r.settings?.repoOnly === false ? ', or leave --repo out to work in the Factory' : ''}.`),
  formation_repo_only: (i, c) => (Array.isArray(i.repos) && i.repos.length ? `"${c.name}" works on its repos only, never in the Factory: name one of ${listWords(i.repos)} with --repo.` : `"${c.name}" works on its repos only and has no repo yet: its managers add one, then send again.`),
  pick_repo: (i, c) => `"${c.name}" works on its repos only and has several: name the one this run works in with --repo (${listWords(i.repos ?? [])}).`,
  not_attached_everywhere: (i, c) => `${(i.repos ?? [])[0] ?? c.repo ?? 'the repo'} isn't attached on ${listWords(c.who)} yet: the owner attaches it, then send again.`,
  member_repo_only: (_i, c) => `${listWords(c.who)} ${c.who.length === 1 ? 'takes' : 'take'} repo work only: name one of the Formation's repos with --repo.`,
  member_factory_only: (_i, c) => `${listWords(c.who)} ${c.who.length === 1 ? 'sends' : 'send'} work to the Factory only: send without --repo, or the holder changes Where work goes.`,
  member_too_old: (i, c) => `${listWords(c.who)} ${c.who.length === 1 ? 'runs' : 'run'} an Uplink below ${i.details?.needs ?? '0.21.15'}, which this run needs: ${c.who.length === 1 ? 'it updates' : 'they update'} first (orbit orbiters update <id>), then send again.`,
  no_writer: (i, c) => `no member of ${listWords(i.roles ?? [])} may push to ${c.repo ?? 'the repo'}${c.who.length ? `: ${listWords(c.who)} ${c.who.length === 1 ? 'has' : 'have'} read access there` : ''}. The holder or the station's owner gives push access, then send again.`,
  self_merge_needs_gate: (i) => `the Formation merges a run's PR at the end only after a person's OK, but ${linesWords(i.details?.lines)} into End ${(i.details?.lines ?? []).length === 1 ? 'has' : 'have'} no gate: its managers add one, or allow the merge without a gate.`,
  orchestrator_asleep: (i, c) => `the orchestrator ${listWords(c.who)} is asleep: ${i.details?.wake === 'auto' ? 'automatic wake starts it' : 'the run waits until it is back'}.`,
  member_asleep: (_i, c) => `${listWords(c.who)} ${isAre(c.who.length)} asleep: a step for ${c.who.length === 1 ? 'it' : 'them'} waits until ${c.who.length === 1 ? 'it is' : 'they are'} back.`,
  member_busy: (_i, c) => `${listWords(c.who)} ${isAre(c.who.length)} on another run's step: a step for ${c.who.length === 1 ? 'it' : 'them'} queues.`,
  pr_lowered: (i, c) => `the run's PR is stricter than the Formation's: ${(i.details?.lowered ?? c.r.lowered ?? []).map((l) => loweredWords(l, c.r.members)).join('; ') || 'lowered'}.`,
  factory_has_repo: (i) => `Without a repo, the work stays in the Factory: name one of ${listWords(i.repos ?? [])} with --repo to work there.`,
  self_merge_no_gate: (i) => `a passing run merges its PR with no person's OK: ${linesWords(i.details?.lines)} into End ${(i.details?.lines ?? []).length === 1 ? 'has' : 'have'} no gate.`,
  push_main: () => 'at the end the run pushes the default branch to its tip: no PR, no checks.',
});
export function readyItemWords(item, r, { name, repo } = {}) {
  const words = wordsOf(READY_WORDS, item?.code);
  const c = { name, repo: r?.target?.repo ?? repo ?? null, who: whoOf(item ?? {}, r?.members), r: r ?? {} };
  return words ? words(item, c) : `${item?.code ?? 'unknown'}${c.who.length ? ` (${listWords(c.who)})` : ''}.`;
}
/** The run's PR as the readiness says it (RunSettings.pr), in words. */
function prWords(pr) {
  if (!pr) return null;
  if (pr.merge === 'branch_only') return `none: the work stays on the run's branch${pr.pushMain ? '; at the end the default branch is pushed to its tip' : ''}`;
  const opens = `the first writing step opens it${pr.draft ? ' as a draft' : ' ready for review'}`;
  if (pr.merge === 'self_merge') return `${opens}; merged at the end (${pr.method === 'auto' ? 'merge, squash or rebase, as the repo allows' : pr.method})${pr.selfMergeGate === 'warn' ? ', without a gate' : " after a person's OK"}`;
  return `${opens}; a person merges it`;
}
/** The "Ready check" block (§73.5): members, where it works, the PR, where the result lands, then every item. */
export function readyLines(r, { name, repo } = {}) {
  const lines = [`Ready check: ${r.ok ? 'ready' : 'not ready'}${name ? ` (${name})` : ''}`];
  lines.push('  members:');
  for (const m of r.members ?? []) lines.push(`    ${m.name ?? m.seatId} · ${m.role || (m.isOrchestrator ? 'Orchestrator' : '?')} · ${memberStateWords(m)}${m.state === 'asleep' && m.wake === 'auto' ? ' (wakes by itself)' : ''} · ${m.repo === null || m.repo === undefined ? 'Factory' : wordsOf(REPO_STATE_WORDS, m.repo) ?? m.repo}${m.uplinkOk === false ? ` · Uplink ${m.uplink ?? '?'} too old` : ''}`);
  const t = r.target ?? {};
  if (t.kind === 'repo') lines.push(`  works in: ${t.repo}, on the run's own branch ${t.branch ?? 'orbit/<runId>-<slug>'}${t.repoOnly ? ' (repo only: nothing of the work goes to the Factory)' : ''}`);
  else if (t.kind === 'pick') lines.push(Array.isArray(t.repos) && t.repos.length ? `  works in: one of ${listWords(t.repos)}: name it with --repo` : "  works in: none of the Formation's repos yet: a manager adds one (its Repos tab)"); // t-2260: MC's pick on a repo error
  else lines.push(`  works in: the Factory (no repo)${Array.isArray(t.repos) && t.repos.length ? `; the Formation's repos: ${t.repos.join(', ')}` : ''}`);
  const pr = prWords(r.pr);
  if (pr) lines.push(`  PR: ${pr}`);
  lines.push(`  result lands: your Desk${r.result?.ground ? `, and this session (${ownName()})` : ''}`);
  for (const i of r.items ?? []) lines.push(`  ${i.level === 'block' ? 'block' : 'wait'}: ${readyItemWords(i, r, { name, repo })} [${i.code}]`);
  return lines;
}
/**
 * §73.5: the ready check, with the person's sign-in, from Mission Control 0.21.15. → { readiness, blocks } when it ran (blocks: its
 * block items), or { skipped: why } after printing "ready check skipped: <why>". A refusal of the check itself (the Formation's 404,
 * 403 not_allowed) is the send's own refusal, in FORMATION_WORDS. Never a stack trace: anything else is a skip.
 */
async function readyCheck({ seat, contract, control, name, repo, space, resultToGround, say }) {
  const skip = (why) => { say(`ready check skipped: ${why}`); return { skipped: why }; };
  if (!control) return skip(contract ? `Mission Control ${contract} has none (it comes with 0.21.15)` : "Mission Control didn't say its version (whoami)");
  let person = null;
  try { person = readPerson(); } catch { person = null; }
  if (!person) return skip("you aren't signed in on this device (orbit login)");
  if (seat.handle && person.handle && seat.handle !== person.handle) return skip(`this device is signed in as @${person.handle}, not as this seat's @${seat.handle}`);
  let pc;
  try { pc = personClient(await getIdToken({ timeoutMs: READY_CHECK_MS }), { timeoutMs: READY_CHECK_MS }); } catch (e) { return skip(`your sign-in can't be used now (${e.message}): orbit login`); }
  let readiness;
  try {
    const list = await pc.call('listFormations', { stationId: seat.stationId });
    const f = (Array.isArray(list) ? list : []).find((x) => typeof x?.name === 'string' && x.name.toLowerCase() === name.toLowerCase() && !x.archivedAt);
    if (!f) { const [msg, hint] = FORMATION_WORDS.not_found(name); throw new OrbitError(`${msg} [not_found]`, { code: 'not_found', exitCode: 1, hint }); }
    readiness = await pc.call('checkFormationSend', { stationId: seat.stationId, formationId: f.id, ...(repo && { repo }), ...(space !== undefined && { spaceId: space }), ...(resultToGround !== undefined && { resultToGround }) });
  } catch (e) {
    if (e instanceof OrbitError && !(e instanceof McError)) throw e;
    if (e instanceof McError && ['not_found', 'not_allowed'].includes(e.code)) throw formationRefusal(e, { name, repo, space });
    if (e instanceof McError && e.code === 'http_404') return skip(`this Mission Control has no ready check (${contract})`);
    return skip(`Mission Control didn't answer it (${e.message})`);
  }
  if (!readiness || typeof readiness !== 'object' || !Array.isArray(readiness.items)) return skip('Mission Control answered it in a shape this Uplink does not know');
  for (const l of readyLines(readiness, { name, repo })) say(l);
  return { readiness, blocks: readiness.items.filter((i) => i.level === 'block') };
}
/** A ready check's blocks → the refusal before createTask (exit 2): the first block's words, naming what and who. */
function readyRefusal(ready, { name, repo }) {
  const [first, ...more] = ready.blocks;
  const words = readyItemWords(first, ready.readiness, { name, repo });
  return new OrbitError(`${words}${more.length ? ` (and ${more.length} more: see the ready check above)` : ''} Nothing was sent. [${first.code}]`, { code: first.code, exitCode: 2 });
}

// ── §60.8: orbit send <orbiter> --to-repo ──
const TO_REPO_USAGE = 'orbit send <orbiterId> --to-repo [Owner/name] [--after <taskId> | --line <branch>] [--continue <taskId> [--no-bring-files]] --title "…" [--brief-file f | --brief "…"] [--space <id>] [--secret | --only <handles> | --share <handles>] [--ring-progress] [--json]';
/** --to-repo's value: true (no name) → null; Owner/name, https://github.com/Owner/name or git@github.com:Owner/name(.git) → "Owner/name". */
export function toRepoOf(v) {
  if (v === true) return null;
  const raw = String(v).trim();
  // t-1252 (N3): only a bare --to-repo leaves the pick to the Orbiter's setting (V659); an explicit empty value is a mistake
  if (!raw) throw new OrbitError(`--to-repo "${String(v)}" names no repo: give Owner/name, or no value at all to let the Orbiter's setting pick\nusage: ${TO_REPO_USAGE}`, { exitCode: 2 });
  if (raw.toLowerCase() === 'factory') throw new OrbitError(`--to-repo names a repo; to send to the Factory leave --to-repo out (a no-repo task), or send --repo <path> --project <name>\nusage: ${TO_REPO_USAGE}`, { exitCode: 2 });
  const url = githubRepoOf(raw);
  if (url) return url;
  if (REPO_RE.test(raw) && !raw.split('/').some((x) => x === '.' || x === '..')) return raw;
  throw new OrbitError(`--to-repo ${raw} isn't a repo: give Owner/name (or https://github.com/Owner/name), or no value to let the Orbiter's setting pick. The Orbiter comes first: orbit send <orbiterId> --to-repo …\nusage: ${TO_REPO_USAGE}`, { code: 'bad_repo', exitCode: 2 });
}
/** The usage checks of a --to-repo send, before any call. → { orbiterId, repo, after?, line?, continues?, bringFiles?, reading, title, brief }. */
function toRepoInput(args) {
  const usage = (m) => new OrbitError(`${m}\nusage: ${TO_REPO_USAGE}`, { exitCode: 2 });
  for (const flag of ['repo', 'project', 'subject', 'touches', 'mode', 'resume', 'formation', 'install-cmd', 'test-cmd']) {
    if (args[flag] !== undefined) throw usage(`--${flag} isn't for a --to-repo send: ${flag === 'repo' || flag === 'project' || flag === 'subject' || flag === 'touches' || flag === 'mode' ? 'it sends to the Factory, with a bundle; --to-repo sends the brief to the Orbiter\'s attached repo' : flag === 'resume' ? 'a --to-repo send uploads nothing, so there is nothing to resume' : flag === 'formation' ? 'a Formation run names its repo with --formation <name> --repo owner/name' : 'the repo\'s own setup decides how it builds and tests'}`);
  }
  if (args.after !== undefined && args.line !== undefined) throw usage('--after and --line both name where the task starts: give one (--after starts from that task\'s branch)');
  for (const flag of ['after', 'line']) if (args[flag] === true || (args[flag] !== undefined && String(args[flag]).trim() === '')) throw usage(`--${flag} needs a value`);
  const cont = continueOf(args, TO_REPO_USAGE); // §96.4: its report's folder comes along; the code comes with --after
  const noBring = noBringOf(args, cont, TO_REPO_USAGE);
  if (cont !== undefined && args.after !== undefined) throw usage(CONTINUE_AFTER);
  const reading = readingOf(args, TO_REPO_USAGE); // §93.15
  const repo = toRepoOf(args['to-repo']);
  const orbiterId = args._[0];
  if (!orbiterId) throw usage('missing <orbiterId>');
  const title = args.title && args.title !== true ? String(args.title) : null;
  if (!title) throw usage('missing --title');
  if (title.length > 120) throw new OrbitError(`title is ${title.length} chars; the limit is 120`, { exitCode: 2 });
  if (args.brief !== undefined && args['brief-file'] !== undefined) throw usage('give the brief once: --brief-file or --brief, not both');
  let brief;
  if (args['brief-file'] && args['brief-file'] !== true) brief = readFileSync(String(args['brief-file']), 'utf8');
  else if (args.brief && args.brief !== true) brief = String(args.brief);
  else brief = title;
  if (brief.length > 20000) throw new OrbitError(`brief is ${brief.length} chars; the limit is 20,000`, { exitCode: 2 });
  return { orbiterId, repo, ...(args.after !== undefined && { after: String(args.after).trim() }), ...(args.line !== undefined && { line: String(args.line).trim() }), ...(cont !== undefined && { continues: cont }), ...(noBring && { bringFiles: false }), reading, title, brief };
}
/**
 * §60.8: inside a clone of `repo` (its origin, HTTPS or SSH, without regard to case), refuse when HEAD holds commits no origin/* ref
 * holds: the Orbiter starts from the repo on GitHub and would never see them. Elsewhere (no clone, another repo's clone, no name) the
 * brief goes alone. → the clone's root when it is the repo's, else null.
 */
export function assertPushedClone(cwd, repo) {
  if (!repo || !isGitRepo(cwd)) return null;
  const root = repoRoot(cwd);
  if (!sameRepo(originRepo(root), repo)) return null;
  const { count, detached } = unpushedOnHead(root);
  if (count > 0) {
    throw new OrbitError(`push your work first, or send to the Factory: ${detached ? 'this detached HEAD' : 'HEAD'} in your clone of ${repo} holds ${count} commit${count === 1 ? '' : 's'} that origin doesn't have, and the Orbiter starts from the repo on GitHub, so it would never see ${count === 1 ? 'it' : 'them'}`, { code: 'unpushed_work', exitCode: 1, hint: `git push, then send again; or send your code to the Factory: orbit send <orbiterId> --repo ${root} --project <name>` });
  }
  return root;
}
/** createTask { repo }'s refusals in words: the §60 hints, the space's words, the pick's. */
function toRepoRefusal(e, { orbiterId, space, after, line, cont }) {
  if (!(e instanceof McError)) return e;
  const earlier = continuesRefusal(e, cont); // §96.5, §96.7
  if (earlier) return earlier;
  if (readersHint(e)) { e.hint = readersHint(e); return e; } // §93.8
  // t-1252 (S3): Mission Control 0.21.6 refuses { kind norepo, repo } as missing_subject before any transport check; both mean "no §60.8".
  // t-14353 (§96.3): from 0.25.0 no send needs a subject, so missing_subject still means only a Mission Control below 0.21.7 (a
  // --to-repo send never sends one); the Factory send it names meanwhile needs one there, as its hint says
  if (e.status === 400 && (e.code === 'bad_transport' || e.code === 'missing_subject')) return new OrbitError('this station\'s Mission Control takes no --to-repo send: it runs a contract below 0.21.7, where every task goes through the Factory', { code: 'mc_too_old', exitCode: 1, hint: 'send with --subject <name>, or --repo <path> --project <name>, meanwhile' });
  // t-1296 (t-1275 N2): a --line-only send names a line too, so it gets the same hint
  if (broughtTooOld(e, cont)) e.hint = NO_BRING_HINT(cont); // §101.4: first, since a named line has nothing to do with it
  else if (e.code === 'orbiter_too_old' && (after ?? line) !== undefined) e.hint = `${orbiterId} runs an Uplink below 0.21.7, which can't start a repo task from another task's branch or a named line: send without --after or --line, or to another Orbiter`;
  else if (e.code === 'orbiter_too_old') e.hint = `${orbiterId} runs an Uplink below the one repo work needs: it updates at its next session start`;
  else if (e.code === 'not_found' && after) e.hint = `--after ${after}: no such task of yours`;
  else {
    const hint = workTargetHint(e.code, e.body, { orbiterId, toRepo: true });
    if (hint) e.hint = hint;
    else return withSendHints(e, { space, orbiterId, cont });
  }
  return e;
}
/** orbit send <orbiter> --to-repo: createTask { repo } → the task and its target, printed. */
async function sendToRepo({ args, argv, space, say }) {
  const input = toRepoInput(args); // usage checks, then the clone check: both before any call
  assertPushedClone(process.cwd(), input.repo);
  const seat = await completeSeat(requireSeat());
  const mc = seatClient(seat);
  // §75.6, §93.15, §96.8: the version, read once, before the send
  const progress = await contractGate(mc, args, [...(input.reading ? [input.reading.flag] : []), ...(input.continues ? ['--continue'] : [])]);
  let created;
  try {
    created = await createWith(mc, {
      stationId: seat.stationId, kind: 'norepo', title: input.title, brief: input.brief, assignedSeatId: input.orbiterId,
      repo: input.repo, ...(input.after !== undefined && { after: input.after }), ...(input.line !== undefined && { line: input.line }),
      ...(input.continues !== undefined && { continues: input.continues }), ...(input.bringFiles === false && { bringFiles: false }), ...input.reading?.part,
      ...(space !== undefined && { spaceId: space }), ...progress,
      reviewBy: args['review-by'] && args['review-by'] !== true ? String(args['review-by']) : null,
    });
  } catch (e) { throw toRepoRefusal(e, { orbiterId: input.orbiterId, space, after: input.after, line: input.line, cont: input.continues }); }
  const target = created.target?.target === 'repo' && typeof created.repo === 'string' ? created.repo : null;
  // §93.15 (t-15023): a reading that wasn't taken before --continue's check, and before the repo's when both failed (its words say who may
  // read it); this task is ready already, so the send takes it back (takenBack)
  const notTaken = readingNotTaken(created.taskId, input.reading, created);
  if (notTaken) throw await takenBack(mc, notTaken, { taskId: created.taskId, ready: (created.state ?? 'ready') === 'ready', flag: readingFlag(input.reading), set: true });
  if (!target) throw await takenBack(mc, new OrbitError(`Mission Control created ${created.taskId} without saying it goes to a repo: it speaks a contract below 0.21.7`, { code: 'mc_too_old' }), { taskId: created.taskId });
  // §96.8: an older createTask ignores continues: its Orbiter would start without the files
  if (input.continues !== undefined && !(created.continues && typeof created.continues === 'object')) throw await takenBack(mc, withoutFiles(created.taskId, input.continues), { taskId: created.taskId });
  const out = { ...(progress.ringProgress && { ringProgress: true }), taskId: created.taskId, orbiterId: input.orbiterId, title: input.title, stationId: seat.stationId, spaceId: space ?? null, state: created.state ?? 'ready', target: created.target, repo: target, repoBranch: created.repoBranch ?? null, ...(input.after !== undefined && { after: input.after }), ...(input.line !== undefined && { line: input.line }), ...readingAnswer(created), ...(created.continues && { base: { sha: created.continues.base ?? null } }), ring: created.ring ?? null };
  sayWentAsText(argv, input.reading, out.taskId); // §93.15
  if (args.json) { console.log(JSON.stringify(out)); return 0; }
  say(`task ${out.taskId} sent to ${out.orbiterId}: "${out.title}"`);
  if (space !== undefined) say(`station (space): ${space}`);
  if (wordsLine(out.readableBy)) say(wordsLine(out.readableBy)); // §93.15
  say(`Goes to ${target}${out.repoBranch ? ` (branch ${out.repoBranch})` : ''}`);
  if (out.continues) say(continuesLine(out.continues)); // §96.4
  if (input.line !== undefined) say(`starts from ${target}'s ${input.line}`);
  if (out.state === 'waiting' && input.after) say(`waiting on ${input.after}; it starts from that task's branch when it delivers`);
  else if (input.after) say(`stacked after ${input.after}: the Orbiter starts from its branch`);
  if (out.ringProgress) say(RING_PROGRESS_LINE); // §75.6
  say(`taskId: ${out.taskId}`);
  say(`state: ${out.state}`);
  if (out.ring) say(out.ring.ok ? `ring: ok (${out.ring.target}${out.ring.mode ? `, ${out.ring.mode}` : ''})` : `ring: failed (${out.ring.error}); the orbiter will see the task on its next poll`);
  say(`next: the Orbiter works in ${target} and opens a PR there; its report comes to the Factory as usual. Arm \`orbit watch\` as a background command (skill orbit-watch).`);
  return 0;
}

// ── §75.6 (Mission Control 0.22.1, Uplink 0.21.18): --ring-progress ──
// createTask takes `ringProgress: true`: the Orbiter's progress reports ring this session too (at most one every 5 minutes; the final
// and blocked ones always ring). Mission Control below 0.22.1 doesn't know the field (0.22.0's createTask ignores it, so no progress
// ring would ever come), so the flag reads whoami's contract first (only when given: a send without it asks nothing more) and stops
// before anything is built or sent, exit 2, in RING_PROGRESS_WORDS.
export const RING_PROGRESS_MIN_CONTRACT = '0.22.1';
export const RING_PROGRESS_WORDS = (contract) => `--ring-progress needs Mission Control ${RING_PROGRESS_MIN_CONTRACT} or later (this station runs ${contract ?? 'one that names no contract'}): send without it, and arm orbit watch for the final or blocked report`;
export const RING_PROGRESS_LINE = 'progress: its progress reports ring this session too (at most one every 5 minutes); arm orbit watch, never poll orbit inbox';
/** createTask's ringProgress part for `args` → {} without the flag, { ringProgress: true } with it; refused below 0.22.1. */
export async function ringProgressPart(mc, args) {
  return contractGate(mc, args, []); // t-4131 (t-4116 NIT-2): an unread version isn't an older one: the failed call's own exit, and nothing sent
}

/** Every flag that `orbit send` takes on any of its ways, in the help's order; the last two the help doesn't name. */
export const SEND_FLAGS = Object.freeze(['title', 'brief-file', 'brief', 'subject', 'continue', 'no-bring-files', 'secret', 'only', 'share', 'repo', 'project', 'mode', 'line', 'after', 'touches', 'space', 'install-cmd', 'test-cmd', 'review-by', 'resume', 'to-repo', 'formation', 'result', 'check', 'ring-progress', 'json', 'allow-dirty', 'help']);
/** How many letters to add, drop or change to turn `a` into `b`. Pure. */
function lettersApart(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}
/** The flag that an unknown `key` most likely meant: without regard to capitals, the nearest within two letters, the first in
 *  SEND_FLAGS of two equally near. → its name, or null. Pure. */
export function meantFlag(key) {
  const given = String(key).toLowerCase();
  let best = null, least = 3;
  for (const f of SEND_FLAGS) {
    const d = lettersApart(given, f);
    if (d < least) { best = f; least = d; }
  }
  return best;
}
/** The flags of `orbit send` that take no value: args.js reads the word after any other one as its value. */
const SEND_BOOLEANS = ['json', 'allow-dirty', 'help', 'check', 'ring-progress', 'secret', 'no-bring-files']; // §93.15: --secret takes no value; §96.4: nor --no-bring-files
/** A word that starts with a dash of any kind (a hyphen, an en or em dash, a minus sign); a lone `-` has its own words (NO_STDIN). */
const dashed = (w) => /^[\p{Pd}\u2212]/u.test(w) && w !== '-';
/** V1813: a plain space stands right after its first dash, as in a list ("- one"): as a flag's value it is text, since no flag looks so. */
const listed = (w) => /^[\p{Pd}\u2212] /u.test(w);
/** V1813: one of the four flags that say who may read it (any dash, any capitals), right behind a space that isn't the plain one or a
 *  character that prints nothing: Option and the space bar on a Mac, a paste from a page, a line break. The shell makes one word of it. */
const GLUED = /(?:[^\S ]|[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800])([\p{Pd}\u2212]+(?:no-secret|secret|only|share))(?![\p{L}\p{N}_-])/iu;
/** One of the flags that make a reading at the very end of a word, right behind a character that is neither a space nor a dash: two or more
 *  dashes of any kind, or one en or em dash (a Mac makes one out of --), in any capitals. `[^=]` and the first `.*`: the last one counts. */
const AT_END = /^.*[^\s\p{Pd}\u2212]((?:[\p{Pd}\u2212]{2,}|[\u2013\u2014])(?:(secret)|(only|share)=([^=\p{Cc}\u2028\u2029]+)))$/isu;
/**
 * §93.15 (t-16258): a send that went out with no reading, while a typed word (before `--`) ends in one of its flags: `"the plan"--secret`
 * is one word for the shell, and ".card--secret" may be meant so: never refused, but said, with the command that does it. One line on
 * stderr (the first word that fits), after the send; a value that readingOf refuses is text. `id`: the task's or the run's.
 */
function sayWentAsText(argv, reading, id) {
  if (reading) return;
  const end = argv.indexOf('--');
  const words = end < 0 ? argv : argv.slice(0, end);
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    // §93.15: the value of --brief-file, --repo or --orbiter is no text of the task, after a space or an =: no line for it
    if (NOT_TEXT.includes(w)) { i++; continue; }
    if (NOT_TEXT.some((f) => w.startsWith(`${f}=`))) continue;
    const [, typed, secret, name, value] = AT_END.exec(w) ?? [];
    if (!typed) continue;
    let meant;
    try { meant = readingOf(secret ? { secret: true } : { [name.toLowerCase()]: value }); } catch { continue; }
    process.stderr.write(`\`${typed}\` went as text: orbit task reading ${id} ${readingFlag(meant)}\n`);
    return;
  }
}
/** §93.15: the flags whose value is no text of the task (a path, a repo, an Orbiter): sayWentAsText says nothing of it. */
const NOT_TEXT = Object.freeze(['--brief-file', '--repo', '--orbiter']);
const NO_STDIN = 'orbit send reads no standard input, so it takes no lone -. Nothing was sent. Give a brief as --brief "…" or --brief-file <path>';
/** A typed word as a refusal shows it: at most 60 characters, in quotes when it isn't one plain word. */
const shown = (w) => { const cut = [...w].length > 60 ? `${[...w].slice(0, 60).join('')}…` : w; return /^[^\s\p{Cc}"]+$/u.test(cut) ? cut : JSON.stringify(cut); };
/**
 * §93.15 (V1794): the words as typed, before `--`, read as args.js reads them (it drops the dashes and keeps the last of two):
 * - a flag's separate value that starts with a dash: `--review-by -secret` would take the flag for its value, and the task would go
 *   open. `--flag=-value` passes, and `listed` (V1813). A known flag after a flag with no value (`--review-by --secret`) is that flag, as
 *   before. A value that is a lone `-`, after a space or an `=`, is refused (V1813; a loose one in knownInput);
 * - a word that looks like a flag and has a space in it (`--brief "--fix the footer"`), or a loose one behind an en or em dash;
 * - --secret, --no-secret, --only or --share twice, or two that don't go together (--no-secret goes with --only or --share);
 * - one of those four glued to what stands before it (GLUED, V1813), in any word, a flag's value too.
 */
function typedInput(argv) {
  const u = (m) => new OrbitError(m, { exitCode: 2, hint: 'orbit send --help lists its flags' });
  const noValue = (key, w) => u(`--${key} has no value: ${shown(w)} looks like a flag. Nothing was sent. For a value that starts with a dash write --${key}=…`);
  const who = [];
  const end = argv.indexOf('--');
  for (const w of end < 0 ? argv : argv.slice(0, end)) {
    const glued = GLUED.exec(w);
    if (glued) throw u(`${glued[1]} stands right behind a character that isn't a plain space (U+${glued[0].codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}), so it would be sent as text, not read as a flag. Nothing was sent. Put a plain space there; a brief that holds these words goes in with --brief-file`);
  }
  for (let i = 0; i < argv.length && argv[i] !== '--'; i++) {
    const w = argv[i];
    if (!dashed(w)) continue;
    if (!w.startsWith('-')) { // args.js reads it as a loose word, and no Orbiter's id starts so
      const flag = meantFlag(w.replace(/^[\p{Pd}\u2212]+/u, ''));
      throw u(`orbit send has no flag ${shown(w)}${flag ? `: did you mean --${flag}?` : '.'} Nothing was sent`);
    }
    const [name] = w.split('=', 1);
    if (/\s/.test(name)) throw u(`orbit send has no flag ${shown(w)}. Nothing was sent. For a value that starts with a dash write --<flag>=…`);
    const key = name === '-h' ? 'help' : name.replace(/^--?/, '');
    if (['secret', 'no-secret', 'only', 'share'].includes(key)) who.push(`--${key}`);
    if (!SEND_FLAGS.includes(key) || SEND_BOOLEANS.includes(key)) continue;
    const joined = w.startsWith('--') && w.includes('=');
    const next = joined ? w.slice(w.indexOf('=') + 1) : argv[i + 1];
    if (next === '-') throw u(NO_STDIN);
    if (joined || next === undefined) continue;
    if (listed(next)) i += 1; // its value, as args.js takes it: not looked at as a flag
    else if (dashed(next) && (!next.startsWith('--') || next === '--' || /\s/.test(next.split('=', 1)[0]))) throw noValue(key, next);
  }
  const two = who.find((f, i) => who.indexOf(f) !== i);
  if (two) throw u(`say once who may read it: ${two} is given twice. Nothing was sent`);
  const against = who.filter((f) => f !== '--no-secret' || who.includes('--secret'));
  if (against.length > 1) throw u(`say once who may read it: ${listWords(against)} don't go together. Nothing was sent`);
}
/** §93.15 (V1767): a flag `orbit send` doesn't know, or a second loose word, is exit 2 before any other check and any call, on every
 *  way and with --resume: passed over, the task would go open, or without a person it names. V1794: typedInput's too; V1813: a loose `-`. */
function knownInput(args, argv) {
  typedInput(argv);
  const unknown = Object.keys(args).find((k) => k !== '_' && !SEND_FLAGS.includes(k));
  if (unknown !== undefined) {
    const flag = meantFlag(unknown);
    throw new OrbitError(`orbit send has no flag --${unknown}${flag ? `: did you mean --${flag}?` : '.'} Nothing was sent`, { exitCode: 2, hint: 'orbit send --help lists its flags' });
  }
  if (args._.includes('-')) throw new OrbitError(NO_STDIN, { exitCode: 2, hint: 'orbit send --help lists its flags' }); // V1813
  if (args._.length > 1) throw new OrbitError(`orbit send takes one loose word, the Orbiter's id, and got ${listWords(args._.map((w) => JSON.stringify(w)))}. A list of handles has no space in it: --only ann,bob`, { exitCode: 2 });
}

/** §91.3 (R39, Uplink 0.22.4, t-10413): only a person's device sends a task. */
export const SEND_NOT_GROUND = "only a person's device sends a task: this seat is an Orbiter";

// §91.3: a seat that isn't a ground seat (an Orbiter enrolled with a token, M5) is told so before any other check, call, clone
// check or bundle: a new send, --to-repo, --formation and --resume alike. A file with no `kind` is a ground seat (isGroundSeat);
// a device with no seat file (or one that can't be read) is answered as before, its usage errors included. Only a plain object can be
// an Orbiter's seat: a file that holds `"x"`, `1`, `true` or `[]` is answered as before too (NIT-1 of 0.22.4's review, t-14353).
function notGroundSeat() {
  let local = null;
  try { local = readSeat(); } catch { local = null; }
  return local !== null && typeof local === 'object' && !Array.isArray(local) && !isGroundSeat(local);
}

/** §91.3, §75.5: a send that is answered before it does anything (--help, or a seat that isn't a ground seat) writes nothing, not even bin/orbit.js's mark "ask again". */
export function changesNothing(argv) {
  try {
    return Boolean(parseArgs(argv, { booleans: SEND_BOOLEANS, aliases: { h: 'help' } }).help) || notGroundSeat();
  } catch {
    return false; // a usage error: marked, as every failing send
  }
}

export async function run(argv) {
  const args = parseArgs(argv, { booleans: SEND_BOOLEANS, aliases: { h: 'help' } });
  if (args.help) { process.stdout.write(SEND_HELP); return 0; } // before the seat: help needs none
  if (notGroundSeat()) throw new OrbitError(SEND_NOT_GROUND, { code: 'not_ground_seat', exitCode: 1 }); // §91.3
  knownInput(args, argv); // §93.15 (V1767, V1794): before every other check, for every way and --resume
  const say = (m) => { if (!args.json) console.log(m); };
  if (args.space !== undefined && (args.space === true || String(args.space).trim() === '')) throw new OrbitError(`--space needs a station (a space) id\nusage: ${USAGE}`, { exitCode: 2 });
  if (args.space !== undefined && args.resume) throw new OrbitError('--space is for a new send: a resumed task keeps the station it was sent to', { exitCode: 2 });
  const space = args.space !== undefined ? String(args.space).trim() : undefined;
  if (args['ring-progress'] === true && (args.formation !== undefined || args.resume !== undefined)) throw new OrbitError(`--ring-progress is for a new send to an Orbiter: ${args.formation !== undefined ? 'a Formation run\'s gates and questions come to your inbox, and its result rings this session when it lands here' : 'a resumed task keeps what it was sent with'}\nusage: ${USAGE}`, { exitCode: 2 }); // §75.6
  if (args.resume !== undefined) { // §93.15, §96.4: a resumed task keeps who may read it and what it goes on from
    // V1813 (t-15706): all four, in any form: `--secret=true` is a text and `--no-secret` a false, and neither may be dropped without a word
    const flag = args.secret !== undefined ? (args.secret === false ? 'no-secret' : 'secret') : ['only', 'share', 'continue', 'no-bring-files'].find((f) => args[f] !== undefined);
    if (flag) throw new OrbitError(`--${flag} is for a new send: a resumed task keeps what it was sent with${['continue', 'no-bring-files'].includes(flag) ? '' : ', and who may read it'}\nusage: ${USAGE}`, { exitCode: 2 });
    if (args._.length) throw new OrbitError(`--resume takes the task's id and no loose word (got ${JSON.stringify(args._[0])}): a resumed task goes on as it was sent. Nothing was sent\nusage: ${USAGE}`, { exitCode: 2 });
  }
  if (args['to-repo'] !== undefined) return sendToRepo({ args, argv, space, say }); // §60.8: its usage and clone checks come before any call
  if (args.formation !== undefined) return sendFormation({ args, argv, space, say }); // §56.9: its usage checks come before the seat's first call
  if (args.result !== undefined || args.check) throw new OrbitError(`--${args.check ? 'check' : 'result'} goes with --formation: it is about a Formation run\nusage: ${FORMATION_USAGE}`, { exitCode: 2 }); // §73.2, §73.5
  const seat = await completeSeat(requireSeat()); // a seat enrolled while whoami was down has no station yet
  const mc = seatClient(seat);
  if (args.resume && args.resume !== true) return resume({ args, seat, mc, say });

  const orbiterId = args._[0];
  if (!orbiterId) throw new OrbitError(`missing <orbiterId>\nusage: ${USAGE}`, { exitCode: 2 });
  const title = args.title && args.title !== true ? String(args.title) : null;
  if (!title) throw new OrbitError(`missing --title\nusage: ${USAGE}`, { exitCode: 2 });
  if (title.length > 120) throw new OrbitError(`title is ${title.length} chars; the limit is 120`, { exitCode: 2 });
  let brief;
  if (args['brief-file'] && args['brief-file'] !== true) brief = readFileSync(String(args['brief-file']), 'utf8');
  else if (args.brief && args.brief !== true) brief = String(args.brief);
  else brief = title;
  if (brief.length > 20000) throw new OrbitError(`brief is ${brief.length} chars; the limit is 20,000`, { exitCode: 2 });
  // §96.3 (t-14353): with no --repo it is a no-repo send, --subject or not (a label only); either with no value is still exit 2
  for (const flag of ['subject', 'repo']) {
    if (args[flag] !== undefined && (args[flag] === true || String(args[flag]).trim() === '')) throw new OrbitError(`--${flag} needs a value${flag === 'subject' ? ' (or leave it out: a no-repo task needs none)' : ': the path of the repo to send'}\nusage: ${USAGE}`, { exitCode: 2 });
  }
  const hasSubject = args.subject !== undefined;
  const hasRepo = args.repo !== undefined;
  if (hasSubject && hasRepo) throw new OrbitError(`say one of --subject <label> (a no-repo task) or --repo <path> --project <name>, not both\nusage: ${USAGE}`, { exitCode: 2 });
  const cont = continueOf(args); // §96.4
  const noBring = noBringOf(args, cont);
  if (cont !== undefined && hasRepo) throw new OrbitError(`--continue goes on from an earlier task's files, on a no-repo send (or --to-repo): not with --repo. To start from another task's code, stack on it with --after <taskId>\nusage: ${USAGE}`, { exitCode: 2 });
  if (cont !== undefined && args.after !== undefined) throw new OrbitError(`${CONTINUE_AFTER}\nusage: ${USAGE}`, { exitCode: 2 });
  if (!hasRepo) { // §96.3: these stay usage errors without a repo
    for (const flag of ['project', 'line', 'mode']) if (args[flag] !== undefined) throw new OrbitError(`--${flag} is for --repo sends (a no-repo task has no repo${flag === 'line' ? ': its line is always main' : ''})\nusage: ${USAGE}`, { exitCode: 2 });
  }
  // §41 G8: the --mode and --line values are usage checks, so they come before the Orbiter check (ownRepoRefs tests them again)
  if (hasRepo && args.mode && args.mode !== true && !['full', 'snapshot'].includes(String(args.mode))) throw new OrbitError('--mode must be full or snapshot', { exitCode: 2 });
  if (hasRepo && args.line && args.line !== true) lineFor(String(args.line)); // an empty --line is the default line, as ownRepoRefs reads it
  const stack = stacking(args, !hasRepo);
  const reading = readingOf(args); // §93.15
  const subjectName = hasSubject ? checkName(String(args.subject).trim(), 'subject') : null;
  // §75.6, §93.15, §96.8: after the usage checks, before the pick and the bundle; whoami once, and only for a flag that needs it
  const progress = await contractGate(mc, args, [...(reading ? [reading.flag] : []), ...(cont !== undefined ? ['--continue'] : [])]);
  if (hasSubject && cont === undefined) say(SUBJECT_LABEL_LINE); // §96.3

  const stationId = seat.stationId;
  let spec, body, root = null, refs = null;
  if (!hasRepo) {
    await checkPick({ seat, orbiterId, space, say }); // §41 G8: after every usage check, before anything is built
    spec = { kind: 'norepo' };
    body = { kind: 'norepo', ...(subjectName && { subject: { name: subjectName } }), ...(cont !== undefined && { continues: cont }), ...(noBring && { bringFiles: false }) }; // §96.3: no subject when none was given
  } else {
    const name = checkName(String(args.project), 'project');
    const repoPath = resolve(String(args.repo));
    if (!isGitRepo(repoPath)) throw new OrbitError(`${repoPath} is not a git repository`, { exitCode: 2 });
    root = repoRoot(repoPath);
    await checkPick({ seat, orbiterId, space, say }); // §41 G8: before ownRepoRefs fetches and buildBundle builds
    if (!isClean(root) && !args['allow-dirty']) say('note: the working tree has uncommitted changes; only committed work (HEAD) is sent');
    let mode;
    ({ mode, refs } = ownRepoRefs({ root, args, say }));
    const project = { name, branch: refs.branch, repo: refs.repo, mode };
    if (args['install-cmd'] && args['install-cmd'] !== true) project.installCmd = String(args['install-cmd']);
    if (args['test-cmd'] && args['test-cmd'] !== true) project.testCmd = String(args['test-cmd']);
    spec = { kind: 'ownrepo', project: { name, mode }, repoPath: root, refs };
    body = { kind: 'ownrepo', project };
  }

  const dir = sendDir();
  const file = join(dir, 'in.bundle');
  try {
    const bundle = buildBundle(spec, file, say);
    let created;
    try {
      created = await createWith(mc, {
        transport: 'bundle',
        stationId,
        title,
        brief,
        ...body,
        ...stack,
        ...(space !== undefined && { spaceId: space }), // §32.1 line 9: createTask takes it (§25.3)
        ...progress, // §75.6
        ...reading?.part, // §93.15
        assignedSeatId: orbiterId,
        reviewBy: args['review-by'] && args['review-by'] !== true ? String(args['review-by']) : null,
      }, { tip: spec.kind === 'ownrepo' ? bundle.snapshotOf ?? bundle.start ?? bundle.sha : null });
    } catch (e) { throw withSendHints(e, { ...stack, space, orbiterId, cont, noSubject: !hasRepo && !hasSubject }); }
    const taskId = created.taskId;
    // §93.15 (t-15023, V1794): the reading first, before the upload and before --continue's check: other people may read the task meanwhile
    const notTaken = readingNotTaken(taskId, reading, created);
    if (notTaken) throw await takenBack(mc, notTaken, { taskId, ready: created.state === 'ready', flag: readingFlag(reading) });
    const unfit = !created.already && !created.upload?.url ? 'but minted no upload: it speaks a contract below 0.2' : !created.baseBranch ? 'without naming its base: it speaks a contract below 0.10.0' : null; // §14, §24
    if (unfit) throw await takenBack(mc, new OrbitError(`Mission Control created ${taskId} ${unfit}`, { code: 'mc_too_old' }), { taskId });
    // §96.8: an older createTask ignores continues: the task would start empty, so nothing is uploaded
    if (cont !== undefined && !(created.continues && typeof created.continues === 'object')) throw await takenBack(mc, withoutFiles(taskId, cont), { taskId });
    let conf;
    if (created.already && created.state !== 'sending') conf = { task: { state: created.state } }; // 104.11: its bundle was confirmed before the answer was lost
    else {
      say(`task ${taskId} ${created.already ? 'goes on' : 'created'} (sending); uploading in.bundle…`);
      const resumeWith = `orbit send --resume ${taskId}${root ? ` --repo ${root}` : ''}`;
      try {
        const upload = created.upload ?? (await ofMade(mc, 'createUpload', taskId)).upload; // 104.11: a press found again brings none
        ({ conf } = await uploadAndConfirm({ mc, taskId, upload, file, say }));
      } catch (e) {
        const now = created.already && e.code === 'invalid_state' ? await readOf(mc, taskId) : null;
        if (now === null && created.already && e.code === 'invalid_state') e.unconfirmed = true; // it can't be told
        if (now?.bundles?.in && now.state !== 'cancelled') conf = { task: now, already: true }; // 104.11: the other terminal with this command has finished it meanwhile
        else e.hint = `${e.hint ? `${e.hint}. ` : ''}${goOn(taskId, resumeWith, e)}`;
        if (!conf) throw e;
      }
    }
    const result = { orbiterId, title, stationId, spaceId: conf.task?.spaceId ?? space ?? null, taskId, workBranch: created.workBranch, layout: 2, baseBranch: created.baseBranch, line: created.line, state: conf.task?.state ?? 'ready', bundle: bundleOf(bundle), base: { branch: created.baseBranch, sha: created.continues ? created.continues.base ?? null : bundle.sha, mode: bundle.mode }, ring: conf.ring ?? null, ...(refs?.fetchWarning && { fetchWarning: refs.fetchWarning }), ...(stack.touches && { touches: stack.touches }), ...(conf.already && { already: true }), ...(created.waitsOn && { waitsOn: created.waitsOn }), ...(progress.ringProgress && { ringProgress: true }), ...readingAnswer(created), task: conf.task }; // §96.4: base.sha is continues.base
    print(result, args);
    sayWentAsText(argv, reading, taskId); // §93.15
    return 0;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
