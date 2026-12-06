// Everything that differs by platform (CONTRACT §37, v0.13.1, W2): finding programs (W4, W5), running them (W6), npm's layout (W8),
// writability (W11), the words a person reads (W13, W20, W21) and the line split (W7). No other file in src/ asks which platform it
// runs on, except src/commands/login.js (the browser opener) and src/watch.js (W25's signals); the plugin carries its own copies
// (uplink/plugin/hooks/find-cli.mjs, W15a). POSIX behaviour is unchanged (W3).
//
// Every function takes an optional last argument `o` = { platform, env, exists, mkdtemp, rm, realpath, run, path, execPath, homedir,
// listDir, readFile, mkdir }, so a test can be Windows on macOS or Linux (W30). The defaults are process.platform and process.env, a
// stat-based file check (on POSIX also X_OK), fs.mkdtempSync, fs.rmSync, fs.realpathSync.native, a spawnSync runner (the one seam for
// every child process), path.win32 or path.posix by platform, os.homedir (§42 U11), and fs.readdirSync, fs.readFileSync and a
// recursive fs.mkdirSync (§42 U13, U15: the Claude app's own copy on Windows).
import { spawnSync } from 'node:child_process';
import { accessSync, constants, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { homedir as osHomedir } from 'node:os';
import { posix, win32 } from 'node:path';
import { OrbitError } from './errors.js';

const isFile = (p) => { try { return statSync(p).isFile(); } catch { return false; } };
const isExecutable = (p) => { try { if (!statSync(p).isFile()) return false; accessSync(p, constants.X_OK); return true; } catch { return false; } };
const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };

/** The context for `o`: every seam with its default. */
export function ctx(o = {}) {
  const platform = o.platform ?? process.platform;
  const win = platform === 'win32';
  return {
    platform,
    win,
    env: o.env ?? process.env,
    // On Windows existence is the test (W4); on POSIX a program must be executable, as before (W3).
    exists: o.exists ?? (win ? isFile : isExecutable),
    isFile: o.isFile ?? o.exists ?? isFile,
    isDir: o.isDir ?? isDir,
    mkdtemp: o.mkdtemp ?? mkdtempSync,
    rm: o.rm ?? rmSync,
    realpath: o.realpath ?? realpathSync.native,
    run: o.run ?? ((cmd, args, opts) => spawnSync(cmd, args, opts)),
    path: o.path ?? (win ? win32 : posix),
    execPath: o.execPath ?? process.execPath,
    homedir: o.homedir ?? osHomedir,
    listDir: o.listDir ?? readdirSync,
    readFile: o.readFile ?? ((p) => readFileSync(p, 'utf8')),
    mkdir: o.mkdir ?? ((p) => mkdirSync(p, { recursive: true })),
  };
}

export const isWindows = (o = {}) => ctx(o).win;

/** W7: a child's output, split on \r?\n. */
export const splitLines = (s) => String(s ?? '').split(/\r?\n/);

/** W4: the env's PATH value; on win32 the key is matched without case (`Path` or `PATH`). */
export function pathValue(o = {}) {
  const c = ctx(o);
  if (!c.win) return c.env.PATH ?? '';
  const key = Object.keys(c.env).find((k) => k.toUpperCase() === 'PATH');
  return key ? c.env[key] ?? '' : '';
}

/** W4: PATHEXT's extensions (empty entries dropped); unset or empty → .COM;.EXE;.BAT;.CMD. */
export function pathExts(o = {}) {
  const c = ctx(o);
  const key = Object.keys(c.env).find((k) => k.toUpperCase() === 'PATHEXT');
  const exts = String((key && c.env[key]) || '').split(';').map((e) => e.trim()).filter(Boolean);
  return exts.length ? exts : ['.COM', '.EXE', '.BAT', '.CMD'];
}

/**
 * W4: the full path of `name` on PATH, or null. POSIX: each PATH folder in order, an executable file (as 0.13.0). win32: PATH
 * split on `;`, each entry trimmed, its surrounding `"` stripped, empty and relative entries skipped; a name whose extension is in
 * PATHEXT is tried as it is, any other name as name + ext for each extension in order. Never the extensionless name (an sh script
 * Windows can't run), no X_OK test.
 */
export function which(name, o = {}) {
  const c = ctx(o);
  if (!c.win) {
    for (const dir of pathValue(c).split(posix.delimiter)) {
      if (!dir) continue;
      const p = posix.join(dir, name);
      if (c.exists(p)) return p;
    }
    return null;
  }
  const exts = pathExts(c);
  const ext = win32.extname(name).toUpperCase();
  // An appended extension is written in lower case (PATHEXT is upper case; NTFS matches without case): git.exe, orbit.cmd.
  const names = ext && exts.some((e) => e.toUpperCase() === ext) ? [name] : exts.map((e) => name + e.toLowerCase());
  for (const raw of pathValue(c).split(';')) {
    const dir = raw.trim().replace(/^"(.*)"$/, '$1').trim();
    if (!dir || !win32.isAbsolute(dir)) continue;
    for (const n of names) {
      const p = win32.join(dir, n);
      if (c.exists(p)) return p;
    }
  }
  return null;
}

/**
 * W5: do `a` and `b` name the same install? POSIX: the same file by real path (as 0.13.0). win32: the resolved paths match without
 * case after a final .cmd, .ps1 or .exe is dropped; each resolves with realpath when both exist, else path.win32.resolve.
 */
export function sameInstall(a, b, o = {}) {
  const c = ctx(o);
  if (!a || !b) return false;
  if (!c.win) {
    try { return c.realpath(a) === c.realpath(b); } catch { return false; }
  }
  let ra = win32.resolve(a), rb = win32.resolve(b);
  if (c.isFile(a) && c.isFile(b)) { try { ra = c.realpath(a); rb = c.realpath(b); } catch { /* keep the resolved paths */ } }
  const norm = (p) => p.replace(/\.(cmd|ps1|exe)$/i, '').toLowerCase();
  return norm(ra) === norm(rb);
}

/**
 * W8: where npm puts things for `prefix`. win32: binDir = prefix, shim = prefix\orbit.cmd, pkgDir =
 * prefix\node_modules\@airportels\orbit-cli. POSIX: binDir = prefix/bin, shim = prefix/bin/orbit, pkgDir =
 * prefix/lib/node_modules/@airportels/orbit-cli. orbitJs = pkgDir/bin/orbit.js on both.
 */
export function layout(prefix, o = {}) {
  const c = ctx(o);
  const p = c.win ? win32 : posix;
  const binDir = c.win ? prefix : p.join(prefix, 'bin');
  const pkgDir = c.win ? p.join(prefix, 'node_modules', '@airportels', 'orbit-cli') : p.join(prefix, 'lib', 'node_modules', '@airportels', 'orbit-cli');
  return { binDir, shim: p.join(binDir, c.win ? 'orbit.cmd' : 'orbit'), pkgDir, orbitJs: p.join(pkgDir, 'bin', 'orbit.js') };
}

/**
 * W11: can npm write under `prefix`? win32: a real create and remove (mkdtemp, then rm) in the prefix, or in its nearest existing
 * parent; fs.access ignores ACLs. POSIX: as 0.13.0 (setup.js writableDir: the folder, and lib, lib/node_modules and bin when there,
 * pass W_OK). → { ok, code? }: code EPERM (or what mkdtemp threw) when it can't.
 */
export function writable(prefix, o = {}) {
  const c = ctx(o);
  let p = prefix;
  for (;;) {
    if (c.isDir(p)) break;
    const up = c.path.dirname(p);
    if (up === p) return { ok: false, code: 'ENOENT' };
    p = up;
  }
  if (c.win) {
    let tmp;
    try {
      tmp = c.mkdtemp(win32.join(p, 'orbit-w-'));
      c.rm(tmp, { recursive: true, force: true });
      return { ok: true };
    } catch (e) {
      return { ok: false, code: e?.code ?? 'EPERM' };
    }
  }
  try { accessSync(p, constants.W_OK); } catch (e) { return { ok: false, code: e?.code ?? 'EACCES' }; }
  if (p === prefix) {
    for (const sub of ['lib', posix.join('lib', 'node_modules'), 'bin']) { // a folder npm writes into, when it is already there
      const d = posix.join(p, sub);
      if (c.isDir(d)) { try { accessSync(d, constants.W_OK); } catch (e) { return { ok: false, code: e?.code ?? 'EACCES' }; } }
    }
  }
  return { ok: true };
}

/**
 * W6a: npm's own script on win32: `<dirname(execPath)>\node_modules\npm\bin\npm-cli.js`, else the same relative file beside the
 * folder of which('npm'). null when neither exists (check fails no_npm). POSIX: null (npm runs by name, as 0.13.0).
 */
export function npmCliJs(o = {}) {
  const c = ctx(o);
  if (!c.win) return null;
  const rel = ['node_modules', 'npm', 'bin', 'npm-cli.js'];
  const first = win32.join(win32.dirname(c.execPath), ...rel);
  if (c.isFile(first)) return first;
  const npm = which('npm', c);
  if (npm) {
    const beside = win32.join(win32.dirname(npm), ...rel);
    if (c.isFile(beside)) return beside;
  }
  return null;
}

/** W6a: { cmd, args } that run npm with `args`: win32 node + npm-cli.js, no shell; POSIX `npm` by name. null: no npm (win32). */
export function npmCommand(args, o = {}) {
  const c = ctx(o);
  if (!c.win) return { cmd: 'npm', args };
  const js = npmCliJs(c);
  return js ? { cmd: c.execPath, args: [js, ...args] } : null;
}

/** W6a: run npm (spawnSync options as given, never a shell). No npm on win32 → { status: null, error: { code: 'no_npm' } }. */
export function runNpm(args, opts = {}, o = {}) {
  const c = ctx(o);
  const n = npmCommand(args, c);
  if (!n) return { status: null, stdout: '', stderr: '', error: { code: 'no_npm' } };
  return c.run(n.cmd, n.args, { ...opts, shell: false });
}

/** W6b: run an installed orbit's `orbit.js` with Node (never through its shim), on every platform. */
export function runOrbit(orbitJs, args, opts = {}, o = {}) {
  const c = ctx(o);
  return c.run(c.execPath, [orbitJs, ...args], { ...opts, shell: false });
}

/** W6c: claude on PATH → { path, kind: 'exe' | 'cmd' | 'posix' }, or null. */
export function findClaude(o = {}) {
  const c = ctx(o);
  const p = which('claude', c);
  if (!p) return null;
  if (!c.win) return { path: p, kind: 'posix' };
  return { path: p, kind: /\.(cmd|bat)$/i.test(p) ? 'cmd' : 'exe' };
}

/** cmd.exe by its full path: ComSpec, else <SystemRoot>\System32\cmd.exe (W6c, W6d's browser opener). */
export function cmdExe(o = {}) {
  const c = ctx(o);
  const key = (k) => Object.keys(c.env).find((x) => x.toUpperCase() === k);
  const comspec = key('COMSPEC') && c.env[key('COMSPEC')];
  if (comspec) return comspec;
  const root = (key('SYSTEMROOT') && c.env[key('SYSTEMROOT')]) || 'C:\\Windows';
  return win32.join(root, 'System32', 'cmd.exe');
}

// ── §39 N9 (0.13.3): Windows PowerShell 5.1 by its absolute path, for the two registry reads setup needs (git's InstallPath, and
// the machine and user Path a just-installed program is on). The plugin's fetch-cli.mjs carries the same constants and list; the
// parity test (source-copy.test.mjs) pins that both give the same argv and candidates. ──

/** N9: the env's value for `k`, its key matched without case (Windows' env is case-insensitive). */
const envOf = (env, k) => { const key = Object.keys(env).find((x) => x.toUpperCase() === k); return key ? env[key] : undefined; };
/** N9 (WOW64): a 32-bit Node on 64-bit Windows (PROCESSOR_ARCHITEW6432 set), where System32 and %ProgramFiles% are the 32-bit view. */
export const isWow64 = (env) => !!envOf(env, 'PROCESSOR_ARCHITEW6432');
/**
 * N9: %SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe, never a bare `powershell` a working folder could supply. Under WOW64
 * %SystemRoot%\Sysnative\…, the 64-bit PowerShell, which sees the 64-bit registry (a 64-bit Git's InstallPath, the real Path).
 */
export function powershellExe(o = {}) {
  const c = ctx(o);
  const root = envOf(c.env, 'SYSTEMROOT') || 'C:\\Windows';
  return win32.join(root, isWow64(c.env) ? 'Sysnative' : 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}
/** N9: %ProgramFiles%, or %ProgramW6432% under WOW64 (where a 64-bit Git is installed), else undefined. */
export const programFilesOf = (env) => (isWow64(env) && envOf(env, 'PROGRAMW6432')) || envOf(env, 'PROGRAMFILES');
/** N9: the argv for one script: no profile, no prompt. */
export const psArgs = (script) => ['-NoProfile', '-NonInteractive', '-Command', script];
const PS_UTF8 = '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; ';
/** N9: GitForWindows' InstallPath, HKLM then HKCU, as `HKLM=<path>` / `HKCU=<path>` lines. */
export const GIT_REG_SCRIPT = PS_UTF8 + "foreach ($h in 'HKLM','HKCU') { $v = (Get-ItemProperty -Path ($h + ':\\SOFTWARE\\GitForWindows') -Name InstallPath -ErrorAction SilentlyContinue).InstallPath; if ($v) { $h + '=' + $v } }";
/** N9 (W12): the machine and user Path, already expanded, as `MACHINE=<path>` and `USER=<path>` lines. */
export const PATH_REG_SCRIPT = PS_UTF8 + "'MACHINE=' + [Environment]::GetEnvironmentVariable('Path','Machine'); 'USER=' + [Environment]::GetEnvironmentVariable('Path','User')";
export const PS_TIMEOUT_MS = 10_000;

/** N9: run one script through powershellExe (UTF-8 output). → its output lines, or null when it didn't answer (exit, timeout). */
export function powershellLines(script, o = {}) {
  const c = ctx(o);
  const r = c.run(powershellExe(c), psArgs(script), { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: PS_TIMEOUT_MS, windowsHide: true });
  if (!r || r.error || r.status !== 0) return null;
  return splitLines(String(r.stdout ?? '')).map((l) => l.trim()).filter(Boolean);
}

/** `KEY=value` lines → { KEY: value } (the first `=` splits). */
const keyed = (lines) => Object.fromEntries((lines ?? []).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]).filter(([k]) => k));

/**
 * N9 (amends W4 and X2): where Git for Windows may be when PATH has no git.exe, in order: HKLM, then HKCU, GitForWindows
 * InstallPath\cmd\git.exe; %ProgramFiles%\Git\cmd\git.exe (%ProgramW6432% under WOW64); %LOCALAPPDATA%\Programs\Git\cmd\git.exe. win32 only (else []).
 */
export function winGitCandidates(o = {}) {
  const c = ctx(o);
  if (!c.win) return [];
  const env = (k) => { const key = Object.keys(c.env).find((x) => x.toUpperCase() === k); return key ? c.env[key] : undefined; };
  const reg = keyed(powershellLines(GIT_REG_SCRIPT, c));
  const out = [];
  for (const h of ['HKLM', 'HKCU']) if (reg[h]) out.push(win32.join(reg[h], 'cmd', 'git.exe'));
  const pf = programFilesOf(c.env);
  if (pf) out.push(win32.join(pf, 'Git', 'cmd', 'git.exe'));
  if (env('LOCALAPPDATA')) out.push(win32.join(env('LOCALAPPDATA'), 'Programs', 'Git', 'cmd', 'git.exe'));
  return out;
}

/** N9 (W12): the machine and user Path from the registry, already expanded, or null when the call fails. */
export function registryPaths(o = {}) {
  const lines = powershellLines(PATH_REG_SCRIPT, o);
  if (!lines) return null;
  const k = keyed(lines);
  return { machine: k.MACHINE ?? '', user: k.USER ?? '' };
}

/** W4's which over a given Path value instead of the env's (the env's own PATH key, any case, replaced): set as `Path` on win32 and
 *  `PATH` on POSIX (§42 U26: POSIX's pathValue reads only `PATH`). */
export function whichIn(name, pathStr, o = {}) {
  const c = ctx(o);
  const env = Object.fromEntries(Object.entries(c.env).filter(([k]) => k.toUpperCase() !== 'PATH'));
  env[c.win ? 'Path' : 'PATH'] = pathStr;
  return which(name, { ...o, platform: c.platform, env });
}

/**
 * §42 U11, U26: the orbit a new session runs, as the hook finds it (W15 steps 1–2, find-cli.mjs installedCandidates). PATH is
 * ORBIT_SESSION_PATH when that is set, even to '' (searched with whichIn), else the env's (which). POSIX: the PATH hit, else
 * ${ORBIT_HOME or <homedir>/.orbit}/npm/bin/orbit when it is there. win32: layout(dirname(hit)).orbitJs when it is a file, else
 * layout(<APPDATA>\npm).orbitJs when that is. → { file, shim, step } (step 1: PATH, 2: the fallback; shim: win32's W4 hit, or the
 * fallback's orbit.cmd; undefined on POSIX), or null.
 */
export function sessionOrbit(o = {}) {
  const c = ctx(o);
  const hit = c.env.ORBIT_SESSION_PATH !== undefined ? whichIn('orbit', c.env.ORBIT_SESSION_PATH, c) : which('orbit', c);
  if (c.win) {
    if (hit) {
      const js = layout(c.path.dirname(hit), c).orbitJs;
      if (c.isFile(js)) return { file: js, shim: hit, step: 1 };
    }
    const L = fallbackLayout(c);
    return L && c.isFile(L.orbitJs) ? { file: L.orbitJs, shim: L.shim, step: 2 } : null;
  }
  if (hit) return { file: hit, shim: undefined, step: 1 };
  const own = c.path.join(sessionFallback(c), 'orbit');
  return c.exists(own) ? { file: own, shim: undefined, step: 2 } : null;
}

/** win32: layout(<APPDATA>\npm), or null with no APPDATA (the key matched without case). */
function fallbackLayout(c) {
  const key = Object.keys(c.env).find((k) => k.toUpperCase() === 'APPDATA');
  return key && c.env[key] ? layout(c.path.join(c.env[key], 'npm'), c) : null;
}

/** §42 U11: the fallback folder a new session looks in after PATH: POSIX ${ORBIT_HOME or <homedir>/.orbit}/npm/bin; win32 <APPDATA>\npm. */
export function sessionFallback(o = {}) {
  const c = ctx(o);
  if (c.win) return fallbackLayout(c)?.binDir ?? '%APPDATA%\\npm';
  return c.path.join(c.env.ORBIT_HOME || c.path.join(c.homedir(), '.orbit'), 'npm', 'bin');
}

/**
 * §42 U11: `orbit --version --check-deps` of an installed orbit (setup.js' probe, moved): POSIX runs `file` (the shim); win32 runs
 * node + `file` (an orbit.js, W6b), never a .cmd shim. → { version, ok, out (one line, at most 300 characters), last (the output's
 * last non-empty line) }.
 */
export function probeOrbit(file, timeoutMs = 30_000, o = {}) {
  const c = ctx(o);
  const opts = { encoding: 'utf8', timeout: timeoutMs, stdio: ['ignore', 'pipe', 'pipe'] };
  const r = c.win ? runOrbit(file, ['--version', '--check-deps'], opts, c) : c.run(file, ['--version', '--check-deps'], opts);
  const version = splitLines((r.stdout ?? '').trim())[0] ?? '';
  const out = `${(r.stdout ?? '').trim()} ${(r.stderr ?? '').trim()}`.trim().replace(/\s+/g, ' ').slice(0, 300);
  const last = splitLines(`${r.stdout ?? ''}\n${r.stderr ?? ''}`).map((l) => l.trim()).filter(Boolean).pop() ?? `exit ${r.status ?? r.error?.code}`;
  return { version, ok: r.status === 0 && /^\d+\.\d+\.\d+/.test(version), out: out || `exit ${r.status ?? r.error?.code}`, last };
}

// ── §42 U13–U16 (v0.13.6): the Claude app on Windows keeps its own copy of %APPDATA% ──

/** U13: a Claude app package family's folder name (the Store's and Anthropic's installer's). */
const APP_FAMILY = /^(AnthropicPBC\.)?Claude_[a-z0-9]{13}$/i;
/** U13: the two known families, used when the Packages folder can't be listed. */
export const KNOWN_FAMILIES = Object.freeze(['Claude_pzs8sxrjxfjjc', 'AnthropicPBC.Claude_fnn82j28hfe8t']);
/** An env value whose key is matched without case (win32), or ''. */
const envAny = (c, name) => { const k = Object.keys(c.env).find((x) => x.toUpperCase() === name); return (k && c.env[k]) || ''; };
/** U13: <packages>\<family>\LocalCache\Roaming\npm, the app's own copy of %APPDATA%\npm for that family. */
export const appNpm = (packages, family, o = {}) => ctx(o).path.join(packages, family, 'LocalCache', 'Roaming', 'npm');

/**
 * U13: the Claude app's package families under <LOCALAPPDATA>\Packages and the CLI copies in them: → { packages, families,
 * copies: [{ family, npm, version }] }. A family is a folder whose name matches APP_FAMILY (the two known names when the listing
 * throws); a copy is a family whose layout(npm).pkgDir is a folder, its version that package.json's (null when it can't be read as
 * @airportels/orbit-cli at x.y.z). win32 only (elsewhere, or with no LOCALAPPDATA, all empty). Never realpath, never throws.
 */
export function appCopies(o = {}) {
  const none = { packages: null, families: [], copies: [] };
  try {
    const c = ctx(o);
    const local = c.win ? envAny(c, 'LOCALAPPDATA') : '';
    if (!local) return none;
    const packages = c.path.join(local, 'Packages');
    let names;
    try { names = c.listDir(packages).map(String).filter((n) => APP_FAMILY.test(n)); } catch { names = [...KNOWN_FAMILIES]; }
    const families = names.filter((n) => c.isDir(c.path.join(packages, n)));
    const copies = [];
    for (const family of families) {
      const npm = appNpm(packages, family, c);
      const { pkgDir } = layout(npm, c);
      if (!c.isDir(pkgDir)) continue;
      let version = null;
      try {
        const pkg = JSON.parse(c.readFile(c.path.join(pkgDir, 'package.json')));
        if (pkg?.name === '@airportels/orbit-cli' && typeof pkg.version === 'string' && /^\d+\.\d+\.\d+$/.test(pkg.version)) version = pkg.version;
      } catch { /* unreadable: version null */ }
      copies.push({ family, npm, version });
    }
    return { packages, families, copies };
  } catch {
    return none;
  }
}

/**
 * U14: which side of the Claude app this process is on. It makes a folder under %APPDATA% (c.mkdtemp) and looks for it: under a
 * family's LocalCache\Roaming → { side: 'app', family } (the first); else under the real %APPDATA% → { side: 'outside' }; else, and on
 * any throw, { side: 'unknown' }. Every family is checked, with a copy or not. The folder is removed (its %APPDATA% path) in a finally.
 */
export function storeSide(families, o = {}) {
  const c = ctx(o);
  let made = null;
  try {
    const appData = envAny(c, 'APPDATA');
    const packages = c.path.join(envAny(c, 'LOCALAPPDATA'), 'Packages');
    if (!appData) return { side: 'unknown' };
    made = c.mkdtemp(c.path.join(appData, '.orbit-side-'));
    const name = c.path.basename(made);
    for (const family of families) if (c.isDir(c.path.join(packages, family, 'LocalCache', 'Roaming', name))) return { side: 'app', family };
    return c.isDir(c.path.join(appData, name)) ? { side: 'outside' } : { side: 'unknown' };
  } catch {
    return { side: 'unknown' };
  } finally {
    if (made) { try { c.rm(made, { recursive: true, force: true }); } catch { /* left behind: harmless */ } }
  }
}

/** U14: the side's words, printed whenever there is a Claude package folder. */
export const sideWords = (s) => (s.side === 'app' ? `Claude app: this ran inside it (${s.family})` : s.side === 'outside' ? 'Claude app: this ran outside it' : "Claude app: can't tell whether this ran inside it");

/** U16: the note for an app copy this run didn't update (version below the one installed, or null). */
export const appCopyNote = (copy) => (copy.version
  ? `the Claude app on Windows (from the Microsoft Store or Anthropic's installer) keeps its own copy of the CLI on this PC, Uplink ${copy.version}, in ${copy.npm}, which this command didn't update: if the Claude app still shows Uplink ${copy.version}, quit and reopen it, then run /orbit:orbit-update in its Code tab`
  : `the Claude app on Windows (from the Microsoft Store or Anthropic's installer) keeps its own copy of the CLI on this PC, of a version that can't be read, in ${copy.npm}, which this command didn't update: if the Claude app still shows an older Uplink, quit and reopen it, then run /orbit:orbit-update in its Code tab`);

/** W6c: what claude's arguments may be when it runs through cmd.exe. */
export const SAFE_ARG = /^[A-Za-z0-9@._-]+$/;

/**
 * W6c: { cmd, args, opts } that run claude with `args`, or { error }: `claude not found on PATH`, or an argument cmd.exe would
 * misread. A .exe (the native install) and POSIX's claude run by their full path; a .cmd (an npm install) runs as
 * cmd.exe /d /s /c ""<path>" <args>"" with windowsVerbatimArguments, so a path with a space works.
 */
export function claudeCommand(args, o = {}) {
  const c = ctx(o);
  const cl = findClaude(c);
  if (!cl) return { error: 'claude not found on PATH' };
  if (cl.kind !== 'cmd') return { cmd: cl.path, args, opts: {} };
  const bad = args.find((a) => !SAFE_ARG.test(a));
  if (bad !== undefined) return { error: `refused to pass "${bad}" to claude through cmd.exe` };
  return { cmd: cmdExe(c), args: ['/d', '/s', '/c', `""${cl.path}" ${args.join(' ')}"`], opts: { windowsVerbatimArguments: true } };
}

/** W6c: run claude. → spawnSync's result, or { status: null, error: { code: 'no_claude' | 'bad_arg', message } } without running. */
export function runClaude(args, opts = {}, o = {}) {
  const c = ctx(o);
  const cc = claudeCommand(args, c);
  if (cc.error) return { status: null, stdout: '', stderr: cc.error, error: { code: /not found/.test(cc.error) ? 'no_claude' : 'bad_arg', message: cc.error } };
  return c.run(cc.cmd, cc.args, { ...opts, ...cc.opts, shell: false });
}

const found = new Map(); // W6d: git and tar, found once per process (default context only)
/**
 * W6d: git's or tar's absolute path from PATH, never a bare name: on Windows a spawn looks in its working folder first, so a git.exe
 * an Orbiter's patch put in a repo's root would run otherwise. On win32 a .cmd or .bat git doesn't count (no_git). null: not found.
 */
export function toolPath(name, o = {}) {
  const c = ctx(o);
  const cache = !o || Object.keys(o).length === 0;
  if (cache && found.has(name)) return found.get(name);
  let p = which(name, c);
  if (p && c.win && /\.(cmd|bat)$/i.test(p)) p = null;
  // §39 N9 (amends W4): on win32, no git.exe on PATH → Git for Windows' known places, the first that's there
  if (!p && c.win && name === 'git') p = winGitCandidates(c).find((f) => c.exists(f)) ?? null;
  if (cache) found.set(name, p);
  return p;
}
/**
 * W6d (amended after the review of t-0097): git's absolute path from PATH, or the error no_git with W20's Git words. Never a bare
 * `git` or `git.exe`: on Windows a bare name is looked for in the spawn's working folder first. Every command that runs git calls
 * this (git.js, factory.js), so each fails the same way, not only setup's check.
 */
export function gitBin(o = {}) {
  const p = toolPath('git', o);
  if (!p) throw new OrbitError(gitWords(o), { code: 'no_git' });
  return p;
}
/** W6d: tar's absolute path from PATH, or the extract step's own error (no_tar). Never a bare `tar` or `tar.exe`. */
export function tarBin(o = {}) {
  const p = toolPath('tar', o);
  if (!p) throw new OrbitError("tar isn't on PATH, so the result can't be extracted: install tar (it comes with Windows 10 and 11, and with macOS), then run the command again", { code: 'no_tar' });
  return p;
}

/** W21: does this platform have POSIX file modes? On win32 fileMode() is null, and the words drop "(mode …)". */
export const hasFileModes = (o = {}) => !ctx(o).win;

/** W10, W12: is `prefix` under %VOLTA_HOME% (win32's node_manager)? */
export function underVolta(prefix, o = {}) {
  const c = ctx(o);
  if (!c.win) return false;
  const key = Object.keys(c.env).find((k) => k.toUpperCase() === 'VOLTA_HOME');
  const volta = key && c.env[key];
  if (!volta) return false;
  const rel = win32.relative(win32.resolve(volta).toLowerCase(), win32.resolve(prefix).toLowerCase());
  return rel === '' || (!rel.startsWith('..') && !win32.isAbsolute(rel));
}

// ── W20: the words, by platform. The darwin words are 0.13.0's, unchanged. ──

// §38 X2, X12 (0.13.2): the Command Line Tools sentence (darwin git), and "quit and reopen the Claude app (or your terminal)" (win32).
export const DARWIN_NODE_WORDS = 'Install Node.js 22 or newer: download the macOS installer from https://nodejs.org and open it (or, if you use Homebrew, `brew install node`). Then start a new Claude Code session and run /orbit:orbit-setup again.';
export const DARWIN_GIT_WORDS = 'Install git: run `xcode-select --install` in Terminal, or type `git` there and macOS offers to install it. If a window offers to install the command line developer tools, click Install, then run /orbit:orbit-setup again.';
export const WIN_NODE_WORDS = 'Install Node.js 22 or newer: download the Windows Installer (.msi) from https://nodejs.org and run it, keeping its default options (or, in PowerShell, `winget install OpenJS.NodeJS.LTS`). Then quit and reopen the Claude app (or your terminal), start a new Claude Code session and run /orbit:orbit-setup again.';
export const WIN_GIT_WORDS = 'Install Git for Windows from https://git-scm.com/downloads/win, keeping its recommended PATH option (or, in PowerShell, `winget install --id Git.Git -e --source winget`). Then quit and reopen the Claude app (or your terminal), start a new Claude Code session and run /orbit:orbit-setup again.';

export const nodeWords = (o = {}) => (ctx(o).win ? WIN_NODE_WORDS : DARWIN_NODE_WORDS);
export const gitWords = (o = {}) => (ctx(o).win ? WIN_GIT_WORDS : DARWIN_GIT_WORDS);

/** W20: win32's global_not_writable. */
export const globalNotWritableWords = (prefix) => `npm's global folder ${prefix} can't be written without admin rights. Install Node.js with the Windows Installer (.msi) from https://nodejs.org, which keeps it in your user folder (%APPDATA%\\npm), then run /orbit:orbit-setup again.`;

/** W13: win32's not_on_path fix, exactly. */
export const winNotOnPathFix = (prefix) => `npm's global folder ${prefix} isn't on your PATH. Press Win+R and run \`rundll32 sysdm.cpl,EditEnvironmentVariables\`. Under your user variables select Path, click Edit, then New, paste ${prefix} (skip this if it's already listed), and click OK twice. Then close every terminal window and Claude Code, open a new terminal and run /orbit:orbit-setup again.`;

/** W13: win32's shadowed fix: another Orbit install (its folder holds node_modules\@airportels\orbit-cli), or another program. */
export function winShadowedFix(file, prefix, o = {}) {
  const c = ctx(o);
  const dir = win32.dirname(file);
  const orbitHere = c.isDir(win32.join(dir, 'node_modules', '@airportels', 'orbit-cli'));
  return orbitHere
    ? `another Orbit install comes first on your PATH (${file}): run \`npm.cmd uninstall -g --prefix "${dir}" @airportels/orbit-cli\`, then run /orbit:orbit-setup again.`
    : `another program named orbit comes first on your PATH (${file}). It isn't Orbit, so don't delete it: move ${prefix} above its folder in your Path (as above), or ask whoever installed it.`;
}

/** W20: orbit watch's keep-awake line. darwin: 0.13.0's; win32: the Settings path; elsewhere 0.13.0's generic line. */
export function keepAwakeWords(o = {}) {
  const c = ctx(o);
  if (c.platform === 'darwin') return 'Keep this Mac awake while watching: on power with the lid open, or run `caffeinate -i` (S8 run 2: a sleeping Mac cannot run the turn).';
  if (c.win) return 'Keep this computer awake while watching: plugged in, with Sleep set to Never in Settings > System > Power.';
  return 'Keep this machine awake while watching.';
}

/**
 * W20: a path as words. POSIX keeps 0.13.0's `~/…` for a path in the home folder; win32 prints the real path, never `~/`.
 * `home` is the home folder, `p` the path.
 */
export function shownPath(p, home, o = {}) {
  const c = ctx(o);
  if (c.win || !home) return p;
  return p === home ? '~' : p.startsWith(`${home}/`) ? `~/${p.slice(home.length + 1)}` : p;
}

/** §57.4 (t-0777): a word Git Bash and PowerShell both read as one plain word, unquoted: no space, quote, `$`, backtick or other shell sign. */
const PLAIN_WORD = /^[A-Za-z0-9_./:@+\-]+$/;
/** A word both shells read inside double quotes as it is (no `"`, `$`, backtick or `%`), else null. */
const quotedWord = (w) => (/["$`%\r\n]/.test(w) ? null : PLAIN_WORD.test(w) ? w : `"${w}"`);
/** A Windows path written with forward slashes (Claude Code's status-line documentation: Git Bash eats unquoted backslashes). */
export const forwardSlashes = (p) => String(p).replace(/\\/g, '/');

/**
 * §57.4 (v0.19.0; t-0777 for Windows): the command Claude Code runs as the person's status line, Orbit's `statusline`.
 * - POSIX (Claude Code runs it with /bin/sh): the installed orbit (`binDir`/orbit when setup's cli step named its folder, else
 *   sessionOrbit's file) in single quotes.
 * - win32: Claude Code runs it through Git Bash when that is installed, else PowerShell (never cmd.exe), so the form is one both run:
 *   forward slashes, and a first word without quotes (PowerShell reads a line that starts with a quoted string as an expression). The
 *   installed orbit runs as node and its orbit.js (W6b): `node <orbit.js> statusline` when a node is on PATH (the plugin's own hook
 *   line, `node "…/session-start.mjs"`, relies on the same); this node's own path as the first word when no node is on PATH and that
 *   path is a plain word; orbit.js in double quotes when it has a space. When neither can be written so (node off PATH at a path with
 *   a space, such as C:/Program Files/nodejs, or a path with a `$`, a quote or a `%`), `orbit.cmd statusline` (WIN_FALLBACK): npm's
 *   orbit.cmd shim, which Git Bash and PowerShell both run (PowerShell's default policy refuses orbit.ps1).
 * - No installed orbit found: `orbit statusline` (PATH's) on POSIX, WIN_FALLBACK on win32. → the command string.
 */
/**
 * §57.4 (t-0804): the win32 fallback names npm's orbit.cmd: Git Bash runs a .cmd, and Windows PowerShell's default execution policy
 * (Restricted on a client) refuses the orbit.ps1 shim a bare `orbit` would find first.
 */
export const WIN_FALLBACK = 'orbit.cmd statusline';
export function statuslineCommand({ binDir } = {}, o = {}) {
  const c = ctx(o);
  if (c.win) {
    const js = binDir ? layout(binDir, c).orbitJs : sessionOrbit(c)?.file;
    if (!js || !/\.js$/i.test(js)) return WIN_FALLBACK;
    const jsWord = quotedWord(forwardSlashes(js));
    const nodeOnPath = which('node', c);
    const nodeWord = nodeOnPath ? 'node' : PLAIN_WORD.test(forwardSlashes(c.execPath)) ? forwardSlashes(c.execPath) : null;
    if (!jsWord || !nodeWord) return WIN_FALLBACK;
    return `${nodeWord} ${jsWord} statusline`;
  }
  const file = binDir ? c.path.join(binDir, 'orbit') : sessionOrbit(c)?.file;
  if (!file) return 'orbit statusline';
  return `'${file.replace(/'/g, "'\\''")}' statusline`;
}

/**
 * §57.4 (t-0804): the file an Orbit status-line command names, as statuslineCommand writes them: `'<orbit>' statusline` (POSIX),
 * `<node> <orbit.js> statusline` or `<node> "<orbit.js>" statusline` (win32), or an unquoted absolute path. → the path, or null when
 * it names none (`orbit statusline`, `orbit.cmd statusline`: PATH's) or isn't one of these. Pure.
 */
export function commandTarget(cmd) {
  if (typeof cmd !== 'string') return null;
  let m = /^'((?:[^']|'\\'')*)'\s+statusline\s*$/.exec(cmd);
  if (m) return m[1].replace(/'\\''/g, "'");
  m = /^\S+\s+(?:"([^"]+\.js)"|(\S+\.js))\s+statusline\s*$/i.exec(cmd);
  if (m) return m[1] ?? m[2];
  m = /^((?:\/|[A-Za-z]:[\\/])\S+)\s+statusline\s*$/.exec(cmd);
  return m ? m[1] : null;
}

/**
 * §57.4 (t-0811): the node an Orbit status-line command names as its first word (`<node> <orbit.js> statusline`, win32), when that is
 * a path (`C:/nodejs/node.exe`, `/usr/bin/node`). → the path, or null: a bare `node` (PATH's) is never one. Pure.
 */
export function commandNode(cmd) {
  if (typeof cmd !== 'string') return null;
  const m = /^(\S+)\s+(?:"[^"]+\.js"|\S+\.js)\s+statusline\s*$/i.exec(cmd);
  return m && /^(?:\/|[A-Za-z]:[\\/])/.test(m[1]) ? m[1] : null;
}

/**
 * §57.4 (t-0804, t-0811): is an Orbit status-line command gone: the file it names (commandTarget), or the node it names as its first
 * word (commandNode), no longer a file? A command that names neither (PATH's orbit, a bare `node`) never is. File checks only.
 */
export function commandFileGone(cmd, o = {}) {
  const c = ctx(o);
  return [commandTarget(cmd), commandNode(cmd)].some((f) => !!f && !c.isFile(f));
}

/** Claude Code's names for a Git Bash it accepts in CLAUDE_CODE_GIT_BASH_PATH. */
const GIT_BASH_NAMES = new Set(['bash.exe', 'sh.exe', 'bash', 'sh']);
/**
 * §57.4 (t-0777; t-0804 for scoop): Git Bash's bash.exe on Windows, found as Claude Code's documentation says: CLAUDE_CODE_GIT_BASH_PATH
 * when it names an existing bash.exe, sh.exe, bash or sh (else it is ignored, "as if it were unset"); then, as its auto-detection
 * (which the documentation doesn't describe) can be mirrored without a slow call, Git for Windows' own bin\bash.exe beside the git.exe
 * on PATH (…\Git\cmd, …\Git\bin or …\Git\mingw64\bin), then %ProgramFiles%\Git\bin\bash.exe,
 * %LOCALAPPDATA%\Programs\Git\bin\bash.exe and scoop's %USERPROFILE%\scoop\apps\git\current\bin\bash.exe. Only file checks: the
 * status line runs on every refresh. → { file, how } (how: "CLAUDE_CODE_GIT_BASH_PATH", "beside git on PATH", "Program Files",
 * "LOCALAPPDATA", "scoop"), or null (not win32 too).
 */
export function gitBashFound(o = {}) {
  const c = ctx(o);
  if (!c.win) return null;
  const set = envOf(c.env, 'CLAUDE_CODE_GIT_BASH_PATH');
  if (set && GIT_BASH_NAMES.has(win32.basename(set).toLowerCase()) && c.isFile(set)) return { file: set, how: 'CLAUDE_CODE_GIT_BASH_PATH' };
  const roots = [];
  const git = which('git', c);
  if (git && /\.exe$/i.test(git)) {
    const dir = win32.dirname(git);
    const up = win32.basename(dir).toLowerCase();
    if (up === 'cmd' || up === 'bin') roots.push({ root: win32.dirname(dir), how: 'beside git on PATH' });
    if (up === 'bin' && win32.basename(win32.dirname(dir)).toLowerCase() === 'mingw64') roots.push({ root: win32.dirname(win32.dirname(dir)), how: 'beside git on PATH' });
  }
  const pf = programFilesOf(c.env);
  if (pf) roots.push({ root: win32.join(pf, 'Git'), how: 'Program Files' });
  if (envOf(c.env, 'LOCALAPPDATA')) roots.push({ root: win32.join(envOf(c.env, 'LOCALAPPDATA'), 'Programs', 'Git'), how: 'LOCALAPPDATA' });
  if (envOf(c.env, 'USERPROFILE')) roots.push({ root: win32.join(envOf(c.env, 'USERPROFILE'), 'scoop', 'apps', 'git', 'current'), how: 'scoop' });
  for (const { root, how } of roots) {
    const bash = win32.join(root, 'bin', 'bash.exe');
    if (c.isFile(bash)) return { file: bash, how };
  }
  return null;
}
/** gitBashFound's file, or null. */
export function gitBash(o = {}) {
  return gitBashFound(o)?.file ?? null;
}

/**
 * §57.4 (t-0777): how a command line the person wrote (their own status line, kept by Orbit) runs: through the shell Claude Code itself
 * would use, never Node's `shell` option (W6). POSIX: `/bin/sh -c <line>`. win32: Git Bash's `bash.exe -c <line>` when gitBash()
 * finds it, else Windows PowerShell (by its absolute path, N9) `-NoProfile -Command <line>`; never cmd.exe. → { file, args, shell, how }
 * (how: where the shell was found, for `orbit statusline status`).
 */
export function keptShell(line, o = {}) {
  const c = ctx(o);
  if (!c.win) return { file: '/bin/sh', args: ['-c', line], shell: 'sh', how: '/bin/sh' };
  const bash = gitBashFound(o);
  if (bash) return { file: bash.file, args: ['-c', line], shell: 'git-bash', how: bash.how };
  return { file: powershellExe(o), args: ['-NoProfile', '-Command', line], shell: 'powershell', how: 'no Git Bash found' };
}

/**
 * §57.4 (t-0777): end a process and its children, at once and synchronously (it runs from an exit handler). POSIX: the process group
 * (the child was spawned detached, so it leads one), SIGKILL. win32: taskkill /T /F by its absolute path (%SystemRoot%\System32).
 * Never throws.
 */
export function killTree(pid, o = {}) {
  const c = ctx(o);
  if (!Number.isInteger(pid) || pid <= 0) return;
  try {
    if (c.win) {
      const root = envOf(c.env, 'SYSTEMROOT') || 'C:\\Windows';
      c.run(win32.join(root, 'System32', 'taskkill.exe'), ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 2000 });
      return;
    }
    const kill = o.kill ?? process.kill;
    try { kill(-pid, 'SIGKILL'); } catch { kill(pid, 'SIGKILL'); }
  } catch { /* gone */ }
}
