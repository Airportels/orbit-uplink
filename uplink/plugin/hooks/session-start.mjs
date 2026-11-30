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
import { spawn } from 'node:child_process';
import { constants } from 'node:os';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';
import { cliIncomplete, cliVersionOf, cmpVersions, findCli, incompleteLine, newerLine, NO_CLI_LINE, olderLine, pluginVersion, printedNothingLine } from './find-cli.mjs';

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
  const [cmd, args] = found.js ? [process.execPath, [found.js, 'status', '--hook', '--no-update']] : [found.bin, ['status', '--hook', '--no-update']];
  let printed = false;
  let done = false;
  const finish = (rc) => {
    if (done) return;
    done = true;
    if (!printed) process.stdout.write(`${printedNothingLine(rc)}\n`);
    process.exitCode = 0;
  };
  let child;
  try {
    child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  } catch {
    finish('?');
  }
  if (child) {
    const lines = picked.mode === 'raw' ? null : lineMode(picked);
    const out = (chunk) => { if (chunk.length) printed = true; process.stdout.write(chunk); };
    child.stdout.on('data', lines ? (chunk) => { if (chunk.length) printed = true; lines.write(chunk); } : out);
    child.stderr.on('data', out);
    child.on('error', () => finish('?'));
    child.on('close', (code, signal) => { if (lines) lines.close(); finish(code ?? (signal && constants.signals[signal] ? 128 + constants.signals[signal] : '?')); });
  }
}
