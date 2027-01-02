#!/usr/bin/env node
// orbit: the Uplink CLI (CONTRACT v0.5.2 §8, §14, §15, §16, §18; §20 (v0.8.0); §24 (v0.10.0); §32.1 lines 9 and 12 (v0.12.0); §33.4, §34.3,
// §35.2 and §36.4 (v0.13.0): generated slot ids, sign-in from any invited account, orbit setup, --version --check-deps; §41 (v0.13.5):
// orbit orbiters, the status line, the send check; §52.7 (v0.15.0): orbit session, and conflict 2's flags on close, pull and answer;
// §57.4 (v0.19.0): orbit statusline and orbit usage, this device's Claude usage; §56.9 (v0.20.0's Mission Control): orbit send --formation;
// §69.4 and §70.3 (0.21.13): spend on those posts, orbit task and the plugin's orbit hook; §82.7 (0.21.22): orbit pause and orbit unpause;
// §83.8 (0.22.0): orbit formation var get and set, and parked runs in orbit runs and orbit run).
// Node 22, ESM.
import { homedir } from 'node:os';
import { writeSync } from 'node:fs';
import { join } from 'node:path';
import { UPLINK_VERSION, CONTRACT_VERSION, CLI_ROOT } from '../src/version.js';
import { isWindows } from '../src/platform.js';

// §37 W20: on win32 the help names the real folder (%USERPROFILE%\.orbit), never ~/
const HOME_WORDS = isWindows() ? join(homedir(), '.orbit') : '~/.orbit';

const COMMANDS = {
  setup: () => import('../src/commands/setup.js'),
  login: () => import('../src/commands/login.js'),
  seat: () => import('../src/commands/seat.js'),
  enrol: () => import('../src/commands/enrol.js'),
  slot: () => import('../src/commands/slot.js'),
  admin: () => import('../src/commands/admin.js'),
  send: () => import('../src/commands/send.js'),
  stations: () => import('../src/commands/stations.js'),
  orbiters: () => import('../src/commands/orbiters.js'), // §41 G6
  inbox: () => import('../src/commands/inbox.js'),
  answer: () => import('../src/commands/answer.js'),
  clear: () => import('../src/commands/clear.js'),
  pull: () => import('../src/commands/pull.js'),
  close: () => import('../src/commands/close.js'),
  watch: () => import('../src/commands/watch.js'),
  status: () => import('../src/commands/status.js'),
  update: () => import('../src/commands/update.js'),
  heartbeat: () => import('../src/commands/heartbeat.js'),
  session: () => import('../src/commands/session.js'), // §52.7
  steer: () => import('../src/commands/steer.js'), // §53.4
  cancel: () => import('../src/commands/cancel.js'), // §53.4
  statusline: () => import('../src/commands/statusline.js'), // §57.4
  usage: () => import('../src/commands/usage.js'), // §57.4
  task: () => import('../src/commands/task.js'), // §70.3 (0.21.13)
  runs: () => import('../src/commands/runs.js').then((m) => ({ run: m.runRuns })), // §73.6 (0.21.15)
  run: () => import('../src/commands/runs.js').then((m) => ({ run: m.runRun })), // §73.6 (0.21.15)
  pause: () => import('../src/commands/pause.js'), // §82.7 (0.21.22)
  unpause: () => import('../src/commands/pause.js').then((m) => ({ run: m.runUnpause })), // §82.7 (0.21.22)
  formation: () => import('../src/commands/formation.js'), // §83.8 (0.22.0)
  hook: () => import('../src/commands/hook.js'), // §70.3: the plugin's three hooks (not in the help)
};

/** §75.5: the commands that change a task or an item: after one, failing or not, every session's next orbit inbox asks (src/inbox-last.js). */
const ASK_AGAIN = new Set(['send', 'answer', 'clear', 'close', 'steer', 'cancel']);

/** §75.5 (R66-U2B): typed, and someone waits for the answer: a wait of up to a minute is waited out, once. Never a hook's, the status line's or the watch's. */
const WAITS = new Set([...ASK_AGAIN, 'inbox', 'pull']);

const HELP = `orbit ${UPLINK_VERSION} (contract ${CONTRACT_VERSION}): Orbit Uplink

  orbit setup [--station <s>] [--account <label>] [--config <file>] [--json]
                                                       set this device up in one go: checks Node 22+, git and npm, installs this CLI (a copy),
                                                       the config, the Google sign-in, the ground seat and its status; safe to run again
                                                       (it repairs what is broken). In Claude Code: /orbit:orbit-setup
                                                       It also makes Orbit Claude Code's status line (orbit statusline); --no-statusline skips that
  orbit setup --cli-only [--json]                      brings only this CLI to this copy's version (check, cli, verify, statusline). In Claude Code: /orbit:orbit-update
  orbit login                                          person Google sign-in (browser); stores ${join(HOME_WORDS, 'person.json')} (Orbit is invite only:
                                                       an admin invites your Google account first)
  orbit seat add --ground [--account <label>]          enrol this device's ground seat
  orbit seat add --cloud --account <label>             print the preset first prompt for a new cloud seat (non-slot orbiters)
  orbit enrol [--if-needed] [--token <t>]              enrol with ORBIT_ENROL_TOKEN (cloud seats)
  orbit slot add --account <label> [--station s] [--key-to-stdout]
                                                       mint a pool slot (createSlot): Mission Control generates its id (obt-NNN), printed with
                                                       the key once on this terminal; paste instructions + the pool first prompt
  orbit slot rotate <seatId> [--key-to-stdout]         a fresh key for a slot (the old one dies at once); same seat id and doorbell
  orbit slot list [--station s]                        the station's slots: seat id, name, account, state, doorbell, lastSeenAt, slot state, epoch,
                                                       recycledAt, bound person
  orbit slot recycle <seatId> [--force [--warned t-1,t-2]]
                                                       a fresh session for a slot (recycleSlot, §16): epoch + 1, the old session fenced; refused while
                                                       work is in its hands (hold it instead); --force shows those tasks and asks for a yes first, then
                                                       releases them (work not pushed is lost); --warned: the ids it showed, no question (no terminal)
  orbit slot prompt <seatId> [--for-wake]              reprint the paste instructions and the pool first prompt for a slot (no key: it stays the network secret),
                                                       with a new start code once its slot is checked (§94); --for-wake: a saved wake's prompt, no code
  orbit admin seats [--all] [--station s]              every seat of the station (listSeats): id, kind, account, state, lastSeenAt, slot state, epoch, retired; --all includes retired seats
  orbit admin cancel <taskId> --reason "..."           cancel any task but a closed or cancelled one (adminCancelTask); the reason is required
  orbit admin retire <seatId> [--force] [--yes]        retire a seat for good (retireSeat): its key dies at once; asks on a terminal unless --yes; --force cancels its claimed/working tasks
  orbit send <orbiterId> --title "..." [--brief-file f] [--continue <taskId> | --repo <path> --project <name> [--mode full|snapshot]]
             [--space <id>] [--secret | --only <handles> | --share <handles>] [--ring-progress]
                                                       build in.bundle, create the task, upload, confirm (the orbiter is rung);
                                                       without --repo a no-repo task, which starts empty (--subject is a label only);
                                                       --continue <taskId>: go on from that finished task's files (Mission Control 0.25.0);
                                                       --space <id>: the station (a space) the task lives in (orbit send --help);
                                                       --secret, --only, --share: who can read it (Mission Control 0.25.0);
                                                       --ring-progress: its progress reports ring this session too (watch, never poll)
  orbit stations [--json]                              the stations (spaces) you are in: id, name, kind, open tasks
  orbit orbiters [--station s] [--json]                the Orbiters you hold: id, name, state, pool, current task; orbit send takes these
                                                       (and your station's own Orbiter, or the web default)
  orbit orbiters update <id> [--station s] [--json]   §54.6: ask Mission Control to update that Orbiter's Uplink (one you may update)
  orbit orbiters update --all [--include-spares] [--station s] [--json]
                                                       every Orbiter of the station (the owner); spares only with --include-spares
  orbit pause <orbiterId> [--note "…"] [--json]        §82 (Mission Control 0.23.7): the Orbiter finishes its task, then takes nothing new
                                                       until it is unpaused; prints its state (pausing after t-…, or paused). --note: why
  orbit unpause <orbiterId> [--json]                   it takes work again. orbit orbiters shows paused or pausing in a row's state
  orbit formation var get <formation> [--station s] [--json]
                                                       §83 (Mission Control 0.24.0): a Formation's variables (by its id or name): each On or
                                                       Off, who set it, from where and when, its note, its time limit, the runs parked on it
  orbit formation var set <formation> <name> on|off [--note "…"] [--json]
                                                       flip one, naming this device's ground seat; prints e.g. deploying: On → Off · released 3 runs.
                                                       A run parked at a Wait until card goes on by itself when its variable allows it
  orbit send --resume <taskId> [--repo <path>]         finish an interrupted send (rebuild, re-mint the upload, upload, confirm)
  orbit send --formation <name> [--repo owner/name] --title "..." [--brief-file f] [--space <id>] [--result here|desk] [--check]
                                                       send work to a Formation, a team of Orbiters (§56, Mission Control 0.20.0):
                                                       its orchestrator takes it in; no Orbiter is named and nothing is uploaded.
                                                       Prints the run id; its gates and questions come to your inbox; a run's result
                                                       comes to your Desk, and to this session when the Formation (or --result here)
                                                       says so (a ring; a result row in orbit inbox; orbit pull; orbit close accepts it).
                                                       From Mission Control 0.21.15 a ready check runs first (--check: only it);
                                                       --result here|desk: where this run's result lands
  orbit runs [--done | --all] [--limit N] [--json]     the Formation runs I sent (§73.6, Mission Control 0.21.15): id, state, the current
                                                       step and its Orbiter, title, Formation, when it started; open ones unless --done/--all.
                                                       A parked run (§83) says where: parked at 'Wait until deploying is Off' since 14:02
  orbit run <runId> [--json]                           one run: where it works, its settings, its steps, its result and landing
  orbit inbox [--json] [--all] [--fyi] [--no-runs]     my finished Formation runs' results, then my open items (most urgent first; FYIs with --fyi), then my tasks, newest first, with their latest report
                                                       [--old] [--fresh]: --old lists delivered tasks with no change in 14 days too; --fresh asks again within a minute
                                                       (without it, a second run of the same session within a minute asks nothing and says so, unless a ring,
                                                       a watch or a send came between)
  orbit answer <itemId> [<optionId | "text">] [--as-owner | --take-over]
                                                       answer one of my items (answerItem, §20): a go's option, a decision's option or text, an action done;
                                                       a note on its task, and the seat is rung. Yours to run: a session answers only when you tell it to
  orbit clear <itemId>                                 clear one of my items (clearItem, §20): an action, wake, alert or fyi
  orbit pull <taskId> [--repo <path>] [--out <dir>] [--as-owner | --take-over]
                                                       bring the work home from out.bundle (a repo task from GitHub; a Formation
                                                       run's result: the run's branch, read-only). Your own tasks only: another
                                                       person's is read with orbit task show
  orbit close <taskId> [--pr <n>] [--force] [--as-owner | --take-over]
                                                       close a task I created (Mission Control merges a no-repo task's factory PR server-side)
                                                       On a task another session identity of this device owns, answer, pull and close ask
                                                       first (exit 3): --as-owner acts as that identity here, --take-over moves the task here
  orbit steer <taskId> "<words>" | --body-file <f> [--as-owner | --take-over]
                                                       tell the Orbiter of a blocked task you sent how to get past its block (§53,
                                                       Mission Control 0.16.0): your words go as given, and the task is ready again
  orbit cancel <taskId> [--as-owner | --take-over]     abort a blocked task you sent (its branch stays). Steer and cancel are yours to
                                                       run: a session runs them only on your own words. --as-owner makes this Claude
                                                       session that identity, so a later --take-over from it moves nothing
  orbit session new <name> | use <name> [--take-over] | default | list | retire <name> | untrack | track
                                                       this Claude Code session's identity (§52, Mission Control 0.15.0): replies to its
                                                       tasks ring only it; the default is everyone else's. new, use, untrack and track need
                                                       a Claude Code session; use exits 3 when another active tab holds the name.
                                                       orbit session start --hook is the plugin's start hook's (the block, by identity)
  orbit watch [--timeout <s>] [--json]                 block until a ring for this seat, print it, exit (background command; --timeout 60 s or more, 0 or none: no limit)
  orbit status [--hook] [--json]                       seat, station, version, pending counts (a ground seat also tells Mission Control this computer's name)
  orbit statusline [off | on | status [--json]]        Claude Code's status line: reads this device's two usage meters (5 hours, the week), sends
                                                       them for a ground seat when they change, and shows your own status line (kept) or Orbit's;
                                                       off puts your own back (remembered), on turns it back, status says which
  orbit usage [--usage n] [--five-hour n] [--weekly-resets iso] [--five-hour-resets iso] [--model id] [--effort word] [--json]
                                                       this device's usage: with flags (0–1, ISO times) save and send it (where no status line
                                                       runs, as in the desktop app), with this session's spend; with none, show what is saved
  orbit task start --title "…" [--space <spaceId>]     a ground session's work as ground tasks (§70): one per request; report / done post
  orbit task report --did "…" [--state] [--need] [--next]   on the open task, with this session's spend; current prints it
  orbit task done --did "…" | orbit task current
  orbit task list (--space <id> | --shared) [--states a,b] [--limit n] [--cursor c]   a space's tasks, or those shared with you
                                                       (Mission Control 0.25.0); a task you can't read shows as "Secret task" or "Private task"
  orbit task show <taskId>                             one task as this device reads it: its brief, newest report, notes
  orbit task reading <taskId | runId> (--default | --share <handles> | --only <handles> | --secret)
                                                       who may read a task or run you sent (Mission Control 0.25.0)
  orbit update                                         update Uplink now
  orbit heartbeat [--state s] [--doorbell <pr>]        seat heartbeat; orbiters register their doorbell with it
  orbit --version [--check-deps]                       the version; --check-deps exits 1 when the CLI can't load its dependencies

Files: $ORBIT_HOME (default ${HOME_WORDS}): config.json, person.json, seat.json (all 0600); sessions/<Claude session id>.json, this
Claude Code session's identity (0600); statusline.json (on or off, your own status line kept), usage.json (the saved usage) and
usage-send.json (the last send) (0600); spend-mark.json and spend-pending.json (§69: what was read, what waits to be sent),
ground-task.json (each session's open task), ground-turns/ and hook-skipped.json (the hooks') (0600);
inbox-last/ (when each session last read its inbox: a time and a hash, no task) (0600); sends/ (a send that has no answer yet: a random
id and a time under a hash, for a day) (0600); tmp/ for bundles in flight. Env: ORBIT_MC_URL, CLAUDE_CODE_SESSION_ID (set by Claude Code).
A slot key is shown once on the terminal (never stdout unless --key-to-stdout, never in --json, never on disk); paste it into the
cloud environment's network secret for the Mission Control host (§15.6).
The device never touches the factory: code travels as git bundles through Mission Control (no gh, no GitHub credential).
`;

async function main(argv) {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') {
    process.stdout.write(HELP);
    return 0;
  }
  if (cmd === '--version' || cmd === '-v' || cmd === 'version') {
    console.log(UPLINK_VERSION);
    // §35.2 step 2: --check-deps proves this installed copy can load its npm dependency (orbit watch needs firebase): exit 1 when not
    // §42 U12: all three of watch.js' modules, in its order; the first that fails is named (never `orbit setup`: an older CLI)
    if (rest.includes('--check-deps')) {
      for (const m of ['firebase/app', 'firebase/auth', 'firebase/database']) {
        try {
          await import(m);
        } catch (e) {
          process.stderr.write(`orbit: ${m} can't be loaded from ${CLI_ROOT} (${e.code ?? e.message}): reinstall the CLI (/orbit:orbit-update in Claude Code, or /orbit:orbit-setup)\n`);
          return 1;
        }
      }
    }
    return 0;
  }
  const load = COMMANDS[cmd];
  if (!load) {
    process.stderr.write(`orbit: unknown command "${cmd}"\n${HELP}`);
    return 2;
  }
  const mod = await load();
  // §75.5 (Uplink 0.21.18): Mission Control's 429 too_many_calls stops the command where the call was made: one line, exit 1
  const { onOverUse, waitOnce } = await import('../src/mc.js');
  if (WAITS.has(cmd)) waitOnce((line) => writeSync(2, `orbit: ${line}\n`)); // R66-U2B: a wait of a minute at most, once
  onOverUse((e) => { writeSync(2, `orbit: ${e.message}\n`); process.exit(1); });
  if ((ASK_AGAIN.has(cmd) && !mod.changesNothing?.(rest)) || cmd === 'watch') { // §91.3: a refused send (or its --help) writes nothing
    const { askAgain } = await import('../src/inbox-last.js');
    askAgain(); // for one that is killed outright; a watch that is still arming: the inbox run beside it asks (its armed line comes later)
    if (cmd !== 'watch') { // the watch writes its own marks, when it is armed and at a ring, and has its own signal handlers
      process.on('exit', askAgain); // every other end: done, failed, or stopped by the 429 above
      // a signal's default action skips 'exit': end as it would (128 + its number), through 'exit', so a change Mission Control made is marked
      const { stopSignals } = await import('../src/watch.js');
      // SIGHUP (a closed terminal) too: stopSignals names it on Windows alone, for the watch
      for (const [sig, code] of new Map([...stopSignals(), ['SIGHUP', 129]])) process.once(sig, () => process.exit(code));
    }
  }
  const code = await mod.run(rest);
  return typeof code === 'number' ? code : 0;
}

main(process.argv.slice(2)).then(
  (code) => { process.exitCode = code; },
  (err) => {
    const msg = err?.message ?? String(err);
    process.stderr.write(`orbit: ${msg}\n`);
    if (err?.hint) process.stderr.write(`  hint: ${err.hint}\n`);
    if (process.env.ORBIT_DEBUG) process.stderr.write((err?.stack ?? '') + '\n');
    process.exitCode = err?.exitCode ?? 1;
  },
);
