// orbit send <orbiterId> --title "…" [--brief-file f | --brief "…"] (--subject <name> | --repo <path> --project <name>
//            [--mode full|snapshot] [--line <branch>] [--after <taskId>] [--touches a/,b/] [--install-cmd c] [--test-cmd c])
//            [--space <spaceId>] [--review-by x] [--json]
// orbit send --resume <taskId> [--repo <path>] [--json]
// orbit send --formation <name> [--repo owner/name] --title "…" [--brief-file f | --brief "…"] [--space <spaceId>] [--json]
// orbit send <orbiterId> --to-repo [Owner/name] [--after <taskId> | --line <branch>] --title "…" [--brief-file f | --brief "…"] [--space <spaceId>] [--json]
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
import { readFileSync, rmSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { parseArgs } from '../args.js';
import { requireSeat, readPerson } from '../store.js';
import { seatClient, personClient } from '../mc.js';
import { getIdToken } from '../auth.js';
import { OrbitError, McError, workTargetHint } from '../errors.js';
import { makeSubjectBundle, makeRepoBundle, prePushCheck, checkName, tmpDir } from '../factory.js';
import { resolveSendRefs, lineFor } from '../repo.js';
import { putBundle } from '../bundle.js';
import { isGitRepo, repoRoot, isClean, originRepo, sameRepo, unpushedOnHead, githubRepoOf } from '../git.js';
import { completeSeat } from './seat.js';

const USAGE = 'orbit send <orbiterId> --title "…" [--brief-file f | --brief "…"] (--subject <name> | --repo <path> --project <name> [--mode full|snapshot] [--line <branch>] [--after <taskId>] [--touches a/,b/]) [--space <id>] | orbit send --resume <taskId> [--repo <path>] | orbit send --formation <name> [--repo owner/name] --title "…" [--brief-file f] [--space <id>]';
const FORMATION_USAGE = 'orbit send --formation <name> [--repo owner/name] --title "…" [--brief-file f | --brief "…"] [--space <id>] [--json]';
export const SEND_HELP = `usage: orbit send <orbiterId> --title "…" (--subject <name> | --repo <path> --project <name>) [options]
       orbit send --resume <taskId> [--repo <path>]
       orbit send --formation <name> [--repo owner/name] --title "…" [--brief-file f] [--space <id>]

  --title "…"           the task's title (≤ 120 characters)
  --brief-file <f>      the brief, from a file (or --brief "…"; default: the title)
  --subject <name>      a no-repo task: its result lands in the factory under the subject
  --repo <path>         an own-repo task: the repo it works on (with --project <name>)
  --project <name>      the project's name in the station
  --mode full|snapshot  how the repo's history travels (default: the pre-push check decides)
  --line <branch>       the repo branch whose shared base the task starts from (default: the current branch)
  --after <taskId>      stack on one of your own tasks in the same project (§24.5)
  --touches a/,b/       the folders the task writes (default: the whole repo)
  --space <id>          the station (a space) the task lives in (default: your own; see orbit stations)
  --install-cmd <c>, --test-cmd <c>, --review-by <x>
  --resume <taskId>     finish an interrupted send
  --to-repo [Owner/name] send the work to the Orbiter's attached repo instead of the Factory (Mission Control 0.21.7):
                        no Owner/name lets the Orbiter's setting pick. Nothing is built or uploaded: the Orbiter starts from
                        the repo on GitHub, so push your work first. With --after <taskId> (your repo task on the same repo)
                        or --line <branch> (the branch to start from); no --subject, --repo, --project, --touches or --mode
  --formation <name>    send to a Formation (a team of Orbiters, Mission Control 0.20.0) instead of an Orbiter: its
                        orchestrator takes the work in and runs the Formation's map. No Orbiter id, --subject, --project,
                        --mode, --after, --touches, --line, --review-by, --install-cmd or --test-cmd; --repo is then one of
                        the Formation's repos, as owner/name, https://github.com/owner/name or git@github.com:owner/name.git.
                        Nothing is built or uploaded. The run's gates and questions come to your inbox; its result comes to
                        this session (a ring, and orbit inbox lists it as a result row: orbit pull <taskId> brings the work
                        home) and to the Desk, where you accept it
  --json                one JSON line: the task, its branches, its spaceId and the bundle (with --formation: the run)

  The Orbiter is checked before anything is built: one you hold (orbit orbiters), the station's own, or the web default.
`;
const s12 = (sha) => String(sha).slice(0, 12);

/** in.bundle for a spec: { kind: "norepo", subject: { name } } or { kind: "ownrepo", project: { name, mode }, repoPath, refs? }. */
function buildBundle(spec, out, say) {
  if (spec.kind === 'norepo') {
    const b = makeSubjectBundle({ name: spec.subject.name, out });
    say(`subject ${spec.subject.name}: in.bundle holds one root commit (README.md, ${s12(b.sha)}, ${b.size} bytes)`);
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

/** --line, the pre-push check and §24.3's refs for an own-repo send → { mode, refs }. */
function ownRepoRefs({ root, args, say, line = null, mode: given = null, resumed = false }) {
  const check = prePushCheck(root, 'HEAD');
  const mode = given ?? (args.mode && args.mode !== true ? String(args.mode) : check.mode);
  if (!['full', 'snapshot'].includes(mode)) throw new OrbitError('--mode must be full or snapshot', { exitCode: 2 });
  if (mode === 'full' && check.mode === 'snapshot') {
    if (resumed) throw new OrbitError(`this task was sent in full mode, but the repo now fails the pre-push check (${check.reasons.join('; ')})`, { exitCode: 2, hint: 'cancel it and send again (it then goes in snapshot mode)' });
    throw new OrbitError(`--mode full refused: ${check.reasons.join('; ')}`, { exitCode: 2, hint: 'use --mode snapshot (or leave --mode out)' });
  }
  if (check.mode === 'snapshot' && mode === 'snapshot' && !args.mode && !given) say(`pre-push check: switching to snapshot mode (${check.reasons.join('; ')})`);
  const refs = resolveSendRefs({ repoPath: root, line: line ?? (args.line && args.line !== true ? String(args.line) : null), mode });
  if (refs.fetchWarning) say(`note: ${refs.fetchWarning}`);
  return { mode, refs };
}

async function uploadAndConfirm({ mc, taskId, upload, file, say }) {
  const remint = async () => {
    say('the upload URL was refused or the network failed once; minting a fresh one');
    return (await mc.call('createUpload', { taskId })).upload;
  };
  const put = await putBundle(upload, file, { remint });
  say(`in.bundle uploaded (${put.bytes} bytes); confirming…`);
  const conf = await mc.call('confirmUpload', { taskId });
  return { put, conf };
}

function print(result, args) {
  if (args.json) { const { task, ...rest } = result; console.log(JSON.stringify({ ...rest, ...(task?.after && { after: task.after }) })); return; }
  console.log(`task ${result.taskId} ${result.resumed ? 'resumed and ' : ''}sent to ${result.orbiterId}: "${result.title}"`);
  if (result.spaceId) console.log(`station (space): ${result.spaceId}`);
  console.log(`bundle: ${result.bundle.mode}, ${result.bundle.size} bytes, tip ${s12(result.bundle.tip)}${result.bundle.start && result.bundle.start !== result.bundle.tip ? `, start ${s12(result.bundle.start)}` : ''} (confirmed; the orbiter lands it on ${result.base.branch})`);
  if (result.layout === 2) {
    console.log(`baseBranch: ${result.baseBranch}`);
    console.log(`line: ${result.line}`);
  }
  for (const l of stackLines(result.task, result.waitsOn)) console.log(l);
  console.log(`taskId: ${result.taskId}`);
  console.log(`workBranch: ${result.workBranch}`);
  if (result.ring) console.log(result.ring.ok ? `ring: ok (${result.ring.target}${result.ring.mode ? `, ${result.ring.mode}` : ''})` : `ring: failed (${result.ring.error}); the orbiter will see the task on its next poll`);
  console.log('next: arm `orbit watch` as a background command (skill orbit-watch); it exits when the orbiter reports.');
}

/** §25.3's refusals of `--space` (§32.1 line 9), in words: → an OrbitError, or null when `e` isn't one of them. */
function spaceRefusal(e, { space, after }) {
  if (!(e instanceof McError) || !space) return null;
  const words = {
    not_found: [`you aren't in that station: ${space} isn't a station (a space) of yours`, 'see orbit stations for the ones you are in'],
    station_archived: [`that station is archived: ${space} takes no new tasks`, 'send it to another station (orbit stations), or leave --space out for your own'],
    too_many_open_here: [`you have too many open tasks in that station: ${space} is at its limit (maxOpen)`, 'close or cancel one of your tasks there first, or send it to another station'],
  }[e.code];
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
  const [words, hint] = PICK_WORDS[code] ?? [(x) => `${x} can't take a task now (${code})`, 'see orbit orbiters'];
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
function withSendHints(e, { after, space, orbiterId }) {
  const words = spaceRefusal(e, { space, after });
  if (words) return words;
  if (!(e instanceof McError)) return e;
  if (PICK_WORDS[e.code]) { // §41 G8: Mission Control's message as it came, without the `createTask:` prefix and the HTTP status
    const message = typeof e.body === 'object' && typeof e.body?.error?.message === 'string' ? e.body.error.message : e.message;
    return new OrbitError(`${message} [${e.code}]`, { code: e.code, exitCode: 1, hint: PICK_WORDS[e.code][1] });
  }
  const d = (e.body && typeof e.body === 'object' ? e.body.error?.details : null) ?? {};
  const ids = Array.isArray(d.taskIds) ? d.taskIds : [];
  switch (e.code) {
    case 'folder_busy':
      e.hint = `your busy task${ids.length === 1 ? '' : 's'} ${ids.join(', ')} write${ids.length === 1 ? 's' : ''} the same folders on this line. Stack on one with --after <id> (${ids.join(' or ')}), or narrow --touches to folders ${ids.length === 1 ? 'it does' : 'they do'} not write`;
      break;
    case 'repo_registered': e.hint = `this repo is the station's project "${d.project}": send with --project ${d.project}`; break;
    case 'project_taken': e.hint = `"${d.project}" already names another repo (or a no-repo subject) in this station: pick another --project`; break;
    case 'line_clash': e.hint = `line "${d.line}" of this project already comes from another branch of the repo: send from that branch, or name another with --line`; break;
    case 'orbiter_too_old': e.hint = 'that orbiter runs an Uplink below 0.10.0 and cannot take a task on a shared base: it updates at its next session start; send to another orbiter meanwhile'; break;
    case 'bad_after': e.hint = '--after names one of your own full-mode own-repo tasks in the same project, not cancelled'; break;
    case 'not_found': if (after) e.hint = `--after ${after}: no such task of yours`; break;
    case 'bad_touches': e.hint = 'one comma-separated value of folder prefixes relative to the repo root, each ending in /, like --touches console/,docs/'; break;
    case 'repo_only': e.hint = workTargetHint(e.code, e.body, { orbiterId }); break; // §60.8: a Factory pick to a repo_only Orbiter
    default: break;
  }
  return e;
}

/** --after and --touches for a --repo send (§24.5) → { after?, touches? }. */
function stacking(args, hasSubject) {
  const out = {};
  for (const flag of ['after', 'touches']) {
    if (args[flag] === undefined) continue;
    if (hasSubject) throw new OrbitError(`--${flag} is for --repo sends (a subject's tasks never stack and share no folders)`, { exitCode: 2 });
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
  const { task } = await mc.call('getTask', { taskId });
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
  if (task.kind === 'norepo') spec = { kind: 'norepo', subject: { name: task.subject.name } };
  else {
    const repoPath = resolve(args.repo && args.repo !== true ? String(args.repo) : process.cwd());
    if (!isGitRepo(repoPath)) throw new OrbitError(`${repoPath} is not a git repository; pass --repo <path to project ${task.project.name}>`, { exitCode: 2 });
    const root = repoRoot(repoPath);
    if (layout2) { // §24.3 again, on the line the task was registered with
      const { mode, refs } = ownRepoRefs({ root, args, say, line: task.project.branch, mode: task.project.mode ?? 'full', resumed: true });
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
  const dir = tmpDir('send');
  const file = join(dir, 'in.bundle');
  try {
    const bundle = buildBundle(spec, file, say);
    const { upload } = await mc.call('createUpload', { taskId });
    const { conf } = await uploadAndConfirm({ mc, taskId, upload, file, say });
    const result = { orbiterId: task.assignedSeatId, title: task.title, stationId: task.stationId, spaceId: conf.task?.spaceId ?? task.spaceId ?? null, taskId, workBranch: task.workBranch, ...(layout2 && { layout: 2, baseBranch, line: task.project?.line ?? 'main' }), state: conf.task?.state ?? 'ready', resumed: true, bundle: bundleOf(bundle), base: { branch: baseBranch, sha: bundle.sha, mode: bundle.mode }, ring: conf.ring ?? null, ...(spec.refs?.fetchWarning && { fetchWarning: spec.refs.fetchWarning }), ...(conf.already && { already: true }), task: conf.task };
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
export function formationRepoOf(v) {
  if (v === true || String(v).trim() === '') throw new OrbitError(`--repo needs one of the Formation's repos, as owner/name\nusage: ${FORMATION_USAGE}`, { exitCode: 2 });
  const raw = String(v).trim();
  const local = () => new OrbitError(`--repo ${raw} looks like a local path: with --formation, --repo names one of the Formation's repos on GitHub, as ${REPO_FORMS} (its members work in the copy attached to them)`, { code: 'bad_repo', exitCode: 2, hint: 'the Formation\'s Repos tab in the Console lists them; leave --repo out for a factory run' });
  const notAForm = () => new OrbitError(`--repo ${raw} isn't a form --formation takes: give one of the Formation's repos as ${REPO_FORMS}`, { code: 'bad_repo', exitCode: 2, hint: 'the Formation\'s Repos tab in the Console lists them; leave --repo out for a factory run' });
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
/** createTask { formation }'s refusals (56.7, sendToFormation's checks) in plain words: code → (name, details, repo) → [words, hint]. */
export const FORMATION_WORDS = Object.freeze({
  not_found: (name) => [`there's no Formation called "${name}" that you can send to in this station`, 'the Console lists your Formations (Formations); a person Formation takes work from its owner only'],
  formation_archived: (name) => [`the Formation "${name}" is archived: it takes no new work`, 'send to another Formation, or ask its managers'],
  not_allowed: (name) => [`you may not send work to the Formation "${name}": a station Formation takes work from its managers and anyone allowed to send tasks (task.send); a person Formation from its owner`, 'ask an admin of your organisation'],
  no_map: (name, d) => [Array.isArray(d.roles) && d.roles.length
    ? `the Formation "${name}" can't take work yet: no member holds the role${d.roles.length === 1 ? '' : 's'} ${d.roles.join(', ')}`
    : `the Formation "${name}" can't take work yet: it has no map`, 'its managers finish it in the Console (Formations): a map, and a member for every role on it'],
  bad_repo: (name, _d, repo) => [`${repo ?? 'that repo'} isn't one of the Formation "${name}"'s repos (or it is being removed)`, "the Formation's Repos tab in the Console lists them; leave --repo out for a factory run"],
  not_attached_everywhere: (name, d, repo) => [`${repo ?? 'that repo'} isn't attached to every member of the Formation "${name}" yet${Array.isArray(d.waiting) && d.waiting.length ? `: still waiting for ${d.waiting.join(', ')}` : ''}`, "the station's owner attaches it (Settings → Repos); send again once it is, or leave --repo out"],
  too_many_open: () => ['you have as many open tasks and runs as a person may have (each run counts as one)', 'close or cancel one first'],
});
/** A createTask refusal of a Formation send → an OrbitError in plain words (exit 1), or the error as it came. */
function formationRefusal(e, { name, repo, space }) {
  if (!(e instanceof McError)) return e;
  const d = (e.body && typeof e.body === 'object' ? e.body.error?.details : null) ?? {};
  if (e.status === 400 && ['bad_transport', 'bad_request'].includes(e.code) && /transport|kind must be|norepo|ownrepo/i.test(e.message)) {
    return new OrbitError('this station\'s Mission Control takes no Formation sends: it runs a contract below 0.20.0', { code: 'mc_too_old', exitCode: 1, hint: 'Formations come with Mission Control 0.20.0; send to an Orbiter meanwhile (orbit send <orbiterId> …)' });
  }
  const spaceWords = e.code === 'not_found' && !/space/i.test(e.message) ? null : spaceRefusal(e, { space });
  if (spaceWords) return spaceWords;
  const words = FORMATION_WORDS[e.code];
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
  // t-0830: what a Formation send would otherwise ignore is refused, as --touches is
  const ignored = { line: 'a run\'s branch is Mission Control\'s (with --repo, its members work on the repo\'s branch for the run)', 'review-by': 'the Formation\'s gates and its managers decide who approves', 'install-cmd': 'the Formation\'s roles say how its members build and test', 'test-cmd': 'the Formation\'s roles say how its members build and test' };
  for (const [flag, why] of Object.entries(ignored)) if (args[flag] !== undefined) throw usage(`--${flag} isn't for a Formation send: ${why}`);
  if (args.brief !== undefined && args['brief-file'] !== undefined) throw usage('give the brief once: --brief-file or --brief, not both');
  if (args.resume !== undefined) throw usage('--resume finishes an interrupted Orbiter send; a Formation send uploads nothing');
  const repo = args.repo === undefined ? null : formationRepoOf(args.repo);
  const title = args.title && args.title !== true ? String(args.title).trim() : '';
  if (!title) throw usage('missing --title');
  if (cps(title) > RUN_TITLE_MAX) throw new OrbitError(`title is ${cps(title)} characters; the limit is ${RUN_TITLE_MAX}`, { exitCode: 2 });
  let brief;
  if (args['brief-file'] && args['brief-file'] !== true) brief = readFileSync(String(args['brief-file']), 'utf8');
  else if (args.brief && args.brief !== true) brief = String(args.brief);
  else brief = title;
  if (!brief.trim()) throw usage('the brief is empty');
  if (cps(brief) > BRIEF_MAX) throw new OrbitError(`brief is ${cps(brief)} characters; the limit is 20,000`, { exitCode: 2 });
  return { name, repo, title, brief };
}
/** orbit send --formation: createTask { formation } → the run id and "intake". */
async function sendFormation({ args, space, say }) {
  const { name, repo, title, brief } = formationInput(args);
  const seat = await completeSeat(requireSeat());
  const mc = seatClient(seat);
  let created;
  try {
    created = await mc.call('createTask', { formation: { name, ...(repo && { repo }) }, title, brief, ...(space !== undefined && { spaceId: space }) });
  } catch (e) { throw formationRefusal(e, { name, repo, space }); }
  if (!created?.runId) throw new OrbitError('Mission Control answered the Formation send without a run: it speaks a contract below 0.20.0', { code: 'mc_too_old', exitCode: 1, hint: 'Formations come with Mission Control 0.20.0; send to an Orbiter meanwhile (orbit send <orbiterId> …)' });
  const state = created.state ?? 'intake';
  if (args.json) { console.log(JSON.stringify({ runId: created.runId, state, formation: name, title, stationId: seat.stationId, spaceId: space ?? null, repo })); return 0; }
  say(`run ${created.runId} sent to the Formation "${name}": "${title}" (${state})`);
  if (space !== undefined) say(`station (space): ${space}`);
  if (repo) say(`repo: ${repo}`);
  say(`runId: ${created.runId}`);
  say(`state: ${state}`);
  say('next: its orchestrator takes it in. Its gates and questions come to your inbox (orbit inbox), and the result to your Desk.');
  return 0;
}

// ── §60.8: orbit send <orbiter> --to-repo ──
const TO_REPO_USAGE = 'orbit send <orbiterId> --to-repo [Owner/name] [--after <taskId> | --line <branch>] --title "…" [--brief-file f | --brief "…"] [--space <id>] [--json]';
/** --to-repo's value: true (no name) → null; Owner/name, https://github.com/Owner/name or git@github.com:Owner/name(.git) → "Owner/name". */
export function toRepoOf(v) {
  if (v === true) return null;
  const raw = String(v).trim();
  // t-1252 (N3): only a bare --to-repo leaves the pick to the Orbiter's setting (V659); an explicit empty value is a mistake
  if (!raw) throw new OrbitError(`--to-repo "${String(v)}" names no repo: give Owner/name, or no value at all to let the Orbiter's setting pick\nusage: ${TO_REPO_USAGE}`, { exitCode: 2 });
  if (raw.toLowerCase() === 'factory') throw new OrbitError(`--to-repo names a repo; to send to the Factory leave --to-repo out and send with --subject <name>, or --repo <path> --project <name>\nusage: ${TO_REPO_USAGE}`, { exitCode: 2 });
  const url = githubRepoOf(raw);
  if (url) return url;
  if (REPO_RE.test(raw) && !raw.split('/').some((x) => x === '.' || x === '..')) return raw;
  throw new OrbitError(`--to-repo ${raw} isn't a repo: give Owner/name (or https://github.com/Owner/name), or no value to let the Orbiter's setting pick. The Orbiter comes first: orbit send <orbiterId> --to-repo …\nusage: ${TO_REPO_USAGE}`, { code: 'bad_repo', exitCode: 2 });
}
/** The usage checks of a --to-repo send, before any call. → { orbiterId, repo, after?, line?, title, brief }. */
function toRepoInput(args) {
  const usage = (m) => new OrbitError(`${m}\nusage: ${TO_REPO_USAGE}`, { exitCode: 2 });
  for (const flag of ['repo', 'project', 'subject', 'touches', 'mode', 'resume', 'formation', 'install-cmd', 'test-cmd']) {
    if (args[flag] !== undefined) throw usage(`--${flag} isn't for a --to-repo send: ${flag === 'repo' || flag === 'project' || flag === 'subject' || flag === 'touches' || flag === 'mode' ? 'it sends to the Factory, with a bundle; --to-repo sends the brief to the Orbiter\'s attached repo' : flag === 'resume' ? 'a --to-repo send uploads nothing, so there is nothing to resume' : flag === 'formation' ? 'a Formation run names its repo with --formation <name> --repo owner/name' : 'the repo\'s own setup decides how it builds and tests'}`);
  }
  if (args.after !== undefined && args.line !== undefined) throw usage('--after and --line both name where the task starts: give one (--after starts from that task\'s branch)');
  for (const flag of ['after', 'line']) if (args[flag] === true || (args[flag] !== undefined && String(args[flag]).trim() === '')) throw usage(`--${flag} needs a value`);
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
  return { orbiterId, repo, ...(args.after !== undefined && { after: String(args.after).trim() }), ...(args.line !== undefined && { line: String(args.line).trim() }), title, brief };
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
function toRepoRefusal(e, { orbiterId, space, after, line }) {
  if (!(e instanceof McError)) return e;
  // t-1252 (S3): Mission Control 0.21.6 refuses { kind norepo, repo } as missing_subject before any transport check; both mean "no §60.8"
  if (e.status === 400 && (e.code === 'bad_transport' || e.code === 'missing_subject')) return new OrbitError('this station\'s Mission Control takes no --to-repo send: it runs a contract below 0.21.7, where every task goes through the Factory', { code: 'mc_too_old', exitCode: 1, hint: 'send with --subject <name>, or --repo <path> --project <name>, meanwhile' });
  // t-1296 (t-1275 N2): a --line-only send names a line too, so it gets the same hint
  if (e.code === 'orbiter_too_old' && (after ?? line) !== undefined) e.hint = `${orbiterId} runs an Uplink below 0.21.7, which can't start a repo task from another task's branch or a named line: send without --after or --line, or to another Orbiter`;
  else if (e.code === 'orbiter_too_old') e.hint = `${orbiterId} runs an Uplink below the one repo work needs: it updates at its next session start`;
  else if (e.code === 'not_found' && after) e.hint = `--after ${after}: no such task of yours`;
  else {
    const hint = workTargetHint(e.code, e.body, { orbiterId, toRepo: true });
    if (hint) e.hint = hint;
    else return withSendHints(e, { space, orbiterId });
  }
  return e;
}
/** orbit send <orbiter> --to-repo: createTask { repo } → the task and its target, printed. */
async function sendToRepo({ args, space, say }) {
  const input = toRepoInput(args); // usage checks, then the clone check: both before any call
  assertPushedClone(process.cwd(), input.repo);
  const seat = await completeSeat(requireSeat());
  const mc = seatClient(seat);
  let created;
  try {
    created = await mc.call('createTask', {
      stationId: seat.stationId, kind: 'norepo', title: input.title, brief: input.brief, assignedSeatId: input.orbiterId,
      repo: input.repo, ...(input.after !== undefined && { after: input.after }), ...(input.line !== undefined && { line: input.line }),
      ...(space !== undefined && { spaceId: space }),
      reviewBy: args['review-by'] && args['review-by'] !== true ? String(args['review-by']) : null,
    });
  } catch (e) { throw toRepoRefusal(e, { orbiterId: input.orbiterId, space, after: input.after, line: input.line }); }
  if (!created?.taskId) throw new OrbitError('createTask returned no task', { code: 'bad_answer' });
  const target = created.target?.target === 'repo' && typeof created.repo === 'string' ? created.repo : null;
  if (!target) throw new OrbitError(`Mission Control created ${created.taskId} without saying it goes to a repo: it speaks a contract below 0.21.7`, { code: 'mc_too_old', hint: `cancel ${created.taskId} (orbit cancel ${created.taskId}) and send with --subject or --repo --project meanwhile` });
  const out = { taskId: created.taskId, orbiterId: input.orbiterId, title: input.title, stationId: seat.stationId, spaceId: space ?? null, state: created.state ?? 'ready', target: created.target, repo: target, repoBranch: created.repoBranch ?? null, ...(input.after !== undefined && { after: input.after }), ...(input.line !== undefined && { line: input.line }), ring: created.ring ?? null };
  if (args.json) { console.log(JSON.stringify(out)); return 0; }
  say(`task ${out.taskId} sent to ${out.orbiterId}: "${out.title}"`);
  if (space !== undefined) say(`station (space): ${space}`);
  say(`Goes to ${target}${out.repoBranch ? ` (branch ${out.repoBranch})` : ''}`);
  if (input.line !== undefined) say(`starts from ${target}'s ${input.line}`);
  if (out.state === 'waiting' && input.after) say(`waiting on ${input.after}; it starts from that task's branch when it delivers`);
  else if (input.after) say(`stacked after ${input.after}: the Orbiter starts from its branch`);
  say(`taskId: ${out.taskId}`);
  say(`state: ${out.state}`);
  if (out.ring) say(out.ring.ok ? `ring: ok (${out.ring.target}${out.ring.mode ? `, ${out.ring.mode}` : ''})` : `ring: failed (${out.ring.error}); the orbiter will see the task on its next poll`);
  say(`next: the Orbiter works in ${target} and opens a PR there; its report comes to the Factory as usual. Arm \`orbit watch\` as a background command (skill orbit-watch).`);
  return 0;
}

export async function run(argv) {
  const args = parseArgs(argv, { booleans: ['json', 'allow-dirty', 'help'], aliases: { h: 'help' } });
  if (args.help) { process.stdout.write(SEND_HELP); return 0; } // before the seat: help needs none
  const say = (m) => { if (!args.json) console.log(m); };
  if (args.space !== undefined && (args.space === true || String(args.space).trim() === '')) throw new OrbitError(`--space needs a station (a space) id\nusage: ${USAGE}`, { exitCode: 2 });
  if (args.space !== undefined && args.resume) throw new OrbitError('--space is for a new send: a resumed task keeps the station it was sent to', { exitCode: 2 });
  const space = args.space !== undefined ? String(args.space).trim() : undefined;
  if (args['to-repo'] !== undefined) return sendToRepo({ args, space, say }); // §60.8: its usage and clone checks come before any call
  if (args.formation !== undefined) return sendFormation({ args, space, say }); // §56.9: its usage checks come before the seat's first call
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
  const hasSubject = args.subject && args.subject !== true;
  const hasRepo = args.repo && args.repo !== true;
  if (hasSubject === hasRepo) throw new OrbitError(`say one of --subject <name> or --repo <path> --project <name>\nusage: ${USAGE}`, { exitCode: 2 });
  if (hasSubject && args.line !== undefined) throw new OrbitError('--line is for --repo sends (a subject\'s line is always main)', { exitCode: 2 });
  // §41 G8: the --mode and --line values are usage checks, so they come before the Orbiter check (ownRepoRefs tests them again)
  if (hasRepo && args.mode && args.mode !== true && !['full', 'snapshot'].includes(String(args.mode))) throw new OrbitError('--mode must be full or snapshot', { exitCode: 2 });
  if (hasRepo && args.line && args.line !== true) lineFor(String(args.line)); // an empty --line is the default line, as ownRepoRefs reads it
  const stack = stacking(args, hasSubject);

  const stationId = seat.stationId;
  let spec, body, root = null, refs = null;
  if (hasSubject) {
    const name = checkName(String(args.subject), 'subject');
    await checkPick({ seat, orbiterId, space, say }); // §41 G8: after every usage check, before anything is built
    spec = { kind: 'norepo', subject: { name } };
    body = { kind: 'norepo', subject: { name } };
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

  const dir = tmpDir('send');
  const file = join(dir, 'in.bundle');
  try {
    const bundle = buildBundle(spec, file, say);
    let created;
    try {
      created = await mc.call('createTask', {
        transport: 'bundle',
        stationId,
        title,
        brief,
        ...body,
        ...stack,
        ...(space !== undefined && { spaceId: space }), // §32.1 line 9: createTask takes it (§25.3)
        assignedSeatId: orbiterId,
        reviewBy: args['review-by'] && args['review-by'] !== true ? String(args['review-by']) : null,
      });
    } catch (e) { throw withSendHints(e, { ...stack, space, orbiterId }); }
    if (!created?.taskId) throw new OrbitError('createTask returned no task', { code: 'bad_answer' });
    const taskId = created.taskId;
    if (!created.upload?.url) throw new OrbitError(`Mission Control created ${taskId} but minted no upload: it speaks a contract below 0.2`, { code: 'mc_too_old', hint: 'Mission Control must run contract 0.2.0 for the bundle transport (§14)' });
    if (!created.baseBranch) throw new OrbitError(`Mission Control created ${taskId} without naming its base: it speaks a contract below 0.10.0`, { code: 'mc_too_old', hint: 'cancel it (it is "sending"), and update Mission Control to contract 0.10.0 (§24) before this Uplink sends' });
    say(`task ${taskId} created (sending); uploading in.bundle…`);
    let conf;
    try {
      ({ conf } = await uploadAndConfirm({ mc, taskId, upload: created.upload, file, say }));
    } catch (e) {
      e.hint = `${e.hint ? `${e.hint}. ` : ''}Task ${taskId} is still "sending": run orbit send --resume ${taskId}${root ? ` --repo ${root}` : ''} to upload again`;
      throw e;
    }
    const result = { orbiterId, title, stationId, spaceId: conf.task?.spaceId ?? space ?? null, taskId, workBranch: created.workBranch, layout: 2, baseBranch: created.baseBranch, line: created.line, state: conf.task?.state ?? 'ready', bundle: bundleOf(bundle), base: { branch: created.baseBranch, sha: bundle.sha, mode: bundle.mode }, ring: conf.ring ?? null, ...(refs?.fetchWarning && { fetchWarning: refs.fetchWarning }), ...(stack.touches && { touches: stack.touches }), ...(conf.already && { already: true }), ...(created.waitsOn && { waitsOn: created.waitsOn }), task: conf.task };
    print(result, args);
    return 0;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
