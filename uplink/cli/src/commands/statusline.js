// orbit statusline [off | on | status [--json]]   (CONTRACT §57.4, Uplink 0.19.0)
// With no argument it is the command Claude Code runs as the person's status line. In this order:
//   1. read the JSON on stdin (one second at most; bad JSON is no figures);
//   2. take rate_limits' two windows as figures (usage.js figuresFromStatusline);
//   3. save them in Orbit's own folder (usage.json), before anything slow: Claude Code cancels a run when the next update comes;
//   4. when a send is due (usage.js claimSend: the device's mark, claimed under a lock), start the sender as a separate process
//      without waiting for it. Only a ground seat reports: with no seat, or an Orbiter's, nothing is sent. While the record says off
//      (`orbit statusline off`, with a settings file that still names Orbit's command), 3 and 4 do nothing (t-0804);
//   5. print the line and exit 0: with a kept command (the person's own status line, statusline.json's `kept`, else the one in the
//      backup of the settings), run it through the
//      shell with the same stdin and print its stdout byte for byte; if it fails or prints nothing, or there is none, Orbit's own one
//      line: `Orbit · <session name> · 5h 12% · week 41%` (a missing window `—`; the name only when this device has it saved for that
//      session_id). It never waits on the network and always exits 0.
// `off` puts the person's own line back (or removes the key) and is remembered; `on` turns it back; `status` says which, the kept
// command, the saved figures and the last send. The sender is an inner mode, `orbit statusline --send <payload>` (left out of the
// help): a detached process with a 5-second limit that calls postGroundUsage (source statusline, the figures, the two reset times and
// the session's id: nothing else) and records the result on the mark. Any failure is silent and nothing is queued; a 404 (a Mission
// Control older than 0.19.0) is remembered for an hour (usage.js MC_OLD_MS), and nothing is sent in that time.
// §69.4 (Uplink 0.21.13): the line also starts the sender when spend is due (spendDue: a minute since the last, the transcript grown
// or counts waiting; never for an untracked session), and the sender, on a Mission Control 0.21.13 (ground-task.js contractOf),
// collects stdin's transcript_path under its session_id (ground-spend.js), sends the pending counts with the post (a spend-only post
// when no figures are due), runsOn.servedModel from stdin's model.id (and runsOn.effort only when the input names one), the account
// and the hook-skipped count, and clears what it sent on a 2xx. All silent; the line never waits for any of it.
import { spawn } from 'node:child_process';
import { constants as osConstants } from 'node:os';
import { fileURLToPath } from 'node:url';
import { parseArgs } from '../args.js';
import { readSeat, isGroundSeat } from '../store.js';
import { seatClient } from '../mc.js';
import { McError, OrbitError } from '../errors.js';
import { readBinding, CLAUDE_SESSION_RE } from '../session.js';
import { statuslineCommand, keptShell, killTree, isWindows } from '../platform.js';
import { figuresFromStatusline, currentUsage, saveFigures, readSaved, claimSend, readMark, updateMark, pct, mcTooOld, MC_OLD_MS, usagePaths, sweepTmp } from '../usage.js';
import { turnOn, turnOff, readState, userSettingsPath, currentEntry, isOrbitCommand, statePath, backupPath, keptFromBackup, recordKnows, REFORMAT_WORDS } from '../statusline-settings.js';
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { orbitHome } from '../store.js';
import { writeJsonAtomic, readJsonSoft } from '../usage.js';
import { isUntracked, contractOf, contractAtLeast } from '../ground-task.js';
import { prepareSpend, postWithSpend, spendDone } from '../ground-spend.js';
import { spendPendingOf, SPEND_MODEL_RE, SPEND_EFFORT_RE } from '../spend.js';

const BIN = fileURLToPath(new URL('../../bin/orbit.js', import.meta.url));
const USAGE = 'orbit statusline [off | on | status [--json]]';
/** The stdin read's limit (§57.4 step 1): one second, and a size cap. */
export const STDIN_MS = 1000;
const STDIN_MAX = 1_000_000;
/** The sender's limit. */
export const SENDER_MS = 5000;
/**
 * §57.4 (t-0777): the kept command's limit, 30 seconds: the person's own script had no limit before Orbit, and nothing of Orbit's waits
 * on it (the figures are saved and the sender started first). ORBIT_TEST_KEPT_MS shortens it in a test.
 */
export const KEPT_MS = Number(process.env.ORBIT_TEST_KEPT_MS) > 0 ? Number(process.env.ORBIT_TEST_KEPT_MS) : 30_000;
/** The most of the kept command's stdout that is printed (a status line, not a log). */
const KEPT_MAX = 1024 * 1024;

/** Read stdin whole, for `ms` at most. A terminal (no pipe) is no input. → Buffer. */
export function readStdin(ms = STDIN_MS, stream = process.stdin) {
  return new Promise((resolve) => {
    if (stream.isTTY) return resolve(Buffer.alloc(0));
    const chunks = [];
    let size = 0;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(t);
      stream.removeListener('data', onData);
      stream.removeListener('end', finish);
      stream.removeListener('error', finish);
      try { stream.pause(); stream.unref?.(); } catch { /* gone */ }
      resolve(Buffer.concat(chunks));
    };
    const onData = (c) => { size += c.length; if (size <= STDIN_MAX) chunks.push(c); };
    const t = setTimeout(finish, ms);
    stream.on('data', onData);
    stream.on('end', finish);
    stream.on('error', finish);
  });
}

/** Orbit's own one line. `name` only when this device has it saved for the session; a missing window is `—`. Pure. */
export function ownLine(usage, name) {
  const parts = ['Orbit'];
  if (typeof name === 'string' && name) parts.push(name);
  parts.push(`5h ${pct(usage?.fiveHourUtilization)}`, `week ${pct(usage?.weeklyUtilization)}`);
  return parts.join(' · ');
}

/** The session's Orbit name this device has saved for Claude session `sid` (§52's cache), or null. Never throws. */
function savedName(sid) {
  try {
    return typeof sid === 'string' && CLAUDE_SESSION_RE.test(sid) ? readBinding(sid)?.name ?? null : null;
  } catch {
    return null;
  }
}

/** §69.4: spend is posted at most this often from the status line. */
export const SPEND_GAP_MS = 60_000;
/** The sender's limit when it collects spend too (the post's own limit leaves time for the clear). */
export const SPEND_SENDER_MS = 10_000;
const spendSendPath = () => join(orbitHome(), 'spend-send.json');
/**
 * §69.4: is a spend send due for session `sid` (transcript `tp`)? A minute since the last one, and the transcript grown since or
 * counts waiting. Claims it when due (the mark's time moves). Never for an untracked session. Never throws.
 */
export function spendDue(sid, tp, nowMs = Date.now()) {
  try {
    if (!sid || !tp || isUntracked(sid)) return false;
    const m = readJsonSoft(spendSendPath()) ?? {};
    const last = Date.parse(m.at);
    if (Number.isFinite(last) && nowMs - last < SPEND_GAP_MS && nowMs >= last) return false;
    let size = null;
    try { size = statSync(tp).size; } catch { return false; }
    const grown = m.sizes?.[tp] !== size;
    if (!grown && !spendPendingOf(orbitHome(), sid)) return false;
    writeJsonAtomic(spendSendPath(), { at: new Date(nowMs).toISOString(), sizes: { [tp]: size } });
    return true;
  } catch {
    return false;
  }
}
/** runsOn from the status line's input (69.4): servedModel from model.id; effort only when the input names one. Pure. */
export function runsOnOfInput(json) {
  const out = {};
  const id = json?.model?.id;
  if (typeof id === 'string' && SPEND_MODEL_RE.test(id)) out.servedModel = id;
  const e = typeof json?.effort === 'string' ? json.effort : json?.effort?.level;
  if (typeof e === 'string' && SPEND_EFFORT_RE.test(e)) out.effort = e;
  return Object.keys(out).length ? out : undefined;
}

/** Start the sender, detached, without waiting. → its pid, or null. Never throws. */
function startSender(payload) {
  try {
    const child = spawn(process.execPath, [BIN, 'statusline', '--send', JSON.stringify(payload)], { detached: true, stdio: 'ignore', windowsHide: true, env: process.env });
    child.on('error', () => {});
    child.unref();
    return child.pid ?? null;
  } catch {
    return null;
  }
}

/** t-0804: after the kept command has ended by itself, how long its output may still take to arrive (a background job of its own may
 *  hold its stdout open: the line doesn't wait for that job). */
export const KEPT_CLOSE_MS = 200;
/**
 * Run the kept command through the shell Claude Code would use (platform.keptShell) with `input` on its stdin, without spawnSync, in
 * its own process group (POSIX). Orbit ends it, with its children (killTree), only while it still runs: on SIGTERM, SIGINT and SIGHUP
 * (Claude Code cancelling a run), past KEPT_MS (then Orbit's own line shows), and on an exit of `orbit` before it has ended. Once it
 * has ended by itself Orbit kills nothing: a background job it started is the person's, and carries on (t-0804; §57.4). Its stderr
 * goes to orbit statusline's own. → its stdout (Buffer) when it exited 0 and printed something, else null. Never throws.
 */
export function runKept(cmd, input, { limitMs = KEPT_MS } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      const sh = keptShell(cmd);
      child = spawn(sh.file, sh.args, { stdio: ['pipe', 'pipe', 'inherit'], detached: !isWindows(), windowsHide: true });
    } catch {
      resolve(null);
      return;
    }
    const kill = () => killTree(child.pid);
    const SIGNALS = ['SIGTERM', 'SIGINT', 'SIGHUP'];
    const onSignal = (sig) => { kill(); process.exit(128 + (osConstants.signals[sig] ?? 15)); };
    let running = true;
    /** The kills end with the command: the signals, the limit and the exit hook are Orbit's only while it runs. */
    const ended = () => {
      if (!running) return;
      running = false;
      clearTimeout(timer);
      for (const sig of SIGNALS) process.removeListener(sig, onSignal);
      process.removeListener('exit', kill);
    };
    for (const sig of SIGNALS) process.on(sig, onSignal);
    process.once('exit', kill); // an `orbit` that exits while the command still runs ends its group
    const chunks = [];
    let size = 0;
    let done = false;
    let exitCode = null;
    const output = (code) => (code === 0 && size > 0 && size <= KEPT_MAX ? Buffer.concat(chunks) : null);
    const finish = (value) => {
      if (done) return;
      done = true;
      ended();
      clearTimeout(grace);
      resolve(value);
    };
    const timer = setTimeout(() => { kill(); finish(null); }, limitMs);
    let grace = null;
    child.on('error', () => finish(null));
    child.on('exit', (code) => {
      ended(); // ended by itself (or killed above): nothing of Orbit's kills it, or what it left, from here on
      exitCode = code;
      grace = setTimeout(() => {
        try { child.stdout.destroy(); } catch { /* gone */ }
        finish(output(exitCode));
      }, KEPT_CLOSE_MS);
    });
    child.stdout.on('data', (d) => { size += d.length; if (size <= KEPT_MAX) chunks.push(d); });
    child.on('close', (code) => finish(output(code ?? exitCode)));
    child.stdin.on('error', () => {}); // a command that doesn't read its stdin
    child.stdin.end(input);
  });
}

/** Write to stdout and resolve once it is flushed (a pipe Claude Code reads). */
const out = (chunk) => new Promise((resolve) => { try { process.stdout.write(chunk, () => resolve()); } catch { resolve(); } });

/** §57.4's five steps. Always one line, always 0. `nowMs` and `stdin` for tests in this process. */
export async function line({ nowMs = Date.now(), stdin } = {}) {
  let input = Buffer.alloc(0);
  try { input = stdin ?? await readStdin(); } catch { /* none */ }
  let json = null;
  try { json = input.length ? JSON.parse(input.toString('utf8')) : null; } catch { json = null; } // bad JSON is no figures
  let figures = null;
  try { figures = figuresFromStatusline(json, nowMs); } catch { figures = null; }
  let state = {};
  try { state = readState(); } catch { state = {}; }
  const off = state.on === false; // t-0804: while off, the line saves nothing and sends nothing
  if (figures && !off) { try { saveFigures(figures, 'statusline', nowMs); } catch { /* a save that fails changes nothing else */ } }
  try {
    const seat = readSeat();
    if (!off && isGroundSeat(seat) && seat.seatKey) {
      const sid = typeof json?.session_id === 'string' && CLAUDE_SESSION_RE.test(json.session_id) ? json.session_id : null;
      const tp = typeof json?.transcript_path === 'string' && json.transcript_path ? json.transcript_path : null;
      const usageDue = Boolean(figures) && claimSend(figures, { source: 'statusline', nowMs });
      const spendOnly = !usageDue && spendDue(sid, tp, nowMs); // §69.4: spend goes at most once a minute, with or without figures
      if (usageDue || spendOnly) {
        if (usageDue && sid && tp) spendDue(sid, tp, nowMs); // the figures' post carries the spend: the minute starts again
        const at = usageDue ? readMark()?.at : undefined;
        const runsOn = runsOnOfInput(json);
        const pid = startSender({ ...(usageDue && { usage: figures, at }), ...(sid && { claudeSessionId: sid }), ...(sid && tp && { transcript: tp }), ...(runsOn && { runsOn }) });
        if (pid && usageDue) updateMark({ senderPid: pid, senderStartedAt: new Date().toISOString() });
      }
    }
  } catch { /* no seat, a bad seat file: the line still prints */ }
  let kept = typeof state.kept === 'string' && state.kept ? state.kept : null;
  if (!kept && !recordKnows(state)) { try { kept = keptFromBackup(state.settingsPath ?? userSettingsPath()); } catch { kept = null; } } // t-0804, t-0811: only when the record doesn't know
  if (kept) {
    const got = await runKept(kept, input);
    if (got) { await out(got); sweepTmp(); return 0; }
  }
  let usage = figures;
  if (!usage) { try { usage = currentUsage(readSaved()?.usage, nowMs); } catch { usage = null; } }
  await out(`${ownLine(usage, savedName(json?.session_id))}\n`);
  sweepTmp(); // a killed run's temporary files, over an hour old
  return 0;
}

/** The sender: postGroundUsage with source statusline, then the result on the mark (only when the mark is still this claim's). */
export async function send(payloadText) {
  let payload;
  try { payload = JSON.parse(payloadText); } catch { return 0; }
  const withSpend = typeof payload.transcript === 'string';
  const limit = withSpend ? SPEND_SENDER_MS : SENDER_MS;
  const timer = setTimeout(() => process.exit(0), limit);
  timer.unref();
  const hasUsage = Boolean(payload.usage);
  const mine = (patch) => { if (!hasUsage) return; const m = readMark(); if (!payload.at || m?.at === payload.at) updateMark(patch); };
  let prep = null;
  try {
    const seat = readSeat();
    if (!isGroundSeat(seat) || !seat.seatKey) return 0;
    const client = seatClient(seat, { timeoutMs: withSpend ? limit - 4000 : SENDER_MS - 500 });
    const body = { ...(hasUsage && { usage: payload.usage }), source: 'statusline' };
    const sid = typeof payload.claudeSessionId === 'string' && CLAUDE_SESSION_RE.test(payload.claudeSessionId) ? payload.claudeSessionId : null;
    if (sid) body.claudeSessionId = sid;
    const contract = withSpend && sid ? await contractOf(client) : null;
    if (contractAtLeast(contract)) { // §69.4: Mission Control 0.21.13 and later only
      prep = prepareSpend({ sid, transcript: payload.transcript, contract, waitMs: 0 });
      Object.assign(body, prep.fields);
      if (payload.runsOn && typeof payload.runsOn === 'object') body.runsOn = runsOnOfInput({ model: { id: payload.runsOn.servedModel }, effort: payload.runsOn.effort });
      if (!body.runsOn) delete body.runsOn;
    }
    const alone = (b) => Boolean(b.usage || b.spend || b.spendAgain); // what a post may carry alone
    if (!alone(body)) return 0;
    await postWithSpend(prep, body, () => client.call('postGroundUsage', body), { alone });
    mine({ result: 'sent', finishedAt: new Date().toISOString() });
  } catch (e) {
    if (e instanceof McError && e.status === 404) mine({ result: 'mc_too_old', mcOldUntil: new Date(Date.now() + MC_OLD_MS).toISOString(), finishedAt: new Date().toISOString() });
    else mine({ result: 'failed', finishedAt: new Date().toISOString() });
  } finally {
    spendDone(prep, false); // nothing was sent, or it is seen to already: the lock goes
    clearTimeout(timer);
  }
  return 0;
}

/** `orbit statusline off`: the person's own line back (or the key removed), remembered (statusline-settings.js turnOff, under the lock). */
function off(settingsPath) {
  const r = turnOff({ settingsPath });
  if (r.lock) return { code: 1, text: `Orbit's status line isn't off yet: ${r.why}; run orbit statusline off again.` };
  if (r.why) {
    const still = r.orbits ? `; ${settingsPath} still names Orbit's command, so Claude Code still runs it: it shows your own line (or Orbit's) and saves and sends nothing while off` : '';
    return { code: 0, text: `Orbit's status line is off (remembered: setup and updates leave it off), but ${r.why}${still}.` };
  }
  if (!r.changed) return { code: 0, text: `Orbit's status line is off (remembered: setup and updates leave it off); ${settingsPath} had no Orbit status line, so nothing changed.` };
  return { code: 0, text: `Orbit's status line is off (remembered: setup and updates leave it off): ${r.restored ? `your own status line is back (${r.restored})` : 'the statusLine setting was removed'} in ${settingsPath}. Orbit no longer reads this device's usage there; orbit statusline on turns it back.${r.reformatted ? ` ${REFORMAT_WORDS(settingsPath, r.reformatted)}.` : ''}` };
}

/** `orbit statusline on`: Orbit's command back in the settings, the person's own line kept (turnOn, under the lock). */
function on(settingsPath) {
  const r = turnOn({ settingsPath, orbitCommand: statuslineCommand() });
  if (r.why) return { code: 1, text: `Orbit's status line isn't on: ${r.why}.` };
  const kept = r.kept ? ` Your own status line (${r.kept}) still shows: Orbit runs it.` : '';
  return { code: 0, text: `${r.changed ? `Orbit's status line is on in ${settingsPath}.` : `Orbit's status line was already on in ${settingsPath}.`}${kept}${r.reformatted ? ` ${REFORMAT_WORDS(settingsPath, r.reformatted)}.` : ''} orbit statusline off turns it off.` };
}

/** t-0804: the shell a kept command runs in, and where it was found (platform.keptShell). → { shell, file, how }, or null. */
function keptShellOf() {
  try { const sh = keptShell(''); return { shell: sh.shell, file: sh.file, how: sh.how }; } catch { return null; }
}

/** `orbit statusline status`: on or off, the setting now, the kept command, the saved figures and the last send. */
function status(settingsPath, nowMs = Date.now()) {
  const state = readState();
  const entry = currentEntry(settingsPath);
  const orbits = !!entry && isOrbitCommand(entry.command);
  const saved = readSaved();
  const mark = readMark();
  return {
    on: state.on === false ? false : orbits,
    remembered: state.on === false ? 'off' : state.on === true ? 'on' : null,
    settingsPath,
    command: entry && typeof entry.command === 'string' ? entry.command : null,
    kept: state.kept ?? null,
    keptShell: keptShellOf(),
    saved: saved ? { usage: saved.usage, measuredAt: saved.measuredAt ?? null, source: saved.source ?? null } : null,
    lastSend: mark ? { at: mark.at ?? null, result: mark.result ?? (mark.at ? 'started' : null), finishedAt: mark.finishedAt ?? null } : null,
    mcTooOldUntil: mcTooOld(mark, nowMs) ? mark.mcOldUntil : null,
    backup: existsSync(backupPath(settingsPath)) ? backupPath(settingsPath) : null,
    files: { state: statePath(), saved: usagePaths.saved(), mark: usagePaths.mark() },
  };
}

function statusText(s) {
  const lines = [];
  lines.push(`Orbit's status line: ${s.on ? 'on' : 'off'}${s.remembered === 'off' ? ' (orbit statusline off, remembered)' : ''} · ${s.settingsPath}${s.command ? ` · statusLine: ${s.command}` : ' · no statusLine'}`);
  const sh = s.keptShell ? ` · it runs in ${s.keptShell.shell === 'sh' ? '/bin/sh' : s.keptShell.shell === 'git-bash' ? `Git Bash (${s.keptShell.file}, found by ${s.keptShell.how})` : `Windows PowerShell (${s.keptShell.file}: ${s.keptShell.how})`}` : '';
  lines.push(`Your own status line: ${s.kept ?? 'none kept'}${sh}`);
  lines.push(`Backup of your settings: ${s.backup ?? 'none yet (Orbit makes one before it first changes the file)'}`);
  if (s.saved) {
    const u = s.saved.usage ?? {};
    lines.push(`Saved usage: 5h ${pct(u.fiveHourUtilization)}${u.fiveHourResetsAt ? ` (resets ${u.fiveHourResetsAt})` : ''} · week ${pct(u.weeklyUtilization)}${u.weeklyResetsAt ? ` (resets ${u.weeklyResetsAt})` : ''} · measured ${s.saved.measuredAt ?? '?'} by ${s.saved.source === 'session' ? 'a session (orbit usage)' : 'the status line'}`);
  } else lines.push('Saved usage: none yet');
  lines.push(s.lastSend?.at ? `Last send: ${s.lastSend.at} · ${s.lastSend.result}${s.mcTooOldUntil ? ` · Mission Control is older than 0.19.0: nothing is sent until ${s.mcTooOldUntil}` : ''}` : 'Last send: none');
  return lines.join('\n');
}

export async function run(argv) {
  if (argv[0] === '--send') return send(argv[1] ?? '');
  const args = parseArgs(argv, { booleans: ['json'] });
  const sub = args._[0];
  if (sub === undefined && Object.keys(args).length === 1) return line();
  const settingsPath = userSettingsPath();
  if (sub === 'off' && args._.length === 1) { const r = off(settingsPath); console.log(r.text); return r.code; }
  if (sub === 'on' && args._.length === 1) { const r = on(settingsPath); console.log(r.text); return r.code; }
  if (sub === 'status' && args._.length === 1) {
    const s = status(settingsPath);
    console.log(args.json ? JSON.stringify(s, null, 2) : statusText(s));
    return 0;
  }
  throw new OrbitError(`unexpected ${sub === undefined ? 'option' : `"${sub}"`}\nusage: ${USAGE}`, { exitCode: 2 });
}
