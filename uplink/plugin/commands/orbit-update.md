---
description: Bring this device's Orbit CLI to the plugin's version (orbit setup --cli-only, through the plugin's own launcher) and check the copy a new session runs
allowed-tools: Bash(node "${CLAUDE_PLUGIN_ROOT}/scripts/orbit-setup.mjs" setup --cli-only), PowerShell(node "${CLAUDE_PLUGIN_ROOT}/scripts/orbit-setup.mjs" setup --cli-only)
---

Bring this device's Orbit CLI up to this plugin's version. It goes through the plugin's own launcher and that version's code, never the CLI already installed: an older CLI's `orbit update` and `orbit setup` would run its own, older code.

When the person writes in Thai, give every text below in its Thai form (TH); otherwise in English (EN).

1. **Run exactly** `node "${CLAUDE_PLUGIN_ROOT}/scripts/orbit-setup.mjs" setup --cli-only` with the Bash tool, or the PowerShell tool when Claude Code uses that, with a 10-minute timeout (600000 ms). The command takes no arguments.
2. **If Claude Code reports that the call moved to the background,** say the update goes on by itself and prints its result when it ends. Never wait for, poll or restart a backgrounded update: a second run would install into the same folder at the same time.
3. **Show its output as it is.** On a failed step, tell the person the fix it printed, in its own words. The `statusline` step (after `verify`) makes Orbit Claude Code's status line on a ground seat's computer, keeping the person's own status line: when it says `done`, tell the person what changed and that `orbit statusline off` turns it off (remembered). `skipped` says why; nothing to fix. The `autoupdate` step (last) turns on Claude Code's auto-update for the Orbit marketplace and says how to turn it off; lines after it may list other Claude Code profiles without an up-to-date Orbit plugin, each with its one command: show them as they are, and never run them yourself.
4. **Never:**
   - run a fix yourself;
   - run PATH's `orbit` (`orbit update`, `orbit setup`), `npm`, `claude plugin …` or `sudo`;
   - delete anything under `%LOCALAPPDATA%\Packages`;
   - read or print `~/.orbit/*.json`.
5. **If `node` isn't found,** say this:
   - EN: "Node.js isn't installed on this computer, so Orbit's CLI can't be updated. Run /orbit:orbit-setup: it installs Node.js, then the CLI."
   - TH: "เครื่องนี้ยังไม่มี Node.js จึงอัปเดต CLI ของ Orbit ไม่ได้ ให้รัน /orbit:orbit-setup ซึ่งจะติดตั้ง Node.js และ CLI ให้"
6. **If the call is refused or sandboxed,** tell the person to type `! node "<the plugin root, filled in>/scripts/orbit-setup.mjs" setup --cli-only` in Claude Code's prompt box: write it out with the plugin root filled in, as an absolute path (the folder `${CLAUDE_PLUGIN_ROOT}` stands for; a `!` shell has no `CLAUDE_PLUGIN_ROOT`). With the Claude app on Windows (from the Microsoft Store or Anthropic's installer), they type it in the app, not in a terminal: a terminal updates another copy.
7. **On success** (the last line starts `Orbit's CLI is now Uplink`), say this:
   - EN: "Orbit's CLI is updated. Start a new Claude Code session (in the Claude app, a new session in the Code tab) to load it."
   - TH: "อัปเดต CLI ของ Orbit แล้ว เปิดเซสชัน Claude Code ใหม่ (ในแอป Claude คือเซสชันใหม่ในแท็บ Code) เพื่อโหลด"

   **If the `cli` line says `keeps its own copy of the CLI on this PC`,** also say:
   - EN: "This run updated another copy. Run /orbit:orbit-update in the Claude app's Code tab too."
   - TH: "รอบนี้อัปเดต CLI อีกชุดหนึ่ง ให้รัน /orbit:orbit-update ในแท็บ Code ของแอป Claude ด้วย"
