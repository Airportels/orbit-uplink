// §57.4 (Uplink 0.19.0; t-0777, t-0804): the status-line step, in its two places.
// - setupStep: `orbit setup`'s statusline step (after the seat step on a full setup, and on `--cli-only`, which /orbit:orbit-update
//   runs). Only on a ground seat (isGroundSeat: a seat file with no `kind` is one), else `skipped` with one line why. `--no-statusline`
//   skips it this once and leaves a record (so the start hook doesn't undo it); `orbit statusline off` is remembered and leaves it
//   off (read under the settings lock, so an off at the same moment isn't undone); a settings file it can't use is left untouched,
//   `skipped` with why, and recorded. Its note says what changed and how to turn it off; after Orbit became the status line the
//   record's `notice` is "due", and the next start block says it once (the plugin's start hook).
// - startStep: a device that is already set up gets the step once, at its first session start on 0.19.0, with nobody asked: the CLI's
//   start block (`orbit session start --hook`, and `orbit status --hook` for an older plugin) runs it after the block is out, when the
//   seat is a ground seat and Orbit's folder has no record of the status line being set, skipped or turned off (hasRecord). Under the
//   settings lock, without waiting (another session starting at the same moment does it), re-reading the record inside. It leaves a
//   record whatever happens, so it never tries twice; a later `orbit setup` without the flag, or `orbit statusline on`, still does.
//   It says one line, once: the notice when it made Orbit the status line, or finished a record a killed run left unfinished (marked
//   shown, so the plugin doesn't say it again), or why it couldn't and that `orbit statusline on` tries again. It never throws.
//   With a record that says on (t-0804): when the entry is Orbit's but the file its command names is gone (a CLI moved or removed), or
//   the node it names (t-0811: a Node that was moved or removed),
//   the command is brought up to date (platform.statuslineCommand), under the lock, with no notice.
// - Both say one more line, once, when the entry is Orbit's and neither the record nor a backup knows of a status line of the
//   person's own (unknownKeptLine): Orbit can't tell whether they had one.
import { readSeat, isGroundSeat } from './store.js';
import * as platform from './platform.js';
import { sweepTmp } from './usage.js';
import { readState, writeState, hasRecord, turnOn, recordSkip, withLock, setLineLocked, userSettingsPath, currentEntry, isOrbitCommand, unknownKeptLine, REFORMAT_WORDS } from './statusline-settings.js';

/** The note's last words on every change. */
export const STATUSLINE_OFF_HINT = 'to turn it off: orbit statusline off';
/** §57.4: the start block's one line after the step changed Claude Code's settings (the plugin's start hook says the same). */
export const STATUSLINE_NOTICE = "Orbit now reads this device's Claude usage through Claude Code's status line; `orbit statusline off` turns it off.";
const cantUse = (why) => `${why}, so Orbit doesn't read this device's usage through Claude Code's status line (orbit statusline on tries again)`;

/** The seat, or null (none, or a seat file that can't be read). */
function seatOrNull() {
  try { return readSeat(); } catch { return null; }
}

/**
 * setup's statusline step. `noStatusline` is --no-statusline; `orbitCommand` the command to write (platform.statuslineCommand with the
 * cli step's folder). → { result: 'done' | 'already' | 'skipped', note }; it never fails.
 */
export function setupStep({ noStatusline = false, orbitCommand, settingsPath = userSettingsPath() } = {}) {
  sweepTmp();
  const seat = seatOrNull();
  if (!seat) return { result: 'skipped', note: 'this computer has no seat, so it reports no usage' };
  if (!isGroundSeat(seat)) return { result: 'skipped', note: `this computer's seat ${seat.seatId} is an Orbiter's: only a ground seat reports its usage` };
  if (noStatusline) {
    recordSkip({ reason: 'no-statusline', settingsPath });
    return { result: 'skipped', note: "--no-statusline: Claude Code's status line left as it is this time" };
  }
  const r = turnOn({ settingsPath, orbitCommand: orbitCommand ?? platform.statuslineCommand(), notice: 'due', respectOff: true, askUnknown: true });
  if (r.off) return { result: 'skipped', note: `off (orbit statusline off, remembered): left as it is in ${settingsPath}; orbit statusline on turns it back` };
  if (r.why) {
    if (!r.busy) recordSkip({ reason: 'unusable', why: r.why, settingsPath });
    return { result: 'skipped', note: cantUse(r.why) };
  }
  const own = r.kept ? `; your own status line (${r.kept}) is kept and still shows` : '';
  const unknown = r.sayUnknown ? `. ${unknownKeptLine(settingsPath)}` : '';
  const reformatted = r.reformatted ? `; ${REFORMAT_WORDS(settingsPath, r.reformatted)}` : ''; // t-2821
  if (!r.changed) return { result: 'already', note: `Orbit is Claude Code's status line in ${settingsPath}${own}; ${STATUSLINE_OFF_HINT}${unknown}` };
  return { result: 'done', note: `Orbit is now Claude Code's status line in ${settingsPath}: it reads this device's Claude usage (5 hours, the week) for Orbit${own}${reformatted}; ${STATUSLINE_OFF_HINT}${unknown}` };
}

/**
 * t-0804 (§57.4): with a record that says on and Orbit's entry in the file, is the file its command names gone, or (t-0811) the node
 * it names as its first word? (A command that names no file, PATH's orbit or a bare `node`, never is: platform.commandFileGone.)
 */
function commandGone(settingsPath, orbitCommand) {
  const entry = currentEntry(settingsPath);
  if (!entry || typeof entry !== 'object' || !isOrbitCommand(entry.command) || entry.command === orbitCommand) return false;
  return platform.commandFileGone(entry.command);
}

/**
 * The start step's work under the lock (see the header). → the lines to say ([]), never null.
 */
function startLocked({ settingsPath, orbitCommand, hooks }) {
  const state = readState();
  if (hasRecord(state)) return []; // another session did it while this one waited for nothing
  const r = setLineLocked({ settingsPath, orbitCommand, state, notice: 'due', by: 'start', askUnknown: true, hooks });
  if (r.why) {
    if (!r.skipRecorded) {
      try { writeState({ skipped: { reason: 'unusable', why: r.why, at: new Date().toISOString(), by: 'start' }, unfinished: undefined, settingsPath }); } catch { /* the record can't be written either */ }
    }
    return [`Orbit's status line wasn't set: ${r.why}. \`orbit statusline on\` tries again.`];
  }
  const lines = [];
  if (r.noticeDue) {
    writeState({ notice: 'shown', noticeShownAt: new Date().toISOString() });
    lines.push(STATUSLINE_NOTICE);
  }
  if (r.sayUnknown) lines.push(unknownKeptLine(settingsPath));
  if (r.reformatted) lines.push(`${REFORMAT_WORDS(settingsPath, r.reformatted)}.`); // t-2821
  return lines;
}

/**
 * The start block's step (see the header). `orbitCommand` defaults to platform.statuslineCommand() (the orbit a new session finds).
 * `hooks` are setLine's test seams. → the line(s) to print after the block, or null. Never throws.
 */
export function startStep({ orbitCommand, settingsPath = userSettingsPath(), hooks } = {}) {
  try {
    const seat = seatOrNull();
    if (!seat || !isGroundSeat(seat)) return null;
    const cmd = orbitCommand ?? platform.statuslineCommand();
    const first = readState();
    if (hasRecord(first)) {
      if (first.on !== true || !commandGone(settingsPath, cmd)) return null;
      withLock(() => { const state = readState(); if (state.on === true && !state.unfinished) setLineLocked({ settingsPath, orbitCommand: cmd, state }); }, { waitMs: 0 });
      return null; // brought up to date, with no notice
    }
    const out = withLock(() => startLocked({ settingsPath, orbitCommand: cmd, hooks }), { waitMs: 0 });
    if (out?.busy) {
      if (!out.why) return null; // another session is doing it
      recordSkip({ reason: 'unusable', why: out.why, settingsPath, by: 'start' });
      return `Orbit's status line wasn't set: ${out.why}. \`orbit statusline on\` tries again.`;
    }
    return Array.isArray(out) && out.length ? out.join('\n') : null;
  } catch {
    return null;
  }
}
