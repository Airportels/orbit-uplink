---
description: Orbit seat status (station, seat, role, Uplink version, update notice, pending counts)
allowed-tools: Bash(orbit status:*), PowerShell(orbit.cmd status:*), Read
---

Run `orbit status` with the Bash tool, or the PowerShell tool when Claude Code uses that (there as `orbit.cmd status`), and show its output to the user verbatim.

Then read `${CLAUDE_PLUGIN_ROOT}/.claude-plugin/plugin.json` with the Read tool, and compare its `version` (P, the plugin's) with the block's `Uplink <v>` (C, the CLI's), from the `Orbit seat ` line or the no-seat line. Then give one line on what to do next:
- **When C < P,** in place of the Update line's advice, say: "This device's Orbit CLI is Uplink <C>, older than its Orbit plugin (<P>). Run /orbit:orbit-update in Claude Code, then start a new session." Never run `orbit update` or `orbit setup` with that CLI, whatever its Update line says.
- **When C > P,** in place of an "up to date" line, say: "Update: this device's Orbit CLI is Uplink <C>, newer than its Orbit plugin (<P>). The plugin catches up by itself: in the Claude app, quit and reopen it; with a plugin installed from a terminal, run `claude plugin update orbit@orbit`. Then start a new session."
- **Otherwise:** pending tasks assigned to me → work them; reports waiting on me → `/orbit-inbox`; an update notice → follow it: run `orbit update` with the Bash tool, or the PowerShell tool when Claude Code uses that (there as `orbit.cmd update`), with a 10-minute timeout (600000 ms). STOP means update before any other Orbit action.

If the command fails because the device has no seat or is not signed in, or `orbit` isn't installed, say so and give the fix: `/orbit:orbit-setup` (it installs the CLI, signs in and enrols the seat; in a terminal, `orbit setup`). When C < P, give `/orbit:orbit-setup` alone: not `orbit setup` in a terminal, which runs the older CLI. Never print the contents of `~/.orbit/seat.json` or `person.json`.

In PowerShell, every `orbit …` command in this file is `orbit.cmd …` (`orbit.cmd inbox`, `orbit.cmd pull <taskId>`, and so on): PowerShell's default policy refuses npm's `orbit.ps1` ("running scripts is disabled"), and `orbit.cmd` isn't refused.
