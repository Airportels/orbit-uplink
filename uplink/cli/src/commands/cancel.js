// orbit cancel <taskId> [--as-owner | --take-over] [--station s] [--json] (§53.2, §53.4, v0.16.0): abort a blocked task.
// unstickTask { action: 'abort' }: blocked → cancelled (Task.cancel { by: 'unstick' }), the Orbiter rung; its branch stays. Only a
// blocked task, and only the person who sent it. Yours to run: a session cancels only on its person's own words.
import { parseArgs } from '../args.js';
import { OrbitError } from '../errors.js';
import { unstick } from '../unstick.js';

const USAGE = 'orbit cancel <taskId> [--as-owner | --take-over] [--station s] [--json]';

export async function run(argv) {
  const args = parseArgs(argv, { booleans: ['json', 'as-owner', 'take-over'] });
  const [taskId, ...extra] = args._;
  if (!taskId || extra.length) throw new OrbitError(`${taskId ? 'one task id only' : 'missing <taskId>'}\nusage: ${USAGE}`, { exitCode: 2 });
  return unstick({ name: 'cancel', argv, args, taskId, action: 'abort' });
}
