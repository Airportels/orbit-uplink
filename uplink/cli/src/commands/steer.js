// orbit steer <taskId> "<words>" | --body-file <f> [--as-owner | --take-over] [--station s] [--json] (§53.2, §53.4, v0.16.0): tell
// the Orbiter of a blocked task how to get past its block. unstickTask { action: 'steer', body }: the words go as given (the person's
// direction, never trimmed beyond what Mission Control does, never reworded) in a note `steer: <words>`, and the task goes back to
// ready, ringing the Orbiter. An empty or blank body is refused before any call. Yours to run: a session steers only on its person's
// own words.
import { readFileSync } from 'node:fs';
import { parseArgs } from '../args.js';
import { OrbitError } from '../errors.js';
import { unstick } from '../unstick.js';

const USAGE = 'orbit steer <taskId> "<words>" | --body-file <f> [--as-owner | --take-over] [--station s] [--json]';
const usage = (m) => new OrbitError(`${m}\nusage: ${USAGE}`, { exitCode: 2 });

export async function run(argv) {
  const args = parseArgs(argv, { booleans: ['json', 'as-owner', 'take-over'] });
  const [taskId, words, ...extra] = args._;
  if (!taskId) throw usage('missing <taskId>');
  if (extra.length) throw usage('one body only (quote the words)');
  const file = args['body-file'] !== undefined && args['body-file'] !== true ? String(args['body-file']) : undefined;
  if (args['body-file'] === true) throw usage('--body-file needs a file');
  if (file !== undefined && words !== undefined) throw usage('the words or --body-file, not both');
  let body = words;
  if (file !== undefined) {
    try { body = readFileSync(file, 'utf8'); } catch (e) { throw usage(`can't read ${file} (${e.code ?? e.message})`); }
  }
  if (body === undefined || body.trim() === '') throw usage('the words to the Orbiter are empty: say how to get past the block');
  return unstick({ name: 'steer', argv, args, taskId, action: 'steer', body });
}
