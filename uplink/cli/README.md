# `orbit`: the Uplink CLI

`orbit` makes a Mac or a Windows PC an Orbit seat: it signs you in, enrols this device, sends work to Orbiters (cloud Claude Code
sessions), and brings their results home. Node 22 or newer, ESM, one dependency (`firebase`, for the ring listener). The Claude Code
plugin in `../plugin` wraps it: the SessionStart block, `/orbit:orbit-setup`, `/orbit:orbit-update`, `/orbit:orbit-send`,
`/orbit:orbit-inbox`, `/orbit:orbit-pull`, `/orbit:orbit-status` and the `orbit-watch` skill.

## Set up a device

**Windows 10 or 11** (Claude Code's native install) first needs Node.js 22 or newer (the nodejs.org Windows Installer, or `winget install OpenJS.NodeJS.LTS`; Scoop and nvm-windows work too, Volta doesn't) and Git for Windows (https://git-scm.com/downloads/win); then open a new terminal.

Orbit is invite only: an admin invites your Google account first. Then, inside Claude Code:

```
/plugin marketplace add Airportels/orbit-uplink
/plugin install orbit@orbit
/reload-plugins
/orbit:orbit-setup
```

Start a new Claude Code session afterwards: its first block shows your seat. Without Claude Code:

```
git clone https://github.com/Airportels/orbit-uplink
node orbit-uplink/uplink/cli/bin/orbit.js setup
```

`orbit setup` runs six steps, and each says `done`, `already` (it was there and it works) or `failed`, with the fix:

1. **check:** Node 22 or newer, `git` and `npm` (`claude` is only noted: `orbit update` uses it later);
2. **cli:** installs this CLI as a copy (`npm pack`, then `npm install -g` of the `.tgz`) when `orbit` is missing, older, or can't load
   its dependencies; a newer one is kept. It goes in Node's global folder when you can write there (Homebrew's node, nvm). When that
   folder needs admin rights (the nodejs.org installer puts it in `/usr/local`), setup puts the CLI in your own folder instead,
   `~/.orbit/npm` (`$ORBIT_HOME/npm` when `ORBIT_HOME` is set), and adds one line, ending in `# added by orbit setup`, to your
   shell's startup file so new sessions find it: `~/.zshenv` for zsh; for bash, `~/.bashrc` and the login file bash reads, the
   first of `~/.bash_profile`, `~/.bash_login` and `~/.profile` that exists (it creates `~/.bash_profile` only when none does). The
   step's note names each file it changed; for another shell it changes no file and gives you the line to add. It never uses `sudo`
   and never changes npm's settings. In Node's global folder, the `orbit` your PATH finds must be the copy setup installed: when
   another one comes first, the step fails (`shadowed`), naming it and how to remove it, and runs after that don't install again;
3. **config:** `~/.orbit/config.json`, copied from `--config <file>` or the plugin's clone when missing; an existing one is kept;
4. **signin:** Google sign-in in the browser, kept when it still works;
5. **seat:** this device's ground seat, enrolled once and kept when it still works. A seat that no longer works, or isn't yours, is
   named, never replaced: replacing it is `orbit seat add --ground --force`, your call;
6. **status:** the same check as `orbit status`.

Running it again is safe, and it is how you repair a device. `--json` prints one JSON object (`steps`, `seatId`, `handle`,
`stationId`, and `failed: { step, code, fix }` when a step failed). It never prints a key, a token or an email address.

**The plugin keeps itself up to date (0.21.16).** Before `status`, the `autoupdate` step (also in `--cli-only`, so
`/orbit:orbit-update` runs it) turns on Claude Code's auto-update for the Orbit marketplace, in the user settings of
`CLAUDE_CONFIG_DIR`, else `~/.claude`: `"extraKnownMarketplaces": { "<marketplace>": { "source": …, "autoUpdate": true } }`
([settings reference](https://code.claude.com/docs/en/settings-reference#extraknownmarketplaces); third-party marketplaces
default to off). The source is the one Claude Code already knows (`plugins/known_marketplaces.json`, read, never written). It
says so once, with how to turn it off (`/plugin` → Marketplaces → the marketplace → auto-update off); an auto-update turned off
there stays off, later runs leave it alone, and a marketplace you haven't added is left as it is. When the marketplace was only
in `known_marketplaces.json`, the step says it is now declared in your user settings, and that deleting
`extraKnownMarketplaces.<marketplace>` there removes it. A project's own `.claude/settings.json` or `.claude/settings.local.json`
that declares the marketplace itself decides for that project (Claude Code takes its entry whole): the step says so, and names
the file when the folder it runs in has one without `autoUpdate: true` (it changes no project file). The step then lists the other
Claude Code profile folders beside that one (and `~/.claude`) that have no Orbit plugin, or an older one, each with the one
command that adds or updates it there (in PowerShell, one line that puts the window's own `CLAUDE_CONFIG_DIR` back afterwards and
stops after a step that fails). It installs nothing in them.

Two cases where the line in `~/.zshenv` isn't enough:

- **macOS `path_helper`:** a login zsh runs `/etc/zprofile` after `~/.zshenv`, and its `path_helper` puts the system folders,
  `/usr/local/bin` among them, ahead of the line. So an old `orbit` in `/usr/local/bin` (from an earlier `sudo npm install -g`, say)
  wins over the one in `~/.orbit/npm`: remove it (`sudo rm /usr/local/bin/orbit`).
- **`ZDOTDIR`:** with `ZDOTDIR` exported, zsh reads `$ZDOTDIR/.zshenv` instead of `~/.zshenv`: add the line there.

To undo the install in your own folder: remove the line ending in `# added by orbit setup` from each file the `cli` step named
(`~/.zshenv`, or `~/.bashrc` and bash's login file), and remove the folder `~/.orbit/npm`.

## Commands

```
orbit setup [--station <s>] [--account <label>] [--config <file>] [--json]   set this device up, or repair it (above)
orbit setup --cli-only [--json]   bring only this CLI to this copy's version and check it (in Claude Code: /orbit:orbit-update, which brings it to the plugin's version)
                                  Both make Orbit Claude Code's status line (below); --no-statusline skips that once
orbit login                                           Google sign-in in the browser → ~/.orbit/person.json. Any Google account an admin invited;
                                                      a refusal says why (not invited, a domain Orbit doesn't take, an unverified email),
                                                      exits 1 and leaves person.json as it was
orbit seat add --ground [--account <label>]           enrol this device's ground seat → ~/.orbit/seat.json
orbit seat add --cloud --account <label>              a 30-day orbiter seat token and the first prompt for a cloud seat (non-slot orbiters)
orbit enrol [--if-needed] [--token <t>]               enrol with ORBIT_ENROL_TOKEN (a cloud seat's session start runs it)
orbit slot add --account <label> [--station s] [--key-to-stdout]   admins: mint a pool slot; Mission Control generates its id (obt-001),
                                                      printed with its key once on this terminal, the paste block and the slot's first prompt
orbit slot rotate <seatId> [--key-to-stdout]          admins: a fresh key for a slot (the old key dies at once); seat id and doorbell kept
orbit slot list [--station s] [--live]                admins: the station's slots: seat id, name, account, state, doorbell, lastSeenAt,
                                                      slot state, epoch, recycledAt, bound person; --live leaves out retired slots
orbit slot recycle <seatId> [--force [--warned t-1,t-2]] [--epoch <n>]
                                                      admins: a fresh session for a slot: epoch + 1, the old session stopped; work in
                                                      its hands refuses it; --force shows those tasks and asks first; --warned names them
orbit slot prompt <seatId> [--for-wake]               admins: the paste instructions and the first prompt again (never the key), with
                                                      a new start code when the slot needs one; --for-wake: a saved wake's, no code
orbit admin seats [--all] [--station s]               admins: every seat of the station; --all includes retired seats
orbit admin cancel <taskId> --reason "…"              admins: cancel any task but a closed or cancelled one
orbit admin retire <seatId> [--force] [--yes]         admins: retire a seat for good (its key dies at once); asks on a terminal unless --yes
orbit send <orbiterId> --title "…" [--brief-file f] [--continue <taskId> | --repo <path> --project <name> [--mode full|snapshot]
           [--line <branch>] [--after <taskId>] [--touches a/,b/]] [--space <id>] [--secret | --only <handles> | --share <handles>]
           [--ring-progress]                          send a task; `orbit send --help` lists every flag
                                                      without --repo it is a no-repo task, which starts empty (--subject is a label
                                                      only); --continue <taskId> goes on from that finished task's files (Mission
                                                      Control 0.25.0), and the files sent with it come along too;
                                                      --no-bring-files beside it leaves those behind
                                                      --secret, --only <handles>, --share <handles> (Mission Control 0.25.0): who can
                                                      read it; the send prints who can. A handle in --review-by lets nobody read it
                                                      --ring-progress (Mission Control 0.22.1): the Orbiter's progress reports ring this session
                                                      too, at most one every 5 minutes; follow progress with orbit watch, never by polling
orbit send --resume <taskId> [--repo <path>]          finish an interrupted send
orbit stations [--json]                               the stations you are in: id, name, kind, open tasks (the id is what --space takes)
orbit orbiters [--station s] [--json]                 the Orbiters you hold: id, name, state, pool, current task. orbit send takes these,
                                                      your station's own Orbiter, and the web default where your station has none
orbit orbiters update <id> [--station s] [--json]     ask Mission Control to update that Orbiter's Uplink (one you may update)
orbit orbiters update --all [--include-spares] [--station s] [--json]
                                                      every Orbiter of the station (the owner); spares only with --include-spares
orbit pause <orbiterId> [--note "…"] [--json]         pause an Orbiter (Mission Control 0.23.7): it finishes the task on hand, then
                                                      takes nothing new until unpaused; prints `pausing after t-…` or `paused`
orbit unpause <orbiterId> [--json]                    unpause it: it takes work again. orbit orbiters shows paused or pausing
orbit inbox [--json] [--all] [--fyi] [--no-runs]      your open items first (most urgent first), then your tasks, newest first
                                                      --no-runs: no Formation run results or landings (a cheaper read when you need only
                                                      your tasks); read it once per ring, never on a timer
                                                      [--old] [--fresh]: --old lists delivered tasks with no change in
                                                      14 days too; --fresh asks again within a minute
orbit answer <itemId> [<optionId | "text">]           answer one of your items; a note on its task, and the seat is rung
orbit clear <itemId>                                  clear one of your items (an action, wake, alert or FYI)
orbit pull <taskId> [--repo <path>] [--out <dir>]     bring the work home (your own tasks: another person's is read with orbit task show)
orbit close <taskId> [--pr <n>] [--force]             close a task you created
orbit steer <taskId> "<words>" | --body-file <f>      a blocked task of yours: tell its Orbiter how to get past the block
orbit cancel <taskId>                                 a blocked task of yours: abort it (Mission Control 0.16.0)
                                                      answer, pull, close, steer and cancel take --as-owner | --take-over: on a
                                                      task another session identity owns, they ask first and exit 3
orbit session new <name> | use <name> [--take-over] | default | list | retire <name> | untrack | track
                                                      this Claude Code session's identity (Mission Control 0.15.0)
orbit watch [--timeout <s>] [--since last] [--json]   wait for a ring for this seat, print it, exit (a background command)
                                                      --timeout: 60 s or more (1–59 waits 60 s); 0 or none waits without a limit
orbit status [--hook] [--json]                        seat, station, version, update notice, pending counts
orbit statusline [off | on | status [--json]]         Claude Code's status line (below): off puts your own back, on turns Orbit's back
orbit usage [--usage n] [--five-hour n] [--weekly-resets iso] [--five-hour-resets iso] [--model id] [--effort e] [--json]
                                                      this device's Claude usage: with flags, save and send it; with none, show it
orbit task start --title "…" [--space <id>] [--json]   a ground task for this Claude Code session's request (Mission Control 0.21.13)
orbit task report --did "…" [--did "…"] [--state s] [--need s] [--next s]   a progress report on it (Did / State / Need / Next)
orbit task done --did "…" [--state s]                 its final report: the task is done
orbit task current [--json]                           this session's open ground task, if any
orbit task list (--space <id> | --shared) [--states a,b] [--limit n] [--cursor c] [--json]
                                                      a space's tasks, or the tasks shared with you (Mission Control 0.25.0); one you
                                                      can't read shows as "Secret task" or "Private task"
orbit task show <taskId> [--json]                     one task as this device reads it: its brief, newest report and notes
orbit task reading <taskId | runId> (--default | --share <handles> | --only <handles> | --secret) [--json]
                                                      who may read a task or run you sent (Mission Control 0.25.0)
orbit update                                          update the plugin and reinstall this CLI (as a copy)
orbit heartbeat [--state s] [--doorbell <pr>]         one heartbeat (orbiters register their doorbell with it)
orbit --version [--check-deps]                        the version; --check-deps exits 1 when the CLI can't load its dependencies
```

An example: `orbit send alice-orbiter-1 --title "Draft the plan" --brief-file brief.md` sends a no-repo task to alice's Orbiter,
and `orbit send alice-orbiter-1 --title "Revise the plan" --brief-file brief.md --continue t-12` sends one that goes on from t-12's
files. What was sent with t-12 comes along too; `--no-bring-files` leaves it behind. Add `--secret`, or
`--only kai,mo`, when only you, or you and those people, may read it.

## Files and environment

`$ORBIT_HOME` (default `~/.orbit`, mode 0700) holds `config.json`, `person.json` and `seat.json`, all 0600. On Windows the default
is `%USERPROFILE%\.orbit` (your home folder as Node sees it; `HOME` is ignored there), and files have no POSIX modes. A key or token
is never printed. `config.json` is the web config (`mcUrl`, the Firebase web config, `marketplace`): run `orbit setup` (or copy
setup/orbit-config.json); `config.example.json` shows its shape. Nothing on the device reaches the factory repo or needs a GitHub
credential.

| Variable | Meaning |
| --- | --- |
| `ORBIT_HOME` | where the three files live (default `~/.orbit`; on Windows `%USERPROFILE%\.orbit`) |
| `ORBIT_MC_URL` | Mission Control's base URL (overrides `config.json`) |
| `ORBIT_ENROL_TOKEN` | the orbiter seat token for `orbit enrol` (an environment secret in the cloud) |
| `ORBIT_DEBUG` | stack traces and the watcher's connection log |

## Seats

`orbit seat add --ground` and `orbit enrol` store `seat.json` the moment Mission Control answers, before the seat's details are read:
the key exists nowhere else by then. If reading them fails, the key stays stored, a warning says so, and the next `orbit status` or
`orbit send` completes the record.

## The inbox: items for you

An **item** is something waiting for you, not for a seat: an Orbiter's question (`go`: pick one of 2–5 options; `decision`: an
option or, where it allows, a text answer; `action`: something to do), or Mission Control's own (`wake`: start `orbit watch` on a
ground seat whose watcher isn't running; `alert`: a ring that failed, or a task delivered with a need; `fyi`: delivered, closed,
recycled, behind on Uplink). Items need `orbit login`; a seat key can't read them.

- `orbit inbox`: your open items (FYIs only with `--fyi`) above your tasks, the most urgent first: an item whose task is blocked, then
  go and decision, then action, then wake and alert. Each item shows its id, kind, task, title, who raised it, why, what it blocks,
  and its options with the recommended one first (marked `*`), then the command that closes it.
  Delivered tasks with no change in 14 days are left out, and a line says so; `--old` lists them too. A second run of the same
  session within a minute asks nothing and prints one line. It never says that nothing is new: wait with `orbit watch` (the one that
  is armed, or arm one and run `orbit inbox` once after its armed line), or use `--fresh` to ask now. After a ring the inbox always asks.
- `orbit answer <itemId> <optionId | "text">`: a word that is one of the item's option ids is sent as the option, anything else as
  text (only where the item allows text). `--option` / `--text` force one. An action takes no answer (`orbit answer <itemId>` =
  done). Your answer becomes a note on the task, a blocked task of yours is readied again, and its Orbiter is rung.
- `orbit clear <itemId>`: an action, wake, alert or FYI. A go or decision is answered, not cleared. An item that is how a blocked
  task's block reaches you (a `stuck` item, or a blocked report's ask) can't be cleared while the task is blocked: steer or cancel the
  task instead.
- **A blocked task** (Mission Control 0.16.0) reaches you as a `stuck` item with the Orbiter's need, or as its ask. Your ways out:
  `orbit steer <taskId> "<words>"` (or `--body-file <f>`; your words go to the Orbiter as they are, up to 4,000 characters, and the
  task is readied again), or `orbit cancel <taskId>` (only a blocked task). The Console can also relay it to the Mac session that
  owns it: `orbit inbox` lists relayed tasks first and marks them picked up, and `orbit status` and the session's start block count
  the blocked tasks waiting on this identity. A cancelled task shows who cancelled it, when and why for a day without `--all`.
  Against a Mission Control older than 0.16.0, `orbit steer` and `orbit cancel` say it needs 0.16.0.
- A Claude session on this Mac **never answers an item on its own**: it shows the item and leaves `orbit answer` to you, unless you
  tell it which answer to send.

## Pool slots (admins): the key once, on the terminal

- `orbit slot add --account <label>` takes no name: Mission Control generates the slot's id (`obt-001`, `obt-002` …) and the command
  prints it. Name the cloud environment exactly that. The key is written **once to the terminal** (one line
  `SECRET  network secret value: <key>`), never to stdout unless `--key-to-stdout`, never into `--json`, never under `$ORBIT_HOME`.
  Without a terminal and without `--key-to-stdout` the command stops before anything is minted. stdout gets the paste block: the
  environment's name, the network secret (the host of Mission Control's URL, exactly; header `Authorization`; prefix `Bearer `), the
  variable `ORBIT_MC_URL`, and the slot's first prompt.
- `orbit slot rotate <seatId>`: the same print rule; the old key dies the moment the call answers (seat id and doorbell kept); paste
  the new value, then start a fresh session.
- `orbit slot list`: a table without hashes or keys, with each slot's display name (`-` while it has none) beside its id. `--live`
  (0.21.12) asks Mission Control (0.21.8 and later) for live slots only: retired slots are left out.
- `orbit slot recycle <seatId> [--force [--warned t-1,t-2]] [--epoch <n>]`: a fresh session for the slot. The old session is stopped
  on its next call to Mission Control; key and doorbell are kept. Work in the Orbiter's hands refuses it (`slot_busy`): hold it
  instead, so it finishes and takes nothing new. Only when it is stuck, `--force` (0.23.0) asks for a plain recycle first, which an
  idle slot takes as it is; on `slot_busy` it prints on stderr each task in its hands, when Orbit last heard from it and that work
  not pushed is lost, then asks for a yes on the terminal. A yes forces it, naming the tasks it printed: claimed and working tasks
  go back to `ready` for the next session, a blocked one stays blocked. Anything else sends nothing (exit 1). With no terminal it
  stops (exit 2, `no_terminal`) and names the ids to pass: `--warned t-1,t-2` forces it with those ids and doesn't ask. A task that
  isn't named stops it again (`slot_busy`). It prints the new epoch, the released tasks and the three steps (archive the old session
  at once, start a new one in the environment, paste the first prompt: `orbit slot prompt`). It sends the epoch you saw (`--epoch`,
  else the one `orbit slot list` shows at the start), in every call: when someone recycled the slot meanwhile, nothing is done, it
  says so and exits 1.
- `orbit admin seats`, `orbit admin cancel <taskId> --reason "…"` and `orbit admin retire <seatId>`: every seat; cancelling any task
  but a closed or cancelled one (the reason is required); retiring a seat for good (its key dies at once, its id is never reused;
  claimed or working tasks refuse it unless `--force`). Retiring can't be undone, so the command asks on a terminal unless `--yes`.
  Without the permission, Mission Control answers `not_allowed` and the hint names what your role lacks.

## Bundles: this Mac never touches the factory

- `orbit send` builds a git bundle of your work in a throw-away repo under `$ORBIT_HOME/tmp` (nothing lands in your repo), creates
  the task, uploads the bundle to the signed URL Mission Control gives, and confirms it (the Orbiter is rung). Without `--repo` it
  is no-repo work: no code goes along, and from Mission Control 0.25.0 the task starts from a base of its own, empty unless
  `--continue <taskId>` brings an earlier task's folder, and the files sent with it unless `--no-bring-files` is there
  (`--subject` is a label only, and its root commit names nothing);
  `--repo <path> --project <name>` sends your repo: the line's tip on its remote as the shared base, plus your
  `HEAD` when it differs (your unpushed commits ride on the task, never on the shared base). A file over 95 MB in history, Git LFS,
  a pack over 500 MB or a shallow clone switch it to snapshot mode (one commit of the current tree), and it says so.
  The bundle's folder (`$ORBIT_HOME/tmp/send-…`) goes when the send ends, in whatever way; what a send that was killed left there goes at a
  send a day later, never the folder of a send that still runs, and nothing else.
- Stacking your own tasks: `--after <taskId>` waits on one of your own tasks and starts from its work; `--touches a/,b/` names the
  folders a task writes, and a send that overlaps one of your busy tasks stacks after it (`waiting on t-NNNN`).
- A send that fails after the task is created leaves it `sending`: `orbit send --resume <taskId>` finishes it, and the failure's hint
  says so, also when Mission Control asked to wait at the upload or the confirm. `orbit status` and
  `orbit inbox` list such tasks with that command.
- A send that got no answer (or was stopped) is found again by running the same command within a day: it asks Mission Control (from
  0.30.0) for that very send first and sends only where nothing was made; after an answer, the same command is a new send.
- `orbit pull <taskId>`: own-repo work arrives as a local branch `orbit/<taskId>` (snapshot work as patches on it); no-repo work as
  files under `--out`; a no-repo delivery with no files prints "nothing to bring home" and exits 0. Uplink never pushes to your
  origin. It brings home your own tasks only: a crewmate's run result or repo task is "another person's task" (exit 2); read it with
  `orbit task show <taskId>`.
- `orbit inbox` and `orbit status` say when Mission Control cut a list: from 0.25.0 each list holds at most the newest 500 tasks, or
  2,000 when it asks for open states only ("only the newest 500 are listed").
- `orbit close <taskId>`: Mission Control merges a no-repo task's result and closes the task; it refuses before `orbit pull` unless
  `--force`.

## Your Claude usage: the status line

Orbit keeps a record of each person's Claude plan usage, the 5-hour window and the week, even for work that never leaves their
computer. Claude Code gives those two meters only to its status-line command, so on a computer whose seat is a ground seat,
`orbit setup` (and `/orbit:orbit-update`) makes Orbit that command, in your Claude Code user settings (`~/.claude/settings.json`, or
`settings.json` in `CLAUDE_CONFIG_DIR`): `"statusLine": { "type": "command", "command": "<orbit> statusline" }`. A computer set up
before 0.19.0 gets the same once, at its first session start on 0.19.0, with the line
`Orbit now reads this device's Claude usage through Claude Code's status line; ...`; if it can't use the file, it says why once and
leaves it (`orbit statusline on` tries again).

- **Where Claude Code runs no status line, the device reports nothing:** in a folder you haven't trusted (Claude Code shows the
  status line only after you accept the workspace trust prompt), and when `disableAllHooks` is set in your settings (it turns the
  status line off too). Trust the folder, or take `disableAllHooks` out, and the next refresh reports again.

- **Your own status line stays.** If you had one, its command is kept in Orbit's folder and Orbit runs it, with the same input:
  what it prints is what you see. With none, Orbit's own line shows: `Orbit · <session name> · 5h 12% · week 41%`. It gets 30
  seconds, and it is stopped, with anything it started, when Claude Code cancels the run or the 30 seconds are up. Once it has
  ended by itself Orbit stops nothing: a background job your script starts (a cache it refreshes, say) carries on, as it did before
  Orbit. What it writes to stderr goes to Claude Code's debug log, as before. If you remove your own status line while Orbit's is
  on, it stays removed: Orbit's own line shows, and `off` takes the key out. If Orbit's folder was removed, Orbit can't tell
  whether you had a status line of your own: it says so once, and if you had one, set it again in that settings file, then run
  `orbit statusline on`.
- **What it sends**, only when a meter moves by a point or a reset time changes (at most once a minute), or every 30 minutes: the
  two figures, their reset times and the Claude session's id. From Mission Control 0.21.13 it adds what the
  session spent: the token counts of its finished model calls, read from this session's transcript and summed by day (Asia/Bangkok)
  and model (input, output, cache reads, cache writes); the model and effort the session runs on; and the email of the Claude
  account signed in (from `.claude.json` in `CLAUDE_CONFIG_DIR` or your home folder, never printed). Never your folder, cost, or
  any text of the transcript: only those counts. Each call is counted once: what was sent is marked in Orbit's folder
  (`spend-mark.json`, `spend-pending.json`), a send that fails keeps its counts for the next one, and a session with tokens to send
  but no meter change sends them at most once a minute. From Mission Control 0.30.0 a send whose answer never came (the network, a closed
  laptop) is kept under a name in `spend-out.json` and goes again under it with the next one, so Mission Control counts it once. It never slows the line: the line never waits on the network, and a send
  that fails is dropped (the next change sends).
- **The file:** setup changes only the `statusLine` key in its text, every other byte as it was (0.21.16); only when it can't (a
  key written twice, say) does it rewrite the file whole, its indent, line ends and byte-order mark kept, after a copy of the file
  as it was in Orbit's `backups/` (`…before-reformat.json`), and it says so: "settings.json was reformatted; the old file is at
  <path>". The `autoupdate` step writes the same way. And a file with a second name (a hard link) is left alone, as any file
  Orbit can't use: setup says why. The backup of your own file is in
  Orbit's folder (`backups/`, readable only by you; `orbit statusline status` says where), never beside your settings: the first
  copy that holds a status line of your own is never overwritten. Orbit writes its own record before it changes the file, so the
  file never changes without it. A file that isn't valid JSON, belongs to another user (a setup run under `sudo`), or can't be
  written, is left alone: setup says why and goes on.
- **On Windows** Claude Code runs the status line through Git Bash when it's installed, else PowerShell, so Orbit writes a command
  both run: forward slashes and a first word without quotes (`node C:/Users/you/.orbit/npm/node_modules/@airportels/orbit-cli/bin/orbit.js
  statusline`, the script in double quotes if its path has a space; `orbit.cmd statusline` when node can't be named that way, since
  PowerShell's default policy refuses npm's `orbit.ps1`). Your own status line runs through the same shell Claude Code would use:
  Git Bash (`CLAUDE_CODE_GIT_BASH_PATH`, else the one beside git, in Program Files, in your user's Programs folder or scoop's),
  else Windows PowerShell; `orbit statusline status` says which, and where it was found. It gets 30 seconds. On Windows a run that
  is ended outright gives Orbit no signal, so when Claude Code cancels a run that way your own status line runs to its own end;
  whether Claude Code ends a run that way is checked on a real device before the release.
- **Off:** `orbit statusline off` puts your own status line back (or removes the setting) and is remembered: later setups and
  updates leave it off. While it is off Orbit saves and sends nothing, even where the file it couldn't change still names it. `orbit statusline on` turns it back; `orbit statusline status` says which. `orbit setup --no-statusline`
  skips the step once.
- **Where no status line runs** (`claude -p`, and the Claude desktop app's sessions), a session that can read the plan's limits
  passes them to `orbit usage --five-hour <0–1> --usage <0–1>`; Orbit's session-start block asks it to.
- Orbit's folder holds `statusline.json` (on or off, your own status line), `usage.json` (the last figures) and
  `usage-send.json` (the last send), and from 0.21.13 `spend-mark.json`, `spend-pending.json` and `spend-send.json` (above).
- **`spend-out.json`** holds the token counts that left and have had no answer yet, for each Claude session up to five blocks with a
  name, a time and their days; they stay in `spend-pending.json` too until an answer comes. `orbit task report`, `orbit task done`, `orbit usage`
  and the status line send them again by themselves. Delete neither file: without `spend-out.json` those counts are new again, and may be counted twice.

## Ground tasks: `orbit task` and the plugin's hooks

From Mission Control 0.21.13 a request you make in Claude Code on a computer with a ground seat is a ground task:
Mission Control shows it beside the Orbiters' tasks, with its reports and what it spent. Claude names it and reports it with
`orbit task`; the plugin's hooks remind it to.

- `orbit task start --title "…"` opens the session's task (`--space <id>` puts it in a space: the id `orbit stations` prints). A
  session has one open task: a second start says which is open and exits 3. `orbit task report --did "…"` posts a progress
  report, `orbit task done --did "…"` the final one, which closes the task; each carries what the session spent since the last
  report. `orbit task current` names the open task. The tasks are kept in Orbit's folder (`ground-task.json`).
- **The hooks** (in the plugin's `hooks/hooks.json`): when you send a prompt, Claude is told this session's task, or that it has
  none; before Edit, Write, NotebookEdit or a Bash command (but `orbit …` itself) with no open task, the tool is held once with
  `orbit task start --title "…"` as the way on (Read, Grep and Glob always work); when Claude ends a turn that changed something and
  has not reported, it is asked once to run `orbit task report` (Claude Code's `stop_hook_active` ends it there).
- **They never stop your work.** A hook never calls Mission Control, gets 8 seconds, and on any error lets the tool through and
  counts a skip, sent with the next report. When `orbit task start` finds the session isn't tracked at Mission Control (404
  `session_not_tracked`) and you haven't untracked it, it registers the session as the SessionStart hook does and starts once more
  (0.21.16). When it can't reach Mission Control, gets an error from it, or the session still isn't tracked there, it says so and exits 0, and for the next 15 minutes the tools go through without a task (one
  line and one skip a turn); then it asks again. `orbit task done … && orbit task start …` passes as one command. They do nothing until this computer has a ground seat and has seen Mission Control
  0.21.13 or later in the last hour, nor where the CLI is older than the plugin's hooks.
- **Off:** `orbit session untrack` turns them off for this Claude Code session (on this computer first, even when Mission Control
  can't be reached), and no spend is read or sent for it; `orbit session track` turns them back on, and what the session spent
  while off is never sent.
- **A slow start (0.21.16).** When the SessionStart hook's `groundSession` start gets no answer in 1.5 seconds, the block is
  printed at once and a detached `orbit session start --retry` sends the same start a few more times over about 30 seconds (it
  prints nothing and stops at the first answer or refusal, or once something else has bound the session). The start waits in
  Orbit's folder (`sessions/starts/`) until then, and `orbit task start` uses it if the session still isn't tracked.

## Rings and updates

`orbit watch` listens for a ring for this seat and exits on the first one: 0 a ring, 2 no seat or a config, credential or sign-in
error, 3 a listen error, 4 `--timeout`, 130 / 143 stopped. `--since last` wakes on a ring that landed while no watcher ran.

`orbit login` serves its page on a one-shot local server; the page's callback must carry the login's random state, so no other page
can post a token to it.

`orbit update` updates the marketplace and the plugin when there is a marketplace clone. It installs this CLI as a copy of the version given by `--to`, or else the latest one Mission Control names (from the clone when it holds that version, else from the source copy), where the running `orbit` lives, and checks the orbit a new session runs. It has up to 375 seconds. Nothing updates the CLI at a session start: when Orbit's Update line says the CLI is older than the plugin, run /orbit:orbit-update in Claude Code.
