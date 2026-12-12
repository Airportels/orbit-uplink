// node hooks/task-hook.mjs prompt|gate|stop   (CONTRACT §70.3, plugin 0.21.13): the plugin's UserPromptSubmit, PreToolUse
// (Edit|Write|NotebookEdit|Bash) and Stop hooks. Each finds this device's Orbit CLI as the start hook does (find-cli.mjs) and runs
// `orbit hook <kind>` with Claude Code's JSON on stdin, passing its stdout, stderr and exit code through: the CLI decides (a gate's
// exit 2 refuses the tool, a stop's JSON holds the turn). The hooks never fail the session:
// - no CLI, a CLI older than 0.21.13 (no `orbit hook`), or none of Orbit on this device: exit 0, nothing printed (work goes on);
// - the CLI fails, is killed or runs past TASK_HOOK_MS: exit 0, and on a device with a seat one "hook skipped" is counted in the
//   Orbit home's hook-skipped.json for the next post (70.3's failing open). Only a gate's exit 2 and a stop's JSON pass through.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cliVersionOf, cmpVersions, findCli } from './find-cli.mjs';

export const TASK_HOOK_MIN = '0.21.13';
export const TASK_HOOK_MS = 8000;
const KINDS = ['prompt', 'gate', 'stop'];
const orbitHome = () => process.env.ORBIT_HOME || join(homedir(), '.orbit');

/** One more "hook skipped", on a device with a seat only. Never throws. */
export function countSkip() {
  try {
    const home = orbitHome();
    if (!existsSync(join(home, 'seat.json'))) return;
    const p = join(home, 'hook-skipped.json');
    let n = 0;
    try { n = JSON.parse(readFileSync(p, 'utf8'))?.count; } catch { n = 0; }
    mkdirSync(home, { recursive: true, mode: 0o700 });
    const tmp = `${p}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ count: Math.min((Number.isInteger(n) && n > 0 ? n : 0) + 1, 10_000), at: new Date().toISOString() }) + '\n', { mode: 0o600 });
    renameSync(tmp, p);
  } catch { /* nothing to record it in */ }
}

function readStdin() {
  try { return process.stdin.isTTY ? '' : readFileSync(0); } catch { return ''; }
}

/**
 * One hook run: the CLI found (or `o.found`, `o.version` for a test) runs `orbit hook <kind>` with `input` on stdin. → { code,
 * stdout, stderr }: the CLI's own for an exit 0 (and a gate's 2), else exit 0 with nothing, one skip counted. Never throws.
 */
export async function runHook(kind, input, o = {}) {
  const none = { code: 0, stdout: '', stderr: '' };
  if (!KINDS.includes(kind)) return none;
  let found = o.found;
  if (!found) { try { found = findCli({ root: fileURLToPath(new URL('..', import.meta.url)) }); } catch { found = {}; } }
  if (!found?.js && !found?.bin) return none; // no Orbit here: nothing to gate
  let C = o.version ?? null;
  if (!C) { try { C = cliVersionOf(found); } catch { C = null; } }
  if (!C || cmpVersions(C, TASK_HOOK_MIN) < 0) return none; // an older CLI has no `orbit hook`
  const [cmd, args] = found.js ? [process.execPath, [found.js, 'hook', kind]] : [found.bin, ['hook', kind]];
  return new Promise((resolve) => {
    let child;
    let done = false;
    const out = [];
    const err = [];
    const finish = (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (code === 0 || (code === 2 && kind === 'gate')) return resolve({ code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') });
      countSkip(); // the CLI failed: the work goes on (70.3)
      resolve(none);
    };
    const timer = setTimeout(() => { try { child?.kill(); } catch {} finish('timeout'); }, o.timeoutMs ?? TASK_HOOK_MS);
    try {
      child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    } catch {
      finish('spawn');
      return;
    }
    child.stdout.on('data', (c) => out.push(c));
    child.stderr.on('data', (c) => err.push(c));
    child.on('error', () => finish('error'));
    child.on('close', (code) => finish(code));
    child.stdin.on('error', () => {});
    child.stdin.end(input ?? '');
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.on('uncaughtException', () => { countSkip(); process.exit(0); });
  process.stdout.on('error', () => {});
  runHook(process.argv[2], readStdin()).then((r) => {
    process.stdout.write(r.stdout);
    process.stderr.write(r.stderr);
    process.exitCode = r.code;
  }, () => { countSkip(); process.exitCode = 0; });
}
