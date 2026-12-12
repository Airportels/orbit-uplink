// orbit hook prompt | gate | stop   (CONTRACT §70.3, Uplink 0.21.13): the plugin's three hooks (uplink/plugin/hooks/hooks.json, through
// hooks/task-hook.mjs), each reading Claude Code's hook JSON on stdin. Left out of the help: the plugin runs them, not a person.
// They act only in a tracked ground session (a ground seat on this device, a Claude session id, not untracked) on a Mission Control
// that takes ground tasks (0.21.13, the kept contract): anywhere else each does nothing, exit 0. They never call Mission Control.
// - prompt (UserPromptSubmit): a new turn begins (ground-turns/<sid>.json); the context note names the open task, or "no open task",
//   and 70.1's rule. Exit 0 always.
// - gate (PreToolUse, matcher Edit|Write|NotebookEdit|Bash): with no open task, exit 2 and the `orbit task start` line on stderr
//   (Claude sees it). A Bash command that is one `orbit …` command (its first word `orbit`, or the CLI's own path; no `;`, `&&`,
//   `||`, `|`, `&`, redirection or substitution outside quotes) is let through; so is a chain of them joined by `&&`, `||` or `;`
//   (t-1655 NIT-1: `orbit task done … && orbit task start …`), each part one `orbit …` command. Any other tool (Read, Grep, Glob) is never gated.
//   With a task, the turn is marked as having used a gated tool. t-1655 (MUST-1): with no task after an orbit task start Mission
//   Control couldn't answer (ground-start-failed.json, under 15 minutes old), the work goes on: exit 0, and once a turn one "hook
//   skipped" is counted and one line says why ({ systemMessage }); the turn isn't marked, so Stop asks for no report.
// - stop (Stop): a turn that used a gated tool and posted no report since its prompt is held once: { "decision": "block", "reason":
//   "Report this turn: …" }. stop_hook_active lets it end (never a loop), as does a turn already held.
// Failing open (70.3): state that can't be read (a bad file, an error of Orbit's) lets the work go on, and one "hook skipped" is
// counted for the next post (hookSkipped).
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readSeat, isGroundSeat } from '../store.js';
import { openTask, readTurn, writeTurn, patchTurn, isUntracked, keptContract, contractAtLeast, bumpHookSkipped, isSessionId, startFailedOf } from '../ground-task.js';

export const GATED_TOOLS = Object.freeze(['Edit', 'Write', 'NotebookEdit', 'Bash']);
export const START_LINE = 'No open Orbit task in this session. Name the request first: orbit task start --title "<the request in a few words>" (Read, Grep and Glob work without one).';
export const RULE = 'A follow-up, an answer or a correction continues the open task; a new, unrelated request: orbit task done --did "…", then orbit task start --title "…". A turn started by a ring, a wake-up or another session\'s message gets a task of its own, named for what it handles. Report as you go: orbit task report --did "…".';
/** t-1655 (MUST-1): the one line when the gate lets the work go on after a start Mission Control couldn't answer. */
export const startFailedLine = (why) => `Orbit: no task for this session (orbit task start failed: ${why}); the work goes on and the gap is recorded. Try orbit task start again later.`;
export const STOP_REASON = 'Report this turn: orbit task report --did "…" (or orbit task done --did "…" when the request is finished)';
const BIN = fileURLToPath(new URL('../../bin/orbit.js', import.meta.url));

function readInput() {
  try {
    if (process.stdin.isTTY) return {};
    const raw = readFileSync(0, 'utf8');
    const v = raw.length <= 2_000_000 ? JSON.parse(raw || '{}') : {};
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return null; // unreadable input: fail open
  }
}

/** The session the hook acts in, or null (do nothing): a ground seat, a session id, tracked, Mission Control 0.21.13. */
export function activeSession(input) {
  const seat = readSeat();
  if (!isGroundSeat(seat) || !seat.seatKey) return null;
  const sid = input?.session_id;
  if (!isSessionId(sid)) return null;
  if (isUntracked(sid)) return null;
  if (!contractAtLeast(keptContract())) return null;
  return sid;
}

/** The words of a shell command, quote-aware: → { words, plain } where `plain` is false when it holds an operator, a redirection or
 *  a substitution outside quotes (so it is more than one simple command). Pure. */
export function shellWords(cmd) {
  const words = [];
  let cur = '';
  let inWord = false;
  let q = null;
  let plain = true;
  const s = String(cmd ?? '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q === "'") { if (c === "'") q = null; else cur += c; continue; }
    if (q === '"') {
      if (c === '"') q = null;
      else if (c === '\\' && i + 1 < s.length) cur += s[++i];
      else { if (c === '`' || (c === '$' && s[i + 1] === '(')) plain = false; cur += c; }
      continue;
    }
    if (c === "'" || c === '"') { q = c; inWord = true; continue; }
    if (c === '\\' && i + 1 < s.length) { cur += s[++i]; inWord = true; continue; }
    if (/\s/.test(c)) {
      if (c === '\n') plain = false;
      if (inWord) { words.push(cur); cur = ''; inWord = false; }
      continue;
    }
    if (';&|<>`'.includes(c) || (c === '$' && s[i + 1] === '(')) plain = false;
    // t-1720 (NIT-A): an unquoted # at a word's start begins a comment in the shell, and a quote after it no longer joins lines
    // (orbit a #"<newline>touch x #" runs both): such a command is never plain. Inside a word or quotes # is a plain character.
    if (c === '#' && !inWord) plain = false;
    cur += c;
    inWord = true;
  }
  if (inWord) words.push(cur);
  if (q) plain = false;
  return { words, plain };
}

/** The parts of a shell command between `&&`, `||` and `;` outside quotes (t-1655 NIT-1). Pure. */
export function shellParts(cmd) {
  const s = String(cmd ?? '');
  const parts = [];
  let cur = '';
  let q = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === q) q = null; else if (q === '"' && c === '\\' && i + 1 < s.length) { cur += c + s[++i]; continue; } cur += c; continue; }
    if (c === "'" || c === '"') { q = c; cur += c; continue; }
    if (c === '\\' && i + 1 < s.length) { cur += c + s[++i]; continue; }
    if (c === ';' || ((c === '&' || c === '|') && s[i + 1] === c)) { parts.push(cur); cur = ''; if (c !== ';') i++; continue; }
    cur += c;
  }
  parts.push(cur);
  return parts;
}

/** Is this Bash command `orbit …` commands only: one, or a chain of them joined by `&&`, `||` or `;` (70.3: let through)? */
export function isOrbitCommand(cmd, bin = BIN) {
  const parts = shellParts(cmd);
  return parts.length > 0 && parts.every((p) => isOneOrbitCommand(p, bin));
}

/** Is this one simple `orbit …` command? */
function isOneOrbitCommand(cmd, bin) {
  const { words, plain } = shellWords(cmd);
  if (!plain || !words.length) return false;
  const first = words[0];
  if (first === 'orbit') return true;
  let mine = bin;
  try { mine = realpathSync(bin); } catch { /* as given */ }
  const same = (p) => { try { return p === bin || realpathSync(p) === mine; } catch { return false; } };
  if (/[\\/]/.test(first) && same(first)) return true;
  return /(^|[\\/])node(\.exe)?$/.test(first) && words.length > 1 && same(words[1]); // node <the CLI's bin/orbit.js>
}

function prompt(input) {
  const sid = activeSession(input);
  if (!sid) return 0;
  let open = null;
  try {
    writeTurn(sid, { promptAt: new Date().toISOString(), gated: false, held: false });
    open = openTask(sid);
  } catch {
    bumpHookSkipped();
  }
  const failed = open ? null : startFailedOf(sid);
  const note = open
    ? `Orbit: this session's open task is ${open.taskId}${open.title ? ` "${open.title}"` : ''}. ${RULE}`
    : failed
      ? `Orbit: no open task in this session: orbit task start failed a short while ago (${failed.why}), so the work goes on without one. Try orbit task start --title "…" again for this request. ${RULE}`
      : `Orbit: no open task in this session. Before you edit or run anything, name the request: orbit task start --title "…". ${RULE}`;
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: note } }) + '\n');
  return 0;
}

function gate(input) {
  const tool = input?.tool_name;
  if (!GATED_TOOLS.includes(tool)) return 0; // Read, Grep, Glob and the rest: never gated
  const sid = activeSession(input);
  if (!sid) return 0;
  if (tool === 'Bash' && isOrbitCommand(input?.tool_input?.command)) return 0;
  let open;
  try {
    open = openTask(sid);
  } catch {
    bumpHookSkipped(); // the state can't be read: the work goes on (70.3)
    return 0;
  }
  if (!open) {
    const failed = startFailedOf(sid);
    if (failed) { // Orbit's fault never stops a person's work (70.3)
      let t = {};
      try { t = readTurn(sid); } catch { /* counted below */ }
      if (!t.skipNoted) {
        bumpHookSkipped();
        patchTurn(sid, { skipNoted: true });
        process.stdout.write(JSON.stringify({ systemMessage: startFailedLine(failed.why) }) + '\n');
      }
      return 0;
    }
    process.stderr.write(`${START_LINE}\n`);
    return 2;
  }
  patchTurn(sid, { gated: true });
  return 0;
}

function stop(input) {
  if (input?.stop_hook_active) return 0; // 70.3: never a loop
  const sid = activeSession(input);
  if (!sid) return 0;
  let turn;
  try {
    turn = readTurn(sid);
  } catch {
    bumpHookSkipped();
    return 0;
  }
  if (!turn.gated || turn.held) return 0;
  const promptAt = Date.parse(turn.promptAt);
  const reportedAt = Date.parse(turn.reportedAt);
  if (Number.isFinite(reportedAt) && (!Number.isFinite(promptAt) || reportedAt >= promptAt)) return 0;
  patchTurn(sid, { held: true });
  process.stdout.write(JSON.stringify({ decision: 'block', reason: STOP_REASON }) + '\n');
  return 0;
}

export async function run(argv) {
  const [kind] = argv;
  const fn = { prompt, gate, stop }[kind];
  if (!fn) { process.stderr.write('orbit hook prompt | gate | stop (the plugin runs these)\n'); return 0; }
  try {
    const input = readInput();
    if (input === null) { if (activeSession({ session_id: process.env.CLAUDE_CODE_SESSION_ID })) bumpHookSkipped(); return 0; }
    return fn(input);
  } catch {
    bumpHookSkipped(); // Orbit's own fault never stops a person's work
    return 0;
  }
}
