// orbit setup [--station <s>] [--account <label>] [--config <file>] [--json]   (CONTRACT §35.2, v0.13.0, M31; the owner's go V65)
// Brings this device to a working ground seat, in six steps, each `done`, `already` or `failed` (the steps after a failure are
// `skipped`): check (Node 22+, git, npm), cli (the CLI installed as a copy, never a link), config (~/.orbit/config.json), signin (kept
// only when it really works), seat (kept only when it really works), status (orbit status' check). Steps 3 to 6 run in this process,
// with the CLI's own modules: nothing after step 2 runs `orbit` through PATH. Running it again is safe, and it is the repair path: a
// half-done sign-in, missing station ids, a missing config or a broken install are put right; a dead or foreign seat is named, never
// replaced (the fix is the deliberate `orbit seat add --ground --force`, which setup never runs).
// Output: one line per step, then the status block and "Start a new Claude Code session to load Orbit."; with --json, stdout carries
// exactly one JSON object, { steps: [{ step, result, note }], seatId, handle, stationId, failed?: { step, code, fix }, status? }, on
// exit 0 and on exit 1, and the sign-in URL and progress go to stderr. It never prints a seat key, a token or an email address.
// Exit: 0 when every step is done or already; 1 when a step fails; 2 for bad usage.
// §42 U10, U11 (v0.13.6): `orbit setup --cli-only [--json]` (what /orbit:orbit-update runs, through the plugin's launcher) brings only
// this CLI to this copy's version: check, cli, then verify (the orbit a new session runs, platform.sessionOrbit, answers this
// version and loads its dependencies). No other step, no status block and no LAST_LINE; it stops with "Update stopped at <step>"
// or ends "Orbit's CLI is now Uplink <v>"; every fix ends "run /orbit:orbit-update again" (cliOnlyFix).
// Step 2 (V69, M31 call 16): when Node's global folder can't be written without admin rights, the CLI goes in the person's own folder,
// $ORBIT_HOME/npm (by default ~/.orbit/npm), and one PATH line goes in the shell's startup file (~/.zshenv; for bash, ~/.bashrc and
// the login file bash reads), named in the step's note. Never `sudo`, never `npm config set`. In Node's global folder, another
// `orbit` that PATH finds first fails `shadowed`, and the next run doesn't install again (M31 call 17).
// §37 (v0.13.1, Windows devices): everything that differs by platform comes from ../platform.js. On win32 (W9–W13) the CLI goes in
// npm's global folder only (no own folder, no PATH line, never a PATH change: W13's words say how), npm runs as node + npm-cli.js,
// an installed orbit as node + its orbit.js, writability is a real create and remove, and the words are Windows' (W20). POSIX is
// unchanged (W3).
// §57.4 (v0.19.0): a seventh step, `statusline`, after the seat step (and a fourth on --cli-only, after verify): Orbit becomes
// Claude Code's status-line command in the person's user settings (statusline-settings.js), keeping a status line already there.
// Only on a computer whose seat is a ground seat (otherwise `skipped`, with one line why). `--no-statusline` skips it this once;
// `orbit statusline off` is remembered, and the step then leaves it off (`skipped`). A file it can't use is left untouched: the step
// is `skipped` with why, and setup goes on. It never fails. Its note says what changed and how to turn it off; after a change the
// plugin's start hook says it once in the next session (statusline.json's notice).
// t-2463 (R21, Uplink 0.21.16): an `autoupdate` step after statusline (on a full setup and on --cli-only): Claude Code's auto-update
// for the Orbit marketplace, on in this Claude config folder's user settings (extraKnownMarketplaces.<marketplace>.autoUpdate, the
// documented setting: the block before the step below), kept off when the person turned it off; then the other Claude Code profile folders beside it
// whose Orbit plugin is missing or older, listed with the one command for each (nothing is installed into them). It never fails.
// Tests only (left out of the help): --emulator-user <local-part | address> signs in with the Auth emulator, and ORBIT_SETUP_NPM_CMD
// replaces the npm pack and npm install pair (update.js installCli): no test ever runs the real global install.
import { accessSync, appendFileSync, chmodSync, constants, copyFileSync, existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { ensureHome, orbitHome, paths, readConfig, readPerson, readPersonRaw, readSeat, restorePersonRaw, writePerson, isGroundSeat } from '../store.js';
import { setupStep, STATUSLINE_OFF_HINT } from '../statusline-step.js';
import { editSettings, BUSY_WHY, REFORMAT_WORDS } from '../statusline-settings.js';
export { STATUSLINE_OFF_HINT };
import { getIdToken, UNREACHABLE_WORDS } from '../auth.js';
import { personClient, mcCall } from '../mc.js';
import { OrbitError, McError } from '../errors.js';
import { UPLINK_VERSION, CLI_ROOT, compareVersions } from '../version.js';
import { installCli, cloneDirs, ownPrefix, insideDir, CLI_STEP_MS } from './update.js';
import { signInAndRegister, refusalWords } from './login.js';
import { enrolWithToken } from './seat.js';
import { collectStatus, formatBlock } from './status.js';
import * as platform from '../platform.js';

export const STEPS = Object.freeze(['check', 'cli', 'config', 'signin', 'seat', 'statusline', 'autoupdate', 'status']);
/** §42 U10: --cli-only's steps; §57.4: statusline after verify; t-2463: autoupdate last. */
export const CLI_ONLY_STEPS = Object.freeze(['check', 'cli', 'verify', 'statusline', 'autoupdate']);
const USAGE = 'orbit setup [--station <s>] [--account <label>] [--config <file>] [--no-statusline] [--json] | orbit setup --cli-only [--no-statusline] [--json]';
const OPTIONS = ['station', 'account', 'config', 'json', 'emulator-user', 'cli-only', 'statusline'];
/** §35.2 step 2: the install's own budget (§42 U20: it lives in update.js now). */
export { CLI_STEP_MS };
export const LAST_LINE = 'Start a new Claude Code session to load Orbit.';
/** §35.2 step 4: not_invited's words in setup (34.3's others are login's). */
export const SETUP_NOT_INVITED = 'Orbit is invite only: ask an admin to invite your Google account, then run /orbit:orbit-setup (or orbit setup) again';
/** V69: the PATH line's comment, the mark of the one line setup adds to a shell's startup file. */
export const PATH_LINE_MARK = '# added by orbit setup';
const SEAT_FIX = 'orbit seat add --ground --force';
/** What a config must carry (§35.2 step 3; §36.1's web config): mcUrl and the four firebase fields. */
export const CONFIG_FIELDS = Object.freeze(['mcUrl', 'firebase.apiKey', 'firebase.authDomain', 'firebase.projectId', 'firebase.databaseURL']);

/** A step that failed: its code (for --json's failed) and the fix the person reads. */
class StepFailed extends Error {
  constructor(code, fix) { super(fix); this.code = code; this.fix = fix; }
}
const fail = (code, fix) => { throw new StepFailed(code, fix); };

/** An executable named `cmd` on PATH (no shell), or null: platform.js which (W4). `pathVar` replaces PATH (POSIX callers). */
export function which(cmd, pathVar) {
  return platform.which(cmd, pathVar === undefined ? {} : { env: { ...process.env, PATH: pathVar } });
}

/** The first missing field of 35.2 step 3's config (a dotted name), or null when it has them all. */
export function missingField(cfg) {
  for (const f of CONFIG_FIELDS) {
    const v = f.split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), cfg);
    if (typeof v !== 'string' || !v.trim()) return f;
  }
  return null;
}

/** Can npm write under `prefix`? It, or the nearest folder above it that exists, must be a writable directory. */
export function writableDir(prefix) {
  let p = prefix;
  for (;;) {
    if (existsSync(p)) {
      try { if (!statSync(p).isDirectory()) return false; accessSync(p, constants.W_OK); } catch { return false; }
      for (const sub of ['lib', join('lib', 'node_modules'), 'bin']) { // a folder npm writes into, when it is already there
        const d = join(p, sub);
        if (p === prefix && existsSync(d)) { try { accessSync(d, constants.W_OK); } catch { return false; } }
      }
      return true;
    }
    const up = dirname(p);
    if (up === p) return false;
    p = up;
  }
}

// ── the six steps: each → { result: 'done' | 'already', note }, or throws StepFailed ──

/** §35.2 step 1's words (V67, §35.8), exactly: the nodejs.org installer first (no Terminal needed), Homebrew second. */
export const NODE_WORDS = platform.DARWIN_NODE_WORDS;
export const GIT_WORDS = platform.DARWIN_GIT_WORDS;

/**
 * Step 1: Node 22+, git and npm (W4: on win32 by PATHEXT; a .cmd git is no_git; npm is node's own npm-cli.js, W6a), and whether
 * claude is there. The words are the platform's (W20). `o` is platform.js's context.
 */
export function check(args = {}, _ctx = {}, o = {}) {
  const c = platform.ctx(o);
  const node = o.nodeVersion ?? process.versions.node;
  if (Number(node.split('.')[0]) < 22) fail('node_too_old', platform.nodeWords(c)); // Node, or npm which comes with it: the same words
  if (!platform.toolPath('git', o)) fail('no_git', platform.gitWords(c));
  if (c.win ? !platform.npmCliJs(c) : !platform.which('npm', c)) fail('no_npm', platform.nodeWords(c));
  const claude = platform.findClaude(c);
  return { result: 'done', note: `Node ${node}, git and npm${claude ? ', and claude' : '; claude is not on PATH (orbit update needs it later)'}` };
}

/** Is `p` the same file as `q` (by their real paths)? (POSIX; win32 compares installs with platform.sameInstall, W5.) */
function sameFile(p, q) {
  try { return realpathSync(p) === realpathSync(q); } catch { return false; }
}
const isExecutable = (p) => { try { if (!statSync(p).isFile()) return false; accessSync(p, constants.X_OK); return true; } catch { return false; } };

/**
 * V69: the one line that puts the person's own folder's bin on PATH. With ORBIT_HOME unset it says `$HOME/.orbit/npm/bin`, for the
 * shell to expand; with ORBIT_HOME set, that folder's absolute path written out (the shell that reads the line may not have
 * ORBIT_HOME), inside the double quotes with `\`, `"`, `$` and `` ` `` escaped.
 */
export function pathLine(env = process.env) {
  const bin = env.ORBIT_HOME ? join(ownPrefix(env), 'bin').replace(/[\\"$`]/g, '\\$&') : '$HOME/.orbit/npm/bin';
  return `export PATH="${bin}:$PATH"  ${PATH_LINE_MARK}`;
}

/** M31 call 17: login bash reads the first of these that exists, and only that one. */
export const BASH_LOGIN_FILES = Object.freeze(['.bash_profile', '.bash_login', '.profile']);

/**
 * V69: the shell's startup files the line goes in, by $SHELL (else the account's login shell): zsh's ~/.zshenv; for bash (M31 call
 * 17), the login file bash actually reads (the first of BASH_LOGIN_FILES in `home` that exists, else ~/.bash_profile, which appending
 * creates) and ~/.bashrc. Creating ~/.bash_profile beside an existing ~/.profile would stop login bash reading ~/.profile.
 */
export function shellFiles(env = process.env, home = homedir()) {
  let shell = env.SHELL;
  if (!shell) { try { shell = userInfo().shell; } catch { shell = ''; } }
  const name = basename(shell || '');
  const login = () => BASH_LOGIN_FILES.find((f) => existsSync(join(home, f))) ?? BASH_LOGIN_FILES[0];
  const files = name === 'zsh' ? ['.zshenv'] : name === 'bash' ? [login(), '.bashrc'] : [];
  return { shell: name, files: files.map((f) => join(home, f)) };
}

/**
 * V69: make the person's own folder reachable: add pathLine() to each of the shell's startup files that has no line equal to it
 * (whitespace at either end ignored), so running setup again adds nothing. → { added, note }: `added` when a file changed; the note
 * names the file(s). For another shell, or a file that can't be written, no file changes and the note gives the line to add.
 */
function ensurePathLine() {
  const line = pathLine();
  const { shell, files } = shellFiles();
  const tilde = (f) => `~/${basename(f)}`;
  if (!files.length) return { added: false, note: `your shell (${shell || 'unknown'}) isn't zsh or bash, so no file was changed: add this line to its startup file: ${line}` };
  const added = [], had = [], failed = [];
  for (const f of files) {
    let text = '';
    try {
      if (existsSync(f)) text = readFileSync(f, 'utf8');
      if (text.split('\n').some((l) => l.trim() === line)) { had.push(f); continue; }
      appendFileSync(f, `${text && !text.endsWith('\n') ? '\n' : ''}${line}\n`);
      added.push(f);
    } catch (e) {
      failed.push(`${tilde(f)} (${e.code ?? e.message})`);
    }
  }
  const parts = [];
  if (added.length) parts.push(`added its PATH line to ${added.map(tilde).join(' and ')}`);
  if (had.length) parts.push(`its PATH line is in ${had.map(tilde).join(' and ')}`);
  if (failed.length) parts.push(`couldn't write ${failed.join(' or ')}: add this line to it yourself: ${line}`);
  return { added: added.length > 0, note: parts.join('; ') };
}

/** M31 call 17: the fix when PATH's `orbit` (`path`) isn't the copy in Node's global folder (`bin`): name it, and how to remove it. */
export function shadowedFix(path, bin) {
  const q = `'${path.replace(/'/g, "'\\''")}'`;
  return `another orbit comes first on your PATH: ${path}, ahead of the copy setup installed (${bin}). Remove it in Terminal with rm ${q} (sudo rm ${q} when its folder needs admin rights, as /usr/local/bin can), then run setup again`;
}

/**
 * Node's global folder only (§35.2 step 2): PATH must find `orbit` (else not_on_path), and it must be `bin`, the copy in that folder,
 * by real path (else `shadowed`, M31 call 17).
 */
function globalOnPath(bin, prefix) {
  const onPath = which('orbit');
  if (!onPath) fail('not_on_path', `add ${join(prefix, 'bin')} to your PATH`);
  if (!sameFile(onPath, bin)) fail('shadowed', shadowedFix(onPath, bin));
}

/**
 * Step 2 (§35.2, V69, M31 call 17). "Already", in this order: PATH's `orbit`; the copy in the person's own folder; the copy in Node's
 * global folder by its full path, `<npm prefix -g>/bin/orbit`: the first at this version, or newer, that passes --check-deps. A newer
 * one is kept. Otherwise it installs: into Node's global folder when `npm prefix -g` (and its lib, lib/node_modules and bin) can be
 * written, else into the person's own folder with --prefix, then checks the installed copy by its full path. The person's folder
 * gets the PATH line (ensurePathLine). Node's global folder must be what PATH finds (globalOnPath): a copy there that PATH doesn't
 * find, or finds behind another orbit, fails not_on_path or `shadowed` on every run until that's fixed, and is never installed again.
 */
export function cli(args = {}, ctx = {}, o = {}) {
  if (platform.isWindows(o)) return cliWin(o, ctx);
  const own = ownPrefix();
  const ownBin = join(own, 'bin', 'orbit');
  const found = which('orbit');
  let prefix; // `npm prefix -g`, asked once, when needed
  const globalPrefix = () => {
    if (prefix !== undefined) return prefix;
    prefix = npmPrefix();
    return prefix;
  };
  const seen = (p) => [found, ownBin].some((x) => x && (x === p || sameFile(x, p))); // the same file as an earlier candidate
  const candidates = [
    () => found && { bin: found, where: insideDir(own, found) ? 'own' : 'path' },
    () => isExecutable(ownBin) && !(found && sameFile(found, ownBin)) && { bin: ownBin, where: 'own' },
    () => { const g = join(globalPrefix(), 'bin', 'orbit'); return isExecutable(g) && !seen(g) && { bin: g, where: 'global' }; },
  ];
  for (const next of candidates) {
    const c = next();
    if (!c) continue;
    const p = platform.probeOrbit(c.bin);
    const cmp = p.ok ? compareVersions(p.version, UPLINK_VERSION) : -1;
    if (cmp < 0) continue;
    if (c.where === 'global') globalOnPath(c.bin, prefix); // PATH doesn't find it, or finds another orbit first: it fails, nothing installed
    ctx.cliBin = dirname(c.bin); // §42 U11: the kept copy's bin folder, for verify's words
    const where = c.where === 'own' ? `in ${own}` : 'on PATH';
    const note = cmp > 0 ? `orbit ${p.version} ${where} is newer than this copy (${UPLINK_VERSION}): kept` : `orbit ${p.version} ${where} works`;
    if (c.where === 'path') return { result: 'already', note };
    const line = ensurePathLine();
    return { result: line.added ? 'done' : 'already', note: `${note}; ${line.note}` };
  }
  globalPrefix();
  const toGlobal = writableDir(prefix);
  if (!toGlobal) ensureHome(); // ~/.orbit at 0700 before npm makes ~/.orbit/npm in it
  const target = toGlobal ? prefix : own;
  const r = installCli(realpathSync(CLI_ROOT), CLI_STEP_MS, toGlobal ? {} : { prefix: own });
  if (!r.ok) fail('install_failed', `installing the CLI failed (${platform.splitLines(r.out).filter(Boolean).pop() ?? `exit ${r.status}`}): run setup again`);
  const bin = join(target, 'bin', 'orbit');
  ctx.cliBin = dirname(bin); // §42 U11: the installed copy's bin folder, for verify's words
  const p = platform.probeOrbit(bin);
  if (!p.ok || p.version !== UPLINK_VERSION) fail('bad_install', `the installed orbit (${bin}) isn't this copy (${UPLINK_VERSION}) or can't load its dependencies: ${p.out}`);
  if (toGlobal) {
    globalOnPath(bin, prefix);
    return { result: 'done', note: `installed orbit ${UPLINK_VERSION} under ${prefix} (a copy)` };
  }
  return { result: 'done', note: `installed orbit ${UPLINK_VERSION} in ${own} (a copy: Node's global folder ${prefix} needs admin rights); ${ensurePathLine().note}` };
}

/** `npm prefix -g` (W6a: on win32 through node + npm-cli.js), its last line (W7). Fails npm_failed when it doesn't answer. */
function npmPrefix(o = {}) {
  const pre = platform.runNpm(['prefix', '-g'], { encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'] }, o);
  if (pre.error?.code === 'no_npm') fail('no_npm', platform.nodeWords(o));
  const prefix = platform.splitLines((pre.stdout ?? '').trim()).pop();
  if (pre.status !== 0 || !prefix) fail('npm_failed', `npm prefix -g didn't answer (${platform.splitLines((pre.stderr ?? '').trim()).pop() || `exit ${pre.status ?? pre.error?.code}`}): check npm, then run setup again`);
  return prefix;
}

/** §39 N9 (W12): setup found its orbit only on the registry's Path, which apps started from now on get. */
export const REGISTRY_PATH_NOTE = 'orbit is installed; apps started from now on find it (quit and reopen the Claude app)';

/**
 * Step 2 on win32 (§37.5, W9–W13). Candidates, in order: PATH's orbit (a W4 hit <dir>\orbit.cmd whose <dir>\node_modules\
 * @airportels\orbit-cli\bin\orbit.js exists: anything else isn't an Orbit install), then npm's global folder through layout()
 * (W8); each probed as node + its orbit.js (W6b). The first at this version or newer that passes --check-deps is kept. Otherwise it
 * installs into npm's global folder only (W10: no --prefix, no own folder, no PATH line): a prefix under %VOLTA_HOME% fails
 * node_manager (W12), one that can't be written (a real create and remove, W11) fails global_not_writable without calling npm.
 * After installing, orbit.js must print this version (else bad_install, naming it), and which('orbit') must be the install's shim
 * (W5): none is not_on_path, another is shadowed, with W13's words. Setup never changes PATH (W13). §39 N9 (amends W12): when
 * this process's PATH has no orbit, the registry's machine Path then user Path are searched the same way (an install's shim found
 * there is done or already, with REGISTRY_PATH_NOTE).
 */
function cliWin(o = {}, ctx = {}) {
  const c = platform.ctx(o);
  // §42 U13, U14: the Claude app's own copies of %APPDATA%\npm, and which side of the app this runs on (only with a package folder)
  const app = platform.appCopies(c);
  const side = app.families.length ? platform.storeSide(app.families, c) : null;
  const Fnpm = side?.side === 'app' ? platform.appNpm(app.packages, side.family, c) : null;
  const Fcopy = side?.side === 'app' ? app.copies.find((x) => x.family === side.family) : null;
  const appDataKey = Object.keys(c.env).find((k) => k.toUpperCase() === 'APPDATA');
  const appDataNpm = appDataKey && c.env[appDataKey] ? c.path.join(c.env[appDataKey], 'npm') : null;
  // U16, U14: a done or already note ends with a note for each older (or unreadable) app copy, from outside or an unknown side only,
  // then the side's words; a failed step gets none (fail throws before this)
  const tail = (note) => [note,
    ...(side && side.side !== 'app' ? app.copies.filter((x) => !x.version || compareVersions(x.version, UPLINK_VERSION) < 0).map(platform.appCopyNote) : []),
    ...(side ? [platform.sideWords(side)] : [])].join('; ');
  const found = platform.which('orbit', c);
  let prefix;
  const globalPrefix = () => (prefix ??= ctx.npmPrefix = npmPrefix(c)); // §42 U11: recorded for verify's winShadowedFix
  // → true when only the registry's Path finds it (§39 N9, amends W12): this process's PATH predates the install. Setup only reads.
  const onPath = (L) => {
    const hit = platform.which('orbit', c);
    if (hit) {
      if (!platform.sameInstall(hit, L.shim, c)) fail('shadowed', platform.winShadowedFix(hit, prefix, c));
      return false;
    }
    // No orbit on this process's PATH: the machine Path, then the user Path, as the registry has them now
    const reg = platform.registryPaths(c);
    const regHit = reg ? platform.whichIn('orbit', [reg.machine, reg.user].filter(Boolean).join(';'), c) : null;
    if (!regHit) fail('not_on_path', platform.winNotOnPathFix(prefix));
    if (!platform.sameInstall(regHit, L.shim, c)) fail('shadowed', platform.winShadowedFix(regHit, prefix, c));
    return true;
  };
  const candidates = [
    () => {
      if (!found || !/\.cmd$/i.test(found)) return null;
      const js = platform.layout(c.path.dirname(found), c).orbitJs;
      return c.isFile(js) && { js, where: 'path' };
    },
    () => {
      const L = platform.layout(globalPrefix(), c);
      if (!c.isFile(L.orbitJs)) return null;
      if (found && platform.sameInstall(found, L.shim, c)) return null; // the same install as the first candidate
      return { js: L.orbitJs, where: 'global', L };
    },
  ];
  for (const next of candidates) {
    const cand = next();
    if (!cand) continue;
    const p = platform.probeOrbit(cand.js, 30_000, c);
    const cmp = p.ok ? compareVersions(p.version, UPLINK_VERSION) : -1;
    if (cmp < 0) continue;
    // U15: inside the app, %APPDATA%\npm is a merged view: its orbit counts only when the app's own copy answers as well
    if (Fcopy && appDataNpm && cand.js.toLowerCase() === platform.layout(appDataNpm, c).orbitJs.toLowerCase()) {
      const own = platform.probeOrbit(platform.layout(Fnpm, c).orbitJs, 30_000, c);
      if (!(own.ok && compareVersions(own.version, UPLINK_VERSION) >= 0)) continue;
    }
    // PATH (or, N9, the registry's Path) doesn't find it, or finds another orbit first: it fails, nothing installed
    const viaRegistry = cand.where === 'global' && onPath(cand.L);
    ctx.cliBin = c.path.dirname(cand.where === 'global' ? cand.L.shim : found); // §42 U11
    const kept = cmp > 0 ? `orbit ${p.version} on PATH is newer than this copy (${UPLINK_VERSION}): kept` : `orbit ${p.version} on PATH works`;
    return { result: 'already', note: tail(viaRegistry ? `${kept}; ${REGISTRY_PATH_NOTE}` : kept) };
  }
  globalPrefix();
  let root = o.cliRoot;
  if (!root) { try { root = c.realpath(CLI_ROOT); } catch { root = CLI_ROOT; } }
  // U15: on the app's side, with npm's prefix at %APPDATA%\npm (no case, no realpath), the install goes to the app's own copy, F.npm
  if (Fnpm && appDataNpm && prefix.toLowerCase() === appDataNpm.toLowerCase()) {
    if (!c.isDir(Fnpm)) { try { c.mkdir(Fnpm); } catch { fail('global_not_writable', platform.globalNotWritableWords(Fnpm)); } } // the same words as W11's check below
    if (platform.underVolta(prefix, c)) fail('node_manager', `npm's global folder ${prefix} is Volta's, which a new terminal doesn't find. ${platform.nodeWords(c)}`);
    if (!platform.writable(Fnpm, c).ok) fail('global_not_writable', platform.globalNotWritableWords(Fnpm));
    const r = installCli(root, CLI_STEP_MS, { prefix: Fnpm }, o);
    if (!r.ok) fail('install_failed', `installing the CLI failed (${platform.splitLines(r.out).filter(Boolean).pop() ?? `exit ${r.status}`}): run setup again`);
    const LF = platform.layout(Fnpm, c);
    ctx.cliBin = LF.binDir;
    const pf = platform.probeOrbit(LF.orbitJs, 30_000, c);
    if (!pf.ok || pf.version !== UPLINK_VERSION) fail('bad_install', `the installed orbit (${LF.orbitJs}) isn't this copy (${UPLINK_VERSION}) or can't load its dependencies: ${pf.out}`);
    const L = platform.layout(prefix, c); // the path the app reads
    const pa = platform.probeOrbit(L.orbitJs, 30_000, c);
    if (!pa.ok || pa.version !== UPLINK_VERSION) fail('app_copy_hidden', `the Claude app still reads another orbit (${L.orbitJs}: ${pa.ok ? pa.version : 'no answer'}) after ${UPLINK_VERSION} was installed into ${Fnpm}: quit and reopen the Claude app, then run /orbit:orbit-setup again`);
    const viaRegistry = onPath(L); // PATH against %APPDATA%'s layout, never F.npm's (no realpath across the two)
    const note = `installed orbit ${UPLINK_VERSION} in the Claude app's own copy of %APPDATA%\\npm (${Fnpm}); terminals on this PC keep their own copy, which a run from a terminal updates`;
    return { result: 'done', note: tail(viaRegistry ? `${note}; ${REGISTRY_PATH_NOTE}` : note) };
  }
  if (platform.underVolta(prefix, c)) fail('node_manager', `npm's global folder ${prefix} is Volta's, which a new terminal doesn't find. ${platform.nodeWords(c)}`);
  const w = platform.writable(prefix, c);
  if (!w.ok) fail('global_not_writable', platform.globalNotWritableWords(prefix));
  const r = installCli(root, CLI_STEP_MS, {}, o);
  if (!r.ok) fail('install_failed', `installing the CLI failed (${platform.splitLines(r.out).filter(Boolean).pop() ?? `exit ${r.status}`}): run setup again`);
  const L = platform.layout(prefix, c);
  ctx.cliBin = L.binDir; // §42 U11
  const p = platform.probeOrbit(L.orbitJs, 30_000, c);
  if (!p.ok || p.version !== UPLINK_VERSION) fail('bad_install', `the installed orbit (${L.orbitJs}) isn't this copy (${UPLINK_VERSION}) or can't load its dependencies: ${p.out}`);
  const viaRegistry = onPath(L);
  const note = `installed orbit ${UPLINK_VERSION} under ${prefix} (a copy)`;
  return { result: 'done', note: tail(viaRegistry ? `${note}; ${REGISTRY_PATH_NOTE}` : note) };
}

function config(args) {
  const home = ensureHome();
  chmodSync(home, 0o700);
  const target = paths.config();
  if (existsSync(target)) {
    let cfg;
    const shown = platform.isWindows() ? target : '~/.orbit/config.json'; // W20: on win32 the real path, never ~/
    try { cfg = JSON.parse(readFileSync(target, 'utf8')); } catch { fail('bad_config', `${target} isn't valid JSON: remove ${shown} and rerun setup`); }
    const missing = missingField(cfg);
    if (missing) fail('config_incomplete', `remove ${shown} and rerun setup, or add ${missing}`);
    chmodSync(target, 0o600);
    return { result: 'already', note: `kept ${target}` };
  }
  const given = typeof args.config === 'string' ? args.config : null;
  let here = null;
  try { here = join(realpathSync(CLI_ROOT), '..', '..', 'setup', 'orbit-config.json'); } catch { /* no real path */ }
  const sources = [given, ...cloneDirs().map((d) => join(d, 'setup', 'orbit-config.json')), here].filter(Boolean);
  if (given && !existsSync(given)) fail('no_config', `--config ${given}: no such file`);
  const src = sources.find((f) => existsSync(f));
  if (!src) fail('no_config', 'no Orbit config found: run /orbit:orbit-setup (it starts setup from the plugin\'s clone, which holds one), or pass --config <file>');
  let cfg;
  try { cfg = JSON.parse(readFileSync(src, 'utf8')); } catch { fail('bad_config', `${src} isn't valid JSON`); }
  const missing = missingField(cfg);
  if (missing) fail('config_incomplete', `${src} has no ${missing}: it can't be used (pass --config <file> with a complete config)`);
  copyFileSync(src, target);
  chmodSync(target, 0o600);
  return { result: 'done', note: `copied ${src} to ${target}` };
}

/** McError → is Mission Control (or Google) out of reach? A network error, a timeout, 429 or 5xx. */
const unreachable = (e) => e instanceof McError && (e.code === 'unreachable' || e.status === 0 || e.status === 429 || e.status >= 500);

async function signin(args, ctx) {
  const cfg = readConfig();
  let person = readPerson();
  let kept = false;
  if (person) {
    const before = readPersonRaw(); // the forced refresh rewrites it: put back as it was on a refusal (34.3)
    let token = null;
    try {
      token = await getIdToken({ config: cfg, force: true });
    } catch (e) {
      if (e.code === 'unreachable') fail('unreachable', UNREACHABLE_WORDS);
      if (!['signin_expired', 'not_signed_in'].includes(e.code)) throw e;
    }
    if (token) {
      let reg;
      try {
        reg = await personClient(token).call('registerPerson', {});
      } catch (e) {
        restorePersonRaw(before);
        if (unreachable(e)) fail('unreachable', UNREACHABLE_WORDS);
        const words = e instanceof McError ? refusalWords(e.code, { notInvited: SETUP_NOT_INVITED }) : null;
        if (words) fail(e.code, words);
        throw e;
      }
      person = { ...readPerson(), handle: reg?.handle ?? null, displayName: reg?.displayName ?? person.displayName ?? null, stationIds: Array.isArray(reg?.stationIds) ? reg.stationIds : [] };
      writePerson(person); // as orbit login does: the handle and stationIds written back
      kept = true;
    }
  }
  if (!kept) {
    ctx.progress('signing in with Google: a browser tab opens; use the Google account you were invited at');
    try {
      ({ person } = await signInAndRegister({ config: cfg, emulatorUser: typeof args['emulator-user'] === 'string' ? args['emulator-user'] : null, log: ctx.progress, notInvited: SETUP_NOT_INVITED }));
    } catch (e) {
      if (e instanceof OrbitError && ['not_invited', 'domain_not_allowed', 'email_not_verified', 'unreachable'].includes(e.code)) fail(e.code, e.code === 'unreachable' ? UNREACHABLE_WORDS : e.message);
      // M31 call 15: a 429 or 5xx from registerPerson after a fresh browser sign-in is Mission Control out of reach (as the kept
      // sign-in's path above); orbit login's own answer to it is unchanged
      if (unreachable(e)) fail('unreachable', UNREACHABLE_WORDS);
      throw e;
    }
  }
  if (!person.handle) fail('not_registered', 'Mission Control gave this sign-in no handle: run setup again');
  const stationId = typeof args.station === 'string' ? args.station : person.stationIds?.[0];
  // M31 call 15: the fix words point at the Console, where an invite is accepted
  if (!stationId) fail('no_station', `@${person.handle} is in no station: once an admin has invited you, accept the invite in the Orbit Console (sign in there with this Google account), then run setup again`);
  if (!person.stationIds.includes(stationId)) fail('not_in_station', `@${person.handle} isn't in station "${stationId}": once an admin has invited you there, accept the invite in the Orbit Console, then run setup again; or pick one of yours with --station (${person.stationIds.join(', ') || 'none'})`);
  Object.assign(ctx, { handle: person.handle, stationId });
  return { result: kept ? 'already' : 'done', note: `signed in as @${person.handle}` };
}

async function seat(args, ctx) {
  const person = readPerson();
  const s = readSeat();
  if (s) {
    let who;
    try {
      who = await mcCall('whoami', {}, { token: s.seatKey });
    } catch (e) {
      if (unreachable(e)) fail('unreachable', `can't reach Mission Control: check the network and rerun (${e.message})`);
      if (e instanceof McError && e.status === 401) fail('dead_seat', `this device's seat ${s.seatId} no longer works (its key was refused: retired, or a new key replaced it); to enrol a new one, run ${SEAT_FIX}`);
      throw e;
    }
    const rec = who?.seat ?? {};
    if (rec.retiredAt) fail('dead_seat', `this device's seat ${s.seatId} was retired; to enrol a new one, run ${SEAT_FIX}`);
    const theirs = rec.personUid ? rec.personUid !== person.uid : (s.handle ?? null) !== person.handle;
    if (theirs) fail('foreign_seat', `this device's seat ${s.seatId} isn't @${person.handle}'s; to enrol your own in its place, run ${SEAT_FIX}`);
    if (!isGroundSeat(rec)) fail('not_ground', `this device's seat ${s.seatId} is a ${rec.kind} seat, not a ground seat; to enrol a ground seat in its place, run ${SEAT_FIX}`);
    if (rec.stationId !== ctx.stationId) fail('other_station', `this device's seat ${s.seatId} is in station ${rec.stationId ?? 'unknown'}, not ${ctx.stationId}; to enrol one in ${ctx.stationId} in its place, run ${SEAT_FIX} --station ${ctx.stationId}`);
    ctx.seatId = s.seatId;
    const account = typeof args.account === 'string' && args.account !== (rec.accountLabel ?? s.accountLabel) ? `; --account ${args.account} noted, not applied (the seat's account is ${rec.accountLabel ?? s.accountLabel ?? 'unset'})` : '';
    return { result: 'already', note: `this device is already seat ${s.seatId}${account}` };
  }
  try {
    const token = await getIdToken();
    const t = await personClient(token).call('createEnrolToken', { stationId: ctx.stationId, kind: 'ground' });
    if (!t?.token) fail('bad_token', 'createEnrolToken returned no token: run setup again');
    const { seat: enrolled, warning } = await enrolWithToken({ token: t.token, kind: 'ground', accountLabel: typeof args.account === 'string' ? args.account : 'ground', handle: person.handle, stationId: ctx.stationId });
    if (warning) ctx.progress(`warning: ${warning}`);
    ctx.seatId = enrolled.seatId;
    return { result: 'done', note: `enrolled ground seat ${enrolled.seatId} in station ${ctx.stationId}` };
  } catch (e) {
    if (e instanceof StepFailed) throw e;
    if (unreachable(e) || e.code === 'unreachable') fail('unreachable', `can't reach Mission Control: check the network and rerun (${e.message})`);
    throw e;
  }
}

async function status(args, ctx) {
  const s = await collectStatus({ timeoutMs: 10_000 });
  ctx.status = s;
  const hb = s.heartbeatError;
  if (s.update.kind === 'stop') fail('below_minimum', `Uplink ${s.uplinkVersion} is below the minimum ${s.update.minVersion ?? '(see Mission Control)'}: run orbit update (or /orbit:orbit-setup), then start a new session`);
  if (hb && (hb.status === 0 || hb.code === 'unreachable' || hb.status === 429 || hb.status >= 500)) fail('unreachable', `can't reach Mission Control: check the network and rerun (${s.errors[0] ?? 'no answer'})`);
  if (hb && hb.status === 401) fail('dead_seat', `Mission Control refused this device's seat key; to enrol a new one, run ${SEAT_FIX}`);
  if (s.errors.length) fail(hb?.code ?? 'status_error', `orbit status: ${s.errors[0]}`);
  return { result: 'done', note: `seat ${s.seat?.seatId} in station ${s.seat?.stationId}, Uplink ${s.uplinkVersion}` };
}

/**
 * §42 U11, under --cli-only: the orbit a new session runs (platform.sessionOrbit: ORBIT_SESSION_PATH when set, else PATH; then
 * the fallback folder) must answer this version or newer and load its dependencies. Its failures are one string each, in setup's
 * form, with no `Fix:` (the stop line adds it): no_orbit when there is none, not_updated when it answers less or nothing.
 */
export function verify(args = {}, ctx = {}, o = {}) {
  const c = platform.ctx(o);
  const s = platform.sessionOrbit(c);
  if (!s) fail('no_orbit', `no orbit where a new session looks (PATH, then ${platform.sessionFallback(c)}), though the cli step's copy is in ${ctx.cliBin ?? 'its folder'}: quit and reopen the Claude app (or open a new terminal), then run /orbit:orbit-update again`);
  const p = platform.probeOrbit(s.file, 30_000, c);
  if (p.ok && compareVersions(p.version, UPLINK_VERSION) >= 0) {
    ctx.verified = p.version;
    return { result: 'done', note: `${s.file}: Uplink ${p.version}` };
  }
  const answer = p.ok ? p.version : `nothing: ${p.last}`;
  const head = `${s.file} answers ${answer}, not ${UPLINK_VERSION}`;
  if (s.step === 2) fail('not_updated', `no orbit on PATH, and the fallback ${s.file} answers ${answer}, not ${UPLINK_VERSION}: quit and reopen the Claude app (or open a new terminal), then run /orbit:orbit-update again`);
  if (c.win) fail('not_updated', `${head}: ${platform.winShadowedFix(s.shim, ctx.npmPrefix ?? platform.sessionFallback(c), c)}`); // the W4 shim, never orbit.js
  fail('not_updated', `${head}: another orbit comes first on PATH (${s.file}): remove it, or put ${ctx.cliBin ?? 'the CLI\'s bin folder'} first on PATH, then run /orbit:orbit-update again`);
}

/**
 * §42 U10: under --cli-only every fix ends "run /orbit:orbit-update again": one that does already (a final `.` or not) stays; one
 * ending "run setup again" or "run /orbit:orbit-setup again" has that phrase changed; any other gets ", then run
 * /orbit:orbit-update again" (or " Then run /orbit:orbit-update again." after a `.`). Applied once, where run records a failure.
 */
export function cliOnlyFix(fix) {
  const s = String(fix);
  if (/run \/orbit:orbit-update again\.?$/.test(s)) return s;
  const m = /run (?:setup|\/orbit:orbit-setup) again(\.?)$/.exec(s);
  if (m) return `${s.slice(0, m.index)}run /orbit:orbit-update again${m[1]}`;
  return s.endsWith('.') ? `${s} Then run /orbit:orbit-update again.` : `${s}, then run /orbit:orbit-update again`;
}

// t-2463 (R21; Uplink 0.21.16): setup's `autoupdate` step (a full `orbit setup`, and `orbit setup --cli-only`, which
// /orbit:orbit-update runs) turns on Claude Code's auto-update for the Orbit marketplace in the Claude config folder it runs under
// (CLAUDE_CONFIG_DIR, else ~/.claude), and lists the other Claude Code profile folders beside it that have no Orbit plugin, or an older
// one, each with the one command that adds or updates it there. Orbit installs nothing into them.
// The surface (Claude Code's own docs, read for this change):
// - https://code.claude.com/docs/en/settings-reference#extraknownmarketplaces: "object mapping a marketplace name to an object with a
//   `source` object and an optional `autoUpdate` Boolean". "Set "autoUpdate": true alongside `source` to make Claude Code refresh that
//   marketplace and update its installed plugins in the background after startup. When omitted, ... third-party marketplaces default
//   to `false`." A same-name entry in a higher file replaces the lower one whole: so the entry keeps its `source` and other keys.
// - https://code.claude.com/docs/en/plugins/loading#which-marketplaces-and-plugins-auto-update: Claude Code reads the entry's
//   `autoUpdate` first, then known_marketplaces.json's, "which the auto-update toggle under `/plugin` Marketplaces writes. When your
//   user ... settings also declare the marketplace under `extraKnownMarketplaces`, the toggle writes `autoUpdate` there as well".
// - `claude plugin marketplace add` writes the marketplace into the user settings' `extraKnownMarketplaces` with no `autoUpdate`
//   (seen with Claude Code 2.1.346), and `claude plugin marketplace` has no auto-update flag: the user setting is the supported way.
// So only the user settings file is written, through ../statusline-settings.js' editSettings (the same lock, format, backup and atomic
// write as the status line's). known_marketplaces.json, Claude Code's own file, is only read: for the marketplace's `source` when the
// settings don't declare it, and for a toggle's choice. An `autoUpdate: false` in either is the person's (Claude Code writes none by
// itself), and it stays off. A marketplace this folder doesn't know is left alone: an entry would make Claude Code add it, and a
// plugin added in the Claude app updates through claude.ai.

/** The plugin's name in the marketplace (marketplace.json), and where the marketplace comes from when nothing here says. */
export const PLUGIN = 'orbit';
export const DEFAULT_SOURCE = 'Airportels/orbit-uplink';
/** The most profile folders read beside the config folder, and the most listed (the rest are counted). */
export const SCAN_MAX = 500;
export const LIST_MAX = 30;

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/** The Claude config folder this run is under: CLAUDE_CONFIG_DIR when set, else ~/.claude (statusline-settings' userSettingsPath). */
export function claudeConfigDir(env = process.env, home = homedir()) {
  const d = typeof env.CLAUDE_CONFIG_DIR === 'string' && env.CLAUDE_CONFIG_DIR.trim() ? env.CLAUDE_CONFIG_DIR : join(home, '.claude');
  return resolve(d);
}

/** The Orbit marketplace's name: config.json's `marketplace` (update.js), else `orbit`. */
export function marketplaceName() {
  try { const m = readConfig().marketplace; return typeof m === 'string' && /^[\w.-]{1,100}$/.test(m) ? m : 'orbit'; } catch { return 'orbit'; }
}

function readJsonOrNull(p) {
  try { return JSON.parse(readFileSync(p, 'utf8').replace(/^﻿/, '')); } catch { return null; }
}
/** `<configDir>/plugins/known_marketplaces.json`'s entry for `mp`, or null. */
export function knownEntry(configDir, mp) {
  const known = readJsonOrNull(join(configDir, 'plugins', 'known_marketplaces.json'));
  return isObj(known) && Object.hasOwn(known, mp) && isObj(known[mp]) ? known[mp] : null;
}

/** The words that say how to turn it off. */
export const offHint = (mp) => `to turn it off: /plugin → Marketplaces → ${mp} → turn auto-update off (Orbit leaves it off)`;

/**
 * The decision for one settings object (edited in place when it says write). `known` is known_marketplaces.json's entry, or null.
 * → { write: true, done: true } | { already: true } | { off: true } | { notAdded: true } | { why }.
 */
export function decide(settings, mp, known) {
  const declared = (k) => isObj(settings[k]) && Object.hasOwn(settings[k], mp); // t-7462: a marketplace by its own key only (a name like `constructor`)
  const key = !declared('extraKnownMarketplaces') && declared('additionalMarketplaces') ? 'additionalMarketplaces' : 'extraKnownMarketplaces'; // the docs' alias
  const all = settings[key];
  if (all !== undefined && !isObj(all)) return { why: `its ${key} isn't an object` };
  const entry = isObj(all) && Object.hasOwn(all, mp) ? all[mp] : undefined;
  if (entry !== undefined && !isObj(entry)) return { why: `its ${key}.${mp} isn't an object` };
  if (entry?.autoUpdate !== undefined && typeof entry.autoUpdate !== 'boolean') return { why: `its ${key}.${mp}.autoUpdate isn't true or false` };
  const on = entry?.autoUpdate ?? (typeof known?.autoUpdate === 'boolean' ? known.autoUpdate : undefined); // the docs' order
  if (on === false) return { off: true };
  if (on === true) return { already: true, from: entry?.autoUpdate !== undefined ? 'settings' : 'known' }; // t-2910 (t-2834 NIT-2): where it came from
  const source = isObj(entry?.source) ? entry.source : isObj(known?.source) ? known.source : null;
  if (!source) return { notAdded: true };
  settings[key] = { ...(all ?? {}), [mp]: { ...(entry ?? {}), source, autoUpdate: true } };
  return { write: true, done: true, ...(entry === undefined && { declared: `${key}.${mp}` }) }; // t-2821 (NIT-3): a new declaration, said
}

/**
 * t-2821 (t-2769 NIT-2): Claude Code (2.1.228+) takes a higher-precedence settings file's entry for a marketplace whole, so a
 * project's own `.claude/settings.json` or `.claude/settings.local.json` that declares `mp` without `autoUpdate: true` decides for that
 * project. → [{ file, off }] for the folder `cwd` (`off`: its autoUpdate is false; else it has none). Reads only; never throws.
 */
export function projectOverrides(mp, cwd = process.cwd()) {
  const out = [];
  for (const name of ['settings.json', 'settings.local.json']) {
    const file = join(cwd, '.claude', name);
    const v = readJsonOrNull(file);
    if (!isObj(v)) continue;
    const key = isObj(v.extraKnownMarketplaces) && Object.hasOwn(v.extraKnownMarketplaces, mp) ? 'extraKnownMarketplaces' : isObj(v.additionalMarketplaces) && Object.hasOwn(v.additionalMarketplaces, mp) ? 'additionalMarketplaces' : null;
    const entry = key ? v[key][mp] : undefined;
    if (isObj(entry) && entry.autoUpdate !== true) out.push({ file, off: entry.autoUpdate === false });
  }
  return out;
}
/** The words the done and already notes end with: the exception, and the project's own files that make it here. */
export function overrideWords(mp, found) {
  const general = `a project's own .claude/settings.json or settings.local.json (or a managed setting) that declares the ${mp} marketplace itself decides for that project`;
  const here = found.map((o) => `here, ${o.file} declares it ${o.off ? 'with auto-update off' : 'without autoUpdate'}, so Claude Code doesn't update the Orbit plugin by itself in this project`);
  return [general, ...here].join('; ');
}

/** The step's work in `configDir`. → { result: 'done' | 'already' | 'skipped', note }; never throws. */
export function turnOnAutoUpdate({ configDir = claudeConfigDir(), mp = marketplaceName(), waitMs, cwd = process.cwd() } = {}) {
  const settingsPath = join(configDir, 'settings.json');
  const cant = (why) => ({ result: 'skipped', note: `${why}, so Claude Code's auto-update for the Orbit plugin wasn't turned on` });
  let r;
  try {
    const known = knownEntry(configDir, mp);
    r = editSettings(settingsPath, (s) => {
      const d = decide(s, mp, known);
      return d.why ? { why: `${settingsPath}: ${d.why}: it was left as it is` } : d;
    }, { waitMs });
  } catch (e) {
    return cant(`${settingsPath} couldn't be changed (${e.code ?? e.message})`);
  }
  if (r.busy) return cant(r.why ?? BUSY_WHY);
  if (r.why) return cant(r.why);
  if (r.off) return { result: 'skipped', note: `auto-update for the ${mp} marketplace is off (turned off in Claude Code), so Orbit left it off; /plugin → Marketplaces → ${mp} turns it back on` };
  if (r.notAdded) return { result: 'skipped', note: `the ${mp} marketplace isn't added in ${configDir}, so there is nothing to turn on (a plugin added in the Claude app updates through claude.ai)` };
  let over = [];
  try { over = projectOverrides(mp, cwd); } catch { over = []; }
  const tail = `${offHint(mp)}; ${overrideWords(mp, over)}`;
  // t-2910 (t-2834 NIT-2): the file the "on" came from: the settings entry, or known_marketplaces.json (the /plugin toggle)
  const from = r.from === 'known' ? `${join(configDir, 'plugins', 'known_marketplaces.json')} (the /plugin toggle)` : settingsPath;
  if (r.already) return { result: 'already', note: `Claude Code keeps the Orbit plugin up to date (auto-update on for the ${mp} marketplace in ${from}); ${tail}` };
  const declared = r.declared ? `; the ${mp} marketplace is now declared in ${settingsPath} (${r.declared}); to remove that, delete ${r.declared} from it (auto-update then follows /plugin's toggle)` : ''; // t-2821 (NIT-3)
  const reformatted = r.reformatted ? `; ${REFORMAT_WORDS(settingsPath, r.reformatted)}` : ''; // t-2821 (SHOULD-2)
  return { result: 'done', note: `Claude Code now keeps the Orbit plugin up to date: auto-update is on for the ${mp} marketplace in ${settingsPath}${declared}${reformatted}; ${tail}` };
}

// ── the other profiles ──

const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };
const isFile = (p) => { try { return statSync(p).isFile(); } catch { return false; } };
const real = (p) => { try { return realpathSync(p); } catch { return resolve(p); } };

/** Is `dir` a Claude config folder? (CLAUDE_CONFIG_DIR's keeps .claude.json in it; any has a plugins record once a plugin is added.) */
export function isProfile(dir, { home = homedir() } = {}) {
  if (isFile(join(dir, '.claude.json')) || isFile(join(dir, 'plugins', 'installed_plugins.json')) || isFile(join(dir, 'plugins', 'known_marketplaces.json'))) return true;
  return resolve(dir) === resolve(home, '.claude') && (isFile(join(dir, 'settings.json')) || isDir(join(dir, 'plugins'))); // the default keeps .claude.json in home
}

/** The Orbit plugin in profile `dir`: { version, mp } of its newest install from a marketplace, or null. */
export function orbitIn(dir) {
  const j = readJsonOrNull(join(dir, 'plugins', 'installed_plugins.json'));
  const plugins = isObj(j?.plugins) ? j.plugins : {};
  let best = null;
  for (const [id, installs] of Object.entries(plugins)) {
    const m = /^([^@]+)@(.+)$/.exec(id);
    if (!m || m[1] !== PLUGIN || !Array.isArray(installs)) continue;
    for (const i of installs) {
      if (isObj(i) && typeof i.version === 'string' && /^\d+\.\d+\.\d+/.test(i.version) && (!best || compareVersions(i.version, best.version) > 0)) best = { version: i.version, mp: m[2] };
    }
  }
  return best;
}

/** `claude plugin marketplace add`'s argument for a known source object, else null. */
export function sourceArg(source) {
  if (!isObj(source)) return null;
  if (source.source === 'github' && typeof source.repo === 'string') return source.repo;
  if ((source.source === 'git' || source.source === 'url') && typeof source.url === 'string') return source.url;
  if ((source.source === 'directory' || source.source === 'file') && typeof source.path === 'string') return source.path;
  return null;
}

const posixQ = (s) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${String(s).replace(/'/g, `'\\''`)}'`);
const psQ = (s) => `'${String(s).replace(/'/g, "''")}'`;
/** One command line that runs `claudeArgs` (each a `claude` argv) in profile `dir`, for the person's shell. */
export function profileCommand(dir, claudeArgs, { win = platform.isWindows() } = {}) {
  if (win) {
    // t-2821 (t-2769 NIT-1): the window's own CLAUDE_CONFIG_DIR comes back afterwards (none stays none: $null removes it), and a
    // failed step stops the rest (Windows PowerShell 5.1 has no &&: each next step runs only when $LASTEXITCODE is 0)
    const steps = claudeArgs.map((a) => `claude ${a.map(psQ).join(' ')}`).reduceRight((rest, step) => (rest ? `${step}; if ($LASTEXITCODE -eq 0) { ${rest} }` : step), '');
    return `$orbitWas = $env:CLAUDE_CONFIG_DIR; $env:CLAUDE_CONFIG_DIR = ${psQ(dir)}; try { ${steps} } finally { $env:CLAUDE_CONFIG_DIR = $orbitWas }`;
  }
  return claudeArgs.map((a) => `CLAUDE_CONFIG_DIR=${posixQ(dir)} claude ${a.map(posixQ).join(' ')}`).join(' && ');
}

/**
 * The profile folders beside `configDir` (its siblings, and ~/.claude when it isn't that), other than itself, whose Orbit plugin is
 * missing or older than `version`. → { profiles: [{ dir, version: string | null, command }], more } (`more`: those past LIST_MAX).
 * Reads only; never throws.
 */
export function otherProfiles({ configDir = claudeConfigDir(), home = homedir(), version = UPLINK_VERSION, mp = marketplaceName(), win = platform.isWindows() } = {}) {
  const self = real(configDir);
  const parent = dirname(resolve(configDir));
  let names = [];
  try { names = readdirSync(parent).slice(0, SCAN_MAX); } catch { names = []; }
  const dirs = [...new Set([...names.map((n) => join(parent, n)), join(home, '.claude')])];
  const src = sourceArg(knownEntry(configDir, mp)?.source) ?? DEFAULT_SOURCE;
  const found = [];
  const seen = new Set([self]);
  for (const dir of dirs) {
    if (!isDir(dir)) continue;
    const r = real(dir);
    if (seen.has(r) || !isProfile(dir, { home })) continue;
    seen.add(r);
    const have = orbitIn(dir);
    if (have && compareVersions(have.version, version) >= 0) continue;
    const args = have
      ? [['plugin', 'marketplace', 'update', have.mp], ['plugin', 'update', `${PLUGIN}@${have.mp}`]]
      : [...(knownEntry(dir, mp) ? [] : [['plugin', 'marketplace', 'add', src]]), ['plugin', 'install', `${PLUGIN}@${mp}`]];
    found.push({ dir, version: have?.version ?? null, command: profileCommand(dir, args, { win }) });
  }
  found.sort((a, b) => (a.dir < b.dir ? -1 : a.dir > b.dir ? 1 : 0));
  return { profiles: found.slice(0, LIST_MAX), more: Math.max(0, found.length - LIST_MAX) };
}

/** The lines setup prints after the step's line for `otherProfiles`' answer ([] when there is none). */
export function profileLines({ profiles, more }, { configDir = claudeConfigDir() } = {}) {
  if (!profiles.length) return [];
  return [
    `Other Claude Code profiles beside ${configDir} have no Orbit plugin, or an older one. Orbit installs nothing there; to add or update it in one, run its line (then /orbit:orbit-update in a session of that profile turns on its auto-update):`,
    ...profiles.map((p) => `  ${p.dir} (${p.version ? `Orbit ${p.version}` : 'no Orbit plugin'}): ${p.command}`),
    ...(more ? [`  … and ${more} more`] : []),
  ];
}

/** setup's `autoupdate` step: the setting, then the list. → { result, note, lines, profiles }; never throws. */
export function autoUpdateStep({ configDir = claudeConfigDir(), home = homedir(), mp = marketplaceName(), win } = {}) {
  const r = turnOnAutoUpdate({ configDir, mp });
  let list = { profiles: [], more: 0 };
  try { list = otherProfiles({ configDir, home, mp, ...(win !== undefined && { win }) }); } catch { /* a list it can't read: none */ }
  return { ...r, lines: profileLines(list, { configDir }), profiles: list.profiles };
}

/** §57.4's words for the step's notes. */

/**
 * §57.4: the statusline step (statusline-step.js' setupStep). → { result: 'done' | 'already' | 'skipped', note }; it never fails.
 * `ctx.cliBin` (the cli step's folder) names the orbit the settings run (platform.statuslineCommand).
 */
export function statusline(args = {}, ctx = {}, o = {}) {
  return setupStep({ noStatusline: args.statusline === false, orbitCommand: platform.statuslineCommand({ binDir: ctx.cliBin }, o) });
}

/**
 * t-2463 (R21): Claude Code's auto-update for the Orbit marketplace in this Claude config folder (CLAUDE_CONFIG_DIR, else ~/.claude),
 * through the documented user setting (autoUpdateStep above), and the other profile folders beside it whose Orbit plugin is missing or
 * older, each with its one command (printed after the step's line; `profiles` in --json). Every device, seat or not. It never fails.
 */
export function autoupdate(args = {}, ctx = {}, o = {}) {
  const c = platform.ctx(o);
  const r = autoUpdateStep({ win: c.win });
  ctx.profiles = r.profiles;
  return { result: r.result, note: r.note, lines: r.lines };
}

const RUN = { check, cli, config, signin, seat, statusline, autoupdate, status, verify };

/** `o`: platform.js's context for the steps (tests drive a fake Windows PC through it); none in a real run. */
export async function run(argv, o = {}) {
  const { parseArgs } = await import('../args.js');
  const args = parseArgs(argv, { booleans: ['json', 'cli-only', 'statusline'] });
  const unknown = Object.keys(args).filter((k) => k !== '_' && !OPTIONS.includes(k));
  const valueless = ['station', 'account', 'config', 'emulator-user'].filter((k) => args[k] === true || args[k] === '');
  if (args._.length || unknown.length || valueless.length) {
    const why = args._.length ? `unexpected "${args._[0]}"` : unknown.length ? `unknown option --${unknown[0]}` : `--${valueless[0]} needs a value`;
    throw new OrbitError(`${why}\nusage: ${USAGE}`, { exitCode: 2 });
  }
  const cliOnly = Boolean(args['cli-only']);
  if (cliOnly && Object.keys(args).some((k) => !['_', 'json', 'cli-only'].includes(k) && !(k === 'statusline' && args.statusline === false))) {
    throw new OrbitError(`--cli-only takes no option but --json and --no-statusline\nusage: ${USAGE}`, { exitCode: 2 }); // §42 U10; §57.4
  }
  if (args.statusline === true) throw new OrbitError(`unknown option --statusline (did you mean --no-statusline?)\nusage: ${USAGE}`, { exitCode: 2 });
  const json = Boolean(args.json);
  const ctx = { seatId: null, handle: null, stationId: null, status: null, progress: (line) => process.stderr.write(`${line}\n`) };
  const steps = [];
  const extra = new Map(); // a step's lines after its own (t-2463: autoupdate's profile list)
  let failed = null;
  for (const step of cliOnly ? CLI_ONLY_STEPS : STEPS) {
    if (failed) { steps.push({ step, result: 'skipped', note: '' }); continue; }
    try {
      const r = await RUN[step](args, ctx, o);
      steps.push({ step, result: r.result, note: r.note });
      if (r.lines?.length) extra.set(step, r.lines);
    } catch (e) {
      const code = e instanceof StepFailed ? e.code : e.code ?? 'error';
      const raw = e instanceof StepFailed ? e.fix : `${e.message}${e.hint ? ` (${e.hint})` : ''}`;
      const fix = cliOnly ? cliOnlyFix(raw) : raw; // §42 U10: once, here
      failed = { step, code, fix };
      steps.push({ step, result: 'failed', note: fix });
    }
    if (!json) {
      const last = steps.at(-1);
      process.stdout.write(`${last.step}: ${last.result}${last.note ? ` · ${last.note}` : ''}\n`);
      for (const l of extra.get(last.step) ?? []) process.stdout.write(`${l}\n`);
    }
  }
  if (json) {
    const out = { steps, seatId: ctx.seatId, handle: ctx.handle, stationId: ctx.stationId, ...(failed && { failed }), ...(ctx.status && { status: ctx.status }), ...(ctx.profiles && { profiles: ctx.profiles }) };
    process.stdout.write(`${JSON.stringify(out)}\n`);
    return failed ? 1 : 0;
  }
  for (const s of steps.filter((x) => x.result === 'skipped' && !x.note)) process.stdout.write(`${s.step}: skipped\n`); // after a failure (a step skipped by itself printed its line)
  if (cliOnly) { // §42 U10: no status block, no LAST_LINE
    if (failed) { process.stdout.write(`\nUpdate stopped at ${failed.step}. Fix: ${failed.fix}\n`); return 1; }
    process.stdout.write(`\nOrbit's CLI is now Uplink ${ctx.verified}. Start a new Claude Code session to load it.\n`);
    return 0;
  }
  if (ctx.status) process.stdout.write(`\n${formatBlock(ctx.status)}\n`);
  if (failed) {
    process.stdout.write(`\nSetup stopped at ${failed.step}. Fix: ${failed.fix}\n`);
    return 1;
  }
  process.stdout.write(`\n${LAST_LINE}\n`);
  return 0;
}

export { orbitHome };
