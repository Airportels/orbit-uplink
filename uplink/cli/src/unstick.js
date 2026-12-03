// §53.2–53.4 (Uplink 0.16.0): `orbit steer` and `orbit cancel`, the sender's ways out of a blocked task, as unstickTask person calls
// (the `orbit login` sign-in, and `session` as §52.3's person calls send it), so they work from any of the person's Macs. Conflict 2
// (§52.5) as `orbit close` and `orbit pull` handle it. Mission Control's refusals print as plain words, never a stack trace; against a
// Mission Control older than 0.16.0 (no unstickTask: the platform's 404 page) they say it needs 0.16.0. There is no `orbit relay`:
// the Console relays, and this Mac's session steers or cancels on the person's word.
import { requirePerson } from './store.js';
import { getIdToken } from './auth.js';
import { personClient } from './mc.js';
import { McError, OrbitError } from './errors.js';
import { ownerFlags, onConflict } from './session.js';
import { stationFor } from './commands/seat.js';

/** unstickTask on a Mission Control without it: the function doesn't exist, so its 404 has no `{ error: { code } }` of Mission Control's. */
export const isTooOldFor016 = (e) => e instanceof McError && e.status === 404 && !e.body?.error?.code;

/** Mission Control's refusals (§53.2) → the words this command prints. `verb` is steer or cancel. */
export function unstickWords(e, verb, taskId) {
  const d = e.body?.error?.details ?? {};
  switch (e.code) {
    case 'not_blocked':
      return verb === 'cancel'
        ? `orbit cancel aborts a blocked task only: ${taskId} is ${d.state ?? 'not blocked'}`
        : `${taskId} is ${d.state ?? 'not blocked'}, not blocked: there is nothing to steer`;
    case 'orbiter_gone':
      return `${d.seatId ?? 'the Orbiter'} on ${taskId} is retired or gone, so nobody would pick up a steer: cancel the task instead (orbit cancel ${taskId})`;
    case 'bad_body':
      return `Mission Control refused the words: ${e.body?.error?.message ?? 'a steer is 1–4,000 characters'}`;
    case 'not_found':
      return `no task ${taskId} of yours: only the person who sent a task can steer or cancel it`;
    default:
      return null;
  }
}

/** One line about the ring (§5's shape), or about there being none. */
export function unstickRingLine(taskId, ring) {
  if (!ring) return `no ring on ${taskId}`;
  if (ring.ok) return `rang ${ring.target === 'rtdb' ? 'the seat' : 'the orbiter'} on ${taskId} (${ring.target}${ring.pr ? `, doorbell #${ring.pr}` : ''}${ring.ringId ? `, ring ${ring.ringId}` : ''})`;
  return `the ring failed (${ring.target}: ${ring.error}); Mission Control's ring watch picks up ready work nobody claimed`;
}

/**
 * unstickTask { taskId, action, body? } with the flags and `session`. → the exit code (3 for conflict 2's question). `name` is the
 * command (steer or cancel) and `argv` its words, for conflict 2's two commands.
 */
export async function unstick({ name, argv, args, taskId, action, body }) {
  const flags = ownerFlags(args);
  const person = requirePerson();
  const stationId = stationFor(args, person);
  const mc = personClient(await getIdToken());
  let r;
  try {
    r = await mc.call('unstickTask', { taskId, action, ...(body !== undefined && { body }), ...flags, ...(args.station && args.station !== true && { stationId }) });
  } catch (e) {
    const code = onConflict(e, name, argv, { json: args.json });
    if (code !== null) return code;
    if (isTooOldFor016(e)) throw new OrbitError(`orbit ${name} needs Mission Control 0.16.0 (this station runs an older one)`, { code: 'mc_too_old', exitCode: 1 });
    const words = e instanceof McError ? unstickWords(e, name, taskId) : null;
    if (words) throw new OrbitError(words, { code: e.code, exitCode: 1 });
    throw e;
  }
  if (args.json) { console.log(JSON.stringify(r, null, 2)); return 0; }
  const t = r.task ?? {};
  console.log(`${name === 'steer' ? 'steered' : 'cancelled'} ${taskId}${t.title ? ` ("${t.title}")` : ''}: now ${t.state ?? '?'}`);
  console.log(unstickRingLine(taskId, r.ring));
  return 0;
}
