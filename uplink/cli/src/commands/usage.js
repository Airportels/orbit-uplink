// orbit usage [--usage n] [--five-hour n] [--weekly-resets iso] [--five-hour-resets iso] [--json]   (CONTRACT §57.4, Uplink 0.19.0)
// The session's path to this device's usage, where no status line runs (`claude -p`, and so the desktop app's sessions): the start
// block asks a ground session that has the desktop app's usage tool to read the plan's limits at start, and again before `orbit send`
// and `orbit pull`, and pass the 5-hour and the all-models weekly figures here. §44.1's rules hold: never guess a figure, never reuse
// one across a reset, send nothing without the tool.
// - With heartbeat's flags (--usage is the week, --five-hour the 5-hour window, both 0–1; --weekly-resets and --five-hour-resets ISO
//   times; heartbeat.js' figureFlag, isoFlag and usageFrom): a bad one exits 2 before any call. Then the figures are saved in Orbit's
//   folder (usage.json, source session) and posted with postGroundUsage, source `session` and this Claude session's id when it has one
//   (CLAUDE_CODE_SESSION_ID): nothing else leaves the computer. The send is recorded on the device's last-send mark, so the status
//   line doesn't send the same figures again at once. Only a ground seat reports: any other seat (or none) exits 1, the figures saved.
//   A Mission Control older than 0.19.0 (postGroundUsage's 404) exits 1 saying so, and is left alone for an hour.
// - With none: the saved figures, when they were measured and how (the status line, or a session through this command).
// - §69.4 (Uplink 0.21.13): on a Mission Control 0.21.13 the post also carries this session's spend (ground-spend.js: collected from
//   its transcript, cleared on the 2xx), the account and the hook-skipped count, and runsOn from --model and --effort (what the
//   desktop app's get_session reads: configured_model, effort_level; checked as orbitctl checks them, exit 2 before anything).
import { parseArgs } from '../args.js';
import { readSeat, isGroundSeat } from '../store.js';
import { seatClient } from '../mc.js';
import { McError, OrbitError } from '../errors.js';
import { claudeSessionId } from '../session.js';
import { usageFrom } from './heartbeat.js';
import { saveFigures, readSaved, readMark, updateMark, writeJsonAtomic, usagePaths, mcTooOld, pct, MC_OLD_MS } from '../usage.js';
import { spendRunsOn } from '../spend.js';
import { contractOf, contractAtLeast } from '../ground-task.js';
import { transcriptOf, prepareSpend, postWithSpend } from '../ground-spend.js';

const USAGE = 'orbit usage [--usage <0..1>] [--five-hour <0..1>] [--weekly-resets <iso>] [--five-hour-resets <iso>] [--model <id>] [--effort <word>] [--json]';
const FLAGS = ['usage', 'five-hour', 'weekly-resets', 'five-hour-resets', 'model', 'effort', 'json'];

function show(json) {
  const saved = readSaved();
  const mark = readMark();
  if (json) {
    console.log(JSON.stringify({ saved, lastSend: mark ? { at: mark.at ?? null, source: mark.source ?? null, result: mark.result ?? null } : null }, null, 2));
    return 0;
  }
  if (!saved) { console.log('No usage saved on this device yet: the status line saves it as Claude Code answers, or run orbit usage with --usage and --five-hour.'); return 0; }
  const u = saved.usage ?? {};
  const how = saved.source === 'session' ? 'a session (orbit usage)' : 'the status line';
  console.log(`Usage on this device: 5h ${pct(u.fiveHourUtilization)}${u.fiveHourResetsAt ? ` (resets ${u.fiveHourResetsAt})` : ''} · week ${pct(u.weeklyUtilization)}${u.weeklyResetsAt ? ` (resets ${u.weeklyResetsAt})` : ''}`);
  console.log(`Measured ${saved.measuredAt ?? 'at an unknown time'} by ${how}.${mark?.at ? ` Last sent ${mark.at}${mark.result ? ` (${mark.result})` : ''}.` : ''}`);
  return 0;
}

export async function run(argv) {
  const args = parseArgs(argv, { booleans: ['json'] });
  const unknown = Object.keys(args).filter((k) => k !== '_' && !FLAGS.includes(k));
  if (args._.length || unknown.length) throw new OrbitError(`${args._.length ? `unexpected "${args._[0]}"` : `unknown option --${unknown[0]}`}\nusage: ${USAGE}`, { exitCode: 2 });
  let usage;
  try {
    usage = usageFrom(args); // exits 2 on a bad figure or time, before anything is saved or sent
  } catch (e) {
    if (e instanceof OrbitError) e.message = e.message.replace(/\nusage: .*$/s, `\nusage: ${USAGE}`); // this command's usage, not heartbeat's
    throw e;
  }
  let runsOn;
  try {
    runsOn = spendRunsOn({ model: args.model === true ? '' : args.model, effort: args.effort === true ? '' : args.effort }); // §69.3's checks, exit 2
  } catch (e) {
    throw new OrbitError(`${e.message}\nusage: ${USAGE}`, { exitCode: 2 });
  }
  if (!usage) return show(Boolean(args.json));
  saveFigures(usage, 'session');
  const seat = readSeat();
  if (!seat) throw new OrbitError('saved here; not sent: this device has no seat', { hint: 'run: orbit setup (or /orbit:orbit-setup in Claude Code)' });
  if (!isGroundSeat(seat)) throw new OrbitError(`saved here; not sent: this device's seat ${seat.seatId} is an Orbiter's, and an Orbiter reports usage with its heartbeat`);
  const at = new Date().toISOString();
  const prev = readMark();
  if (mcTooOld(prev)) throw new OrbitError(`saved here; not sent: this station's Mission Control is older than 0.19.0 and doesn't take a device's usage yet (asked again after ${prev.mcOldUntil})`);
  const body = { usage, source: 'session' };
  const sid = claudeSessionId();
  if (sid) body.claudeSessionId = sid;
  const client = seatClient(seat);
  let prep = null;
  const contract = await contractOf(client);
  if (contractAtLeast(contract)) { // §69.4: from Mission Control 0.21.13
    prep = prepareSpend({ sid, transcript: transcriptOf(sid), contract, waitMs: 10_000 });
    if (prep.unread && sid) process.stderr.write(`spend: not read (${prep.unread})\n`);
    Object.assign(body, prep.fields);
    if (runsOn) body.runsOn = runsOn;
  }
  try {
    const { res: r, sent } = await postWithSpend(prep, body, () => client.call('postGroundUsage', body), { say: (line) => process.stderr.write(`${line}\n`) });
    writeJsonAtomic(usagePaths.mark(), { at, usage, source: 'session', result: 'sent', finishedAt: new Date().toISOString() });
    if (args.json) console.log(JSON.stringify({ sent: { ...body, ...(body.account && { account: { email: '(sent)' } }) }, received: r, ...(sent && { spendSent: sent }) })); // 70.3: the email is never printed
    else console.log(`usage sent: 5h ${pct(usage.fiveHourUtilization)} · week ${pct(usage.weeklyUtilization)} (source session${sid ? ', this Claude session' : ''})${sent ? `; spend: ${sent.calls} call(s), ${sent.total} tokens` : ''}`);
    return 0;
  } catch (e) {
    if (e instanceof McError && e.status === 404) {
      updateMark({ mcOldUntil: new Date(Date.now() + MC_OLD_MS).toISOString() });
      throw new OrbitError('saved here; not sent: this station\'s Mission Control is older than 0.19.0 and doesn\'t take a device\'s usage yet');
    }
    throw e;
  }
}
