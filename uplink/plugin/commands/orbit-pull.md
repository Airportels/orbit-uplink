---
description: Bring an Orbit task's work home from its out.bundle (own-repo → a local branch orbit/<taskId>; no repo → ./orbit-pull/tasks/<taskId>)
argument-hint: <taskId> [--repo <path>] [--out <dir>]
allowed-tools: Bash(orbit pull:*), PowerShell(orbit.cmd pull:*), Bash(orbit usage:*), PowerShell(orbit.cmd usage:*), Bash(orbit inbox:*), PowerShell(orbit.cmd inbox:*), Bash(orbit close:*), PowerShell(orbit.cmd close:*), Bash(git log:*), PowerShell(git log:*), Bash(git diff:*), PowerShell(git diff:*), Bash(git status:*), PowerShell(git status:*)
---

**Usage first, when you can read it.** If this session has the Claude app's usage tool, read the plan's limits and run `orbit usage --five-hour <the 5-hour figure, 0-1> --usage <the all-models weekly figure, 0-1>` (there as `orbit.cmd usage …`), adding `--five-hour-resets` and `--weekly-resets` (ISO times) when the tool gives them. Never guess a figure or reuse one across a reset; without the tool, skip this. A failed `orbit usage` never stops the pull.

Run `orbit pull $ARGUMENTS` with the Bash tool, or the PowerShell tool when Claude Code uses that (there as `orbit.cmd pull $ARGUMENTS`) (if no taskId was given, run `orbit inbox` first and ask which delivered task; when it prints "Nothing asked", take the list that this session read a moment ago, or run `orbit inbox --fresh` once if you haven't seen it). It downloads the orbiter's `out.bundle` from Mission Control, verifies it and brings the work in; nothing on this computer touches the factory. Show the output.

Then:
- **own-repo, full mode**: the work is on local branch `orbit/<taskId>`. Show `git log --oneline <current>..orbit/<taskId>` and offer to review the diff. Merging into the user's branch, and any push to their origin, is the user's own git action; Orbit never pushes to their origin.
- **own-repo, snapshot mode**: the orbiter's commits beyond the cut point were applied as patches on a new branch `orbit/<taskId>` cut from HEAD, and the repo is now on it. Show `git log --oneline -<n>` and `git status`.
- **no repo**: the files are under the printed directory (a task sent with `--continue` brings home its own folder only). List them and summarise `result.md` (or the main file) for the user.

When the user accepts the work, close the task with `orbit close <taskId>` (Mission Control merges a no-repo task's factory PR into its base server-side, then deletes the task's bundles; it refuses to close a task whose result was never pulled unless `--force` is given). A later task goes on from it only when it is sent with `orbit send … --continue <taskId>`.

**When a task belongs to another session (exit 3).** `orbit close`, `orbit pull` and `orbit answer` stop on a task that another Orbit session identity of this device owns, print a question in these words, `<taskId> is <name>'s (last active <when>). Handle it as <name> here, or move it to this session (<this session's name, or default>)?`, then two commands, one with `--as-owner` and one with `--take-over`, and exit 3. Ask the user that question in exactly the words printed, with the two choices: `--as-owner` acts here as the owner's identity, and `--take-over` moves the task (and the tasks stacked on it that the same identity owns) to this session. Then run the command the user picks, as printed. Never pick for them, and never run either one before they answer.

In PowerShell, every `orbit …` command in this file is `orbit.cmd …` (`orbit.cmd inbox`, `orbit.cmd pull <taskId>`, and so on): PowerShell's default policy refuses npm's `orbit.ps1` ("running scripts is disabled"), and `orbit.cmd` isn't refused.
