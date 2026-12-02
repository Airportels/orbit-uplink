// §52.7 (Uplink 0.15.0): the Claude Code process a hook runs under, so `orbit session start --hook` can keep the tab's last Claude
// session id by it (a /clear's new id then finds the identity the tab had; a fork in the same process finds the session it came
// from). Claude Code runs a hook's command through a shell (sh -c on macOS and Linux; Git Bash, or PowerShell without it, on
// Windows), and a shell may exec the command or stay as its parent: the Claude Code process is the first ancestor that isn't a
// shell. Linux reads /proc, macOS asks /bin/ps, Windows asks PowerShell once for the whole walk (each by its full path, never a bare
// name a working folder could supply: §37 W6, N9). V180 (t-0482): the answer is the process's pid with its start time (Linux
// /proc/<pid>/stat field 22, macOS ps's lstart, Windows CreationDate), so a file kept by pid is trusted only for that same process (a
// reused pid has another start time). Anything that fails, or a walk that finds no answer, gives null: then the hook names no
// process, and no tab file is written or read. Never an error, never a wait past `timeoutMs`.
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { basename, win32 } from 'node:path';

/** The shells a hook command can run under (a login shell's name may start with '-'). */
export const SHELL_RE = /^-?(sh|bash|zsh|dash|ksh|mksh|fish|cmd|powershell|pwsh)(\.exe)?$/i;
const MAX_UP = 4;

/** { ppid, name, start } of `pid` on Linux or macOS (start: when it started, as the platform says it), or null. */
export function processInfo(pid, { platform = process.platform, timeoutMs = 500 } = {}) {
  try {
    if (platform === 'linux') {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8'); // "pid (comm) state ppid ...": comm may hold spaces and ')'
      const close = stat.lastIndexOf(')');
      const name = stat.slice(stat.indexOf('(') + 1, close);
      const rest = stat.slice(close + 2).split(' '); // field 3 (state) onwards: field N is rest[N - 3]
      const ppid = Number(rest[1]);
      const start = rest[19]; // field 22, starttime (clock ticks since boot)
      return Number.isInteger(ppid) && /^\d+$/.test(start ?? '') ? { ppid, name, start } : null;
    }
    const r = spawnSync('/bin/ps', ['-o', 'ppid=', '-o', 'lstart=', '-o', 'comm=', '-p', String(pid)], { encoding: 'utf8', timeout: timeoutMs });
    const m = /^\s*(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s+(.+?)\s*$/.exec(r.stdout ?? ''); // lstart: "Wed Dec  2 12:00:00 2026"
    return m ? { ppid: Number(m[1]), name: basename(m[3]), start: m[2].replace(/\s+/g, ' ') } : null;
  } catch {
    return null;
  }
}

/** N9's PowerShell, by its full path: %SystemRoot%\System32 (Sysnative under WOW64)\WindowsPowerShell\v1.0\powershell.exe. */
export function powershellPath(env = process.env) {
  const root = env.SystemRoot || env.SYSTEMROOT || 'C:\\Windows';
  return win32.join(root, env.PROCESSOR_ARCHITEW6432 ? 'Sysnative' : 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

/** Windows: one PowerShell run walks up from `pid` past the shells; it prints "<pid> <CreationDate, UTC ticks>" of the first that isn't one. */
function windowsWalk(pid, timeoutMs) {
  const script = `$id=${Number(pid)}; for($i=0;$i -lt ${MAX_UP};$i++){ $p=Get-CimInstance Win32_Process -Filter "ProcessId=$id"; if(-not $p){break}; if($p.Name -notmatch '${SHELL_RE.source.replace(/'/g, "''")}'){ "$id $($p.CreationDate.ToUniversalTime().Ticks)"; break }; $id=$p.ParentProcessId }`;
  try {
    const r = spawnSync(powershellPath(), ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', timeout: timeoutMs, windowsHide: true });
    const m = /^(\d+) (\d+)$/.exec((r.stdout ?? '').trim());
    return m ? { pid: Number(m[1]), start: m[2] } : null;
  } catch {
    return null;
  }
}

/**
 * The Claude Code process this hook runs under, the first ancestor from `start` that isn't a shell: { pid, start }, or null when the
 * walk can't tell (then no tab file: V180). `info` is the tests' stand-in.
 */
export function claudeProcessId({ start = process.ppid, platform = process.platform, info = (pid) => processInfo(pid, { platform }), timeoutMs = 1000 } = {}) {
  if (platform === 'win32') return windowsWalk(start, timeoutMs);
  let pid = start;
  for (let i = 0; i < MAX_UP && pid > 1; i++) {
    const p = info(pid);
    if (!p) return null; // can't tell: never the hook's own parent (a short-lived shell's pid is soon reused)
    if (!SHELL_RE.test(p.name)) return p.start ? { pid, start: p.start } : null;
    pid = p.ppid;
  }
  return null;
}
