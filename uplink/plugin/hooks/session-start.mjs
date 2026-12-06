// Orbit Uplink SessionStart hook (CONTRACT §37, v0.13.1, W14 and W15; §42 U2–U6, v0.13.6): prints the one §8 block via `orbit
// status --hook --no-update`, and never fails the session (it always exits 0). hooks.json runs it as `node
// "${CLAUDE_PLUGIN_ROOT}/hooks/session-start.mjs"`, a line that works under sh on macOS and under Git Bash or PowerShell on Windows. It
// finds the CLI with find-cli.mjs, in W15's order: PATH's orbit; the fallback folder (POSIX ${ORBIT_HOME or ~/.orbit}/npm/bin/orbit,
// V69; win32 %APPDATA%\npm's orbit.js); the plugin's sibling ../cli (a --plugin-dir checkout); the marketplace clone. Every .js runs
// with this Node (process.execPath). With none: the no-CLI line, whose fix is /orbit:orbit-setup.
//
// Before the child runs, the hook picks a mode from two versions read from files (U3): P, this plugin's (plugin.json), and C, the
// found CLI's (its package.json). The first that holds wins: older (C < P: U5's line), incomplete (an npm-layout copy without
// firebase: U24's), newer (C > P: U23's), raw (anything else: the child's output byte for byte). In line mode stdout is read line by
// line and the mode's one line goes in (U4); stderr stays raw. The hook installs nothing and fetches nothing (U6). Streamed, not
// buffered: the child's stdout and stderr both go to this hook's stdout as they arrive (as `2>&1` did).
// §52.7 (v0.15.0): with a CLI of 0.15.0 or newer the child is `orbit session start --hook`. It gets this hook's stdin (Claude Code's
// JSON: session_id, source, cwd, model) and ORBIT_CLAUDE_PID with ORBIT_CLAUDE_START, the Claude Code process the hook runs under and
// its start time (tab.mjs; neither when the walk can't tell), by which it
// keeps the tab's last Claude session id for a /clear or a fork. An older CLI (the plugin and the CLI update separately) keeps
// `status --hook --no-update`, its stdin ignored as before. The modes and "never fails the session" hold for both.
// §57.4 (v0.19.0): after the block, one line, once, in the first session after setup's statusline step changed Claude Code's settings
// (statusline.json's notice is "due" in Orbit's folder, $ORBIT_HOME or ~/.orbit): STATUSLINE_NOTICE. It is marked "shown" under the
// settings lock the CLI takes (statusline.lock: an exclusive create, no wait; t-0804), so two sessions starting at once say it once and
// an `orbit statusline off` at that moment isn't lost. A record the CLI left unfinished isn't due: the CLI's start step finishes it.
// Any failure prints nothing.
import { spawn } from 'node:child_process';
import { chmodSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { constants, homedir } from 'node:os';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';
import { cliIncomplete, cliVersionOf, cmpVersions, findCli, incompleteLine, newerLine, NO_CLI_LINE, olderLine, pluginVersion, printedNothingLine } from './find-cli.mjs';
import { claudeProcessId } from './tab.mjs';
import { takeLock } from './lock.mjs';

/** §57.4: the start block's one line after setup's statusline step, shown once. */
export const STATUSLINE_NOTICE = "Orbit now reads this device's Claude usage through Claude Code's status line; `orbit statusline off` turns it off.";

/**
 * §57.4: STATUSLINE_NOTICE when it is due, marking it shown; else null. Under the settings lock (statusline.lock, no wait), the
 * record re-read inside it and the hook's own two keys (notice, noticeShownAt) merged into that read. Never throws.
 */
export function statuslineNotice(env = process.env) {
  let unlock = null;
  try {
    const home = env.ORBIT_HOME || join(homedir(), '.orbit');
    const p = join(home, 'statusline.json');
    const read = () => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; } };
    const due = (st) => !!st && typeof st === 'object' && st.notice === 'due' && st.on !== false && !st.unfinished;
    if (!due(read())) return null;
    unlock = takeLock(join(home, 'statusline.lock'));
    if (!unlock) return null; // another session says it, or the CLI is changing the record
    const fresh = read();
    if (!due(fresh)) return null;
    const hold = Number(env.ORBIT_TEST_NOTICE_HOLD_MS); // a test's seam: a run of the CLI's between this read and the write below
    if (hold > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.min(hold, 10_000));
    const tmp = `${p}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ ...fresh, notice: 'shown', noticeShownAt: new Date().toISOString() }, null, 2)}\n`, { mode: 0o600 });
    try { chmodSync(tmp, 0o600); } catch {}
    renameSync(tmp, p);
    return STATUSLINE_NOTICE;
  } catch {
    return null;
  } finally {
    if (unlock) unlock();
  }
}

/** §52.7: the CLI version that has `orbit session start --hook`. */
export const SESSION_START_MIN = '0.15.0';
/** Claude Code's hook JSON on stdin (none on a terminal), read whole: it writes it and closes. A cap and a deadline, never a hang. */
function readStdin(ms = 1000) {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) return resolve(Buffer.alloc(0));
    const chunks = [];
    let size = 0;
    const done = () => { clearTimeout(t); process.stdin.removeAllListeners(); process.stdin.pause(); resolve(Buffer.concat(chunks)); };
    const t = setTimeout(done, ms);
    process.stdin.on('data', (c) => { size += c.length; if (size <= 1_000_000) chunks.push(c); });
    process.stdin.on('end', done);
    process.stdin.on('error', done);
  });
}

process.on('uncaughtException', () => process.exit(0)); // never fails the session
process.stdout.on('error', () => {}); // a reader that went away is not a failure
const root = fileURLToPath(new URL('..', import.meta.url));
let found;
try { found = findCli({ root }); } catch { found = {}; }

/** U3: the mode, from files only, before the child runs: older, incomplete, newer, raw (the first that holds). A throw is raw. */
function pickMode() {
  try {
    const P = pluginVersion({ root });
    const C = cliVersionOf(found);
    if (P && C && cmpVersions(C, P) < 0) return { mode: 'older', line: olderLine(C, P) };
    if (P && C && cliIncomplete(found)) return { mode: 'incomplete', line: incompleteLine(C) };
    if (P && C && cmpVersions(C, P) > 0) return { mode: 'newer', line: newerLine(C, P) };
  } catch {}
  return { mode: 'raw' };
}

const REPLACED = /^Update: (up to date\b|v\d+\.\d+\.\d+ is available: )/; // U4 1: an old CLI's "up to date" or "Run `orbit update`"
const STOP = /^Update: STOP\. /; // U4 2: written up to its " Update now: " clause, then the mode's line
const UP_TO_DATE = /^Update: up to date\b/; // the newer mode replaces only this
const ANCHOR = /^(Orbit seat |Orbit: status unavailable )/; // U4 3: what lets the line be appended at close

/** U4: line mode. `write` takes one stdout chunk; `close` flushes the decoder, handles a last line with no \n, and appends the
 *  line when it hasn't gone in and a seat or status-unavailable line was seen. A throw sends the rest out raw. */
function lineMode({ mode, line }) {
  const decoder = new StringDecoder('utf8');
  const older = mode !== 'newer'; // the older and incomplete modes place their line the same way
  let buf = '';
  let raw = false;
  let placed = false;
  let anchored = false;
  let endedNl = true;
  const put = (s) => { if (s) { process.stdout.write(s); endedNl = s.endsWith('\n'); } };
  const emit = (whole) => {
    const eol = whole.endsWith('\r\n') ? '\r\n' : whole.endsWith('\n') ? '\n' : '';
    const text = whole.slice(0, whole.length - eol.length).replace(/\r$/, '');
    if (ANCHOR.test(text)) anchored = true;
    if (!placed && !older && UP_TO_DATE.test(text)) { placed = true; return put(line + eol); }
    if (!placed && older && REPLACED.test(text)) { placed = true; return put(line + eol); }
    if (!placed && older && STOP.test(text)) {
      placed = true;
      const cut = text.indexOf(' Update now: ');
      return put(`${cut >= 0 ? text.slice(0, cut) : text}${eol || '\n'}${line}${eol}`);
    }
    put(whole);
  };
  // buf is cut only after emit returns: a throw from emit leaves its line in buf, for toRaw to write
  const drain = () => { let i; while ((i = buf.indexOf('\n')) >= 0) { emit(buf.slice(0, i + 1)); buf = buf.slice(i + 1); } };
  const toRaw = () => { raw = true; const rest = buf; buf = ''; if (rest) process.stdout.write(rest); };
  return {
    write(chunk) {
      if (raw) return void process.stdout.write(chunk);
      let added = false; // U4: a throw goes raw from here, this chunk included when it hadn't reached buf
      try { buf += decoder.write(chunk); added = true; drain(); } catch { toRaw(); if (!added) process.stdout.write(chunk); }
    },
    close() {
      if (raw) return;
      try {
        buf += decoder.end();
        drain();
        if (buf) { emit(buf); buf = ''; }
        if (!placed && older && anchored) put(`${endedNl ? '' : '\n'}${line}\n`);
      } catch { toRaw(); }
    },
  };
}

if (!found.js && !found.bin) {
  process.stdout.write(`${NO_CLI_LINE}\n`);
  process.exitCode = 0;
} else {
  const picked = pickMode();
  let C = null;
  try { C = cliVersionOf(found); } catch {}
  const session = Boolean(C) && cmpVersions(C, SESSION_START_MIN) >= 0; // §52.7: an unknown version keeps today's command
  const sub = session ? ['session', 'start', '--hook'] : ['status', '--hook', '--no-update'];
  const [cmd, args] = found.js ? [process.execPath, [found.js, ...sub]] : [found.bin, sub];
  const input = session ? await readStdin() : null;
  let tab = null;
  if (session) { try { tab = claudeProcessId(); } catch {} }
  let printed = false;
  let done = false;
  const finish = (rc) => {
    if (done) return;
    done = true;
    if (!printed) process.stdout.write(`${printedNothingLine(rc)}\n`);
    const notice = statuslineNotice(); // §57.4: once, after the block
    if (notice) process.stdout.write(`${notice}\n`);
    process.exitCode = 0;
  };
  let child;
  try {
    child = spawn(cmd, args, { stdio: [session ? 'pipe' : 'ignore', 'pipe', 'pipe'], windowsHide: true, ...(session && { env: { ...process.env, ...(tab && { ORBIT_CLAUDE_PID: String(tab.pid), ORBIT_CLAUDE_START: String(tab.start) }) } }) }); // V180: both, or neither
  } catch {
    finish('?');
  }
  if (child && session) { child.stdin.on('error', () => {}); child.stdin.end(input); } // §52.7: the hook's JSON, as it came
  if (child) {
    const lines = picked.mode === 'raw' ? null : lineMode(picked);
    const out = (chunk) => { if (chunk.length) printed = true; process.stdout.write(chunk); };
    child.stdout.on('data', lines ? (chunk) => { if (chunk.length) printed = true; lines.write(chunk); } : out);
    child.stderr.on('data', out);
    child.on('error', () => finish('?'));
    child.on('close', (code, signal) => { if (lines) lines.close(); finish(code ?? (signal && constants.signals[signal] ? 128 + constants.signals[signal] : '?')); });
  }
}
