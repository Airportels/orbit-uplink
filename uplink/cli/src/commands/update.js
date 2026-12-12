// orbit update: update Uplink now (§9). The plugin comes from the marketplace named `orbit` (Airportels/orbit-uplink, or a device
// set up earlier from Airportels/orbit: both carry the same plugin at the same paths, §36.3); the CLI is reinstalled as a copy
// (§35.2, from 0.13.0: installCli packs it and installs the .tgz, never a link) into the place the running `orbit` lives (V69): the
// person's own folder ($ORBIT_HOME/npm) when it runs from there, else Node's global folder. ORBIT_UPDATE_CMD replaces the whole thing
// (tests use a stub), and ORBIT_SETUP_NPM_CMD the pack and install pair alone.
// §38 (v0.13.2, X9–X11): the version comes from `--to <version>`, else from a heartbeat this command makes with the seat key; no seat,
// or Mission Control out of reach, exits 1, and a version that isn't above this CLI's is "up to date" (no fetch, exit 0, never a
// downgrade). With a marketplace clone (W15 step 4: known_marketplaces.json's installLocation first, then cloneDirs()) it runs the two
// `claude plugin` steps; with none (a synced plugin, which updates through claude.ai) it skips them.
// §42 U18–U20 (v0.13.6): the clone's uplink/cli is the CLI's source only when its package.json is @airportels/orbit-cli at `to`;
// otherwise the source copy at `to` is fetched (source-copy.js, X2's rules) and installed. The version step then probes the orbit a
// new session runs (platform.sessionOrbit, on ORBIT_SESSION_PATH when it is set) with --check-deps, and must answer `to` or newer.
// It exits 0 only when every step that ran succeeded. Each step has its own cap from one budget, UPDATE_BUDGET_MS (375 s, the
// caps' sum): 15 s for each `claude plugin` step and for win32's `npm prefix -g`, 120 s for the fetch, up to CLI_STEP_MS (180 s)
// for npm, and 30 s for the version step. No session start runs it (§42 U7).
// t-1720: the two `claude plugin` steps reach the config folder the clone (or its known_marketplaces.json entry) was found under,
// on top of this process's env (win32 too), so a profile switcher's `claude` reaches that plugin manager. t-1765 (NIT-1, the
// manager's ruling): for the default ~/.claude with CLAUDE_CONFIG_DIR unset and CCS_SHIM_BYPASS=1 (Claude Code keeps ~/.claude.json),
// for any other folder with CLAUDE_CONFIG_DIR=<it> (pluginEnv).
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { readConfig, readSeat } from '../store.js';
import { UPLINK_VERSION, CLI_ROOT, compareVersions } from '../version.js';
import { parseArgs } from '../args.js';
import { seatClient } from '../mc.js';
import { McError } from '../errors.js';
import { ensureCopy as fetchCopy, pruneCopies, VERSION_RE } from '../source-copy.js';
import { ctx as platformCtx, runNpm, runClaude, probeOrbit, sessionOrbit, splitLines, appCopies, appNpm, storeSide, sideWords, appCopyNote, globalNotWritableWords } from '../platform.js';
import { cliOnlyFix } from './setup.js'; // a cycle (setup.js imports this file), safe: each side uses the other only inside functions

/** §42 U20: the budget, the sum of the caps (15 + 15 + 120 + 15 + 180 + 30 s); ORBIT_UPDATE_BUDGET_MS and o.budgetMs are test overrides. */
export const UPDATE_BUDGET_MS = Number(process.env.ORBIT_UPDATE_BUDGET_MS || 375_000);
export const PLUGIN_STEP_MS = 15_000;
/** §42 U20: the version step's probe (platform.probeOrbit's own 30 s). */
export const VERSION_STEP_MS = 30_000;
/** §42 U20: the source copy's fetch, the launcher's FETCH_TIMEOUT_MS (plugin/scripts/fetch-cli.mjs). */
export const FETCH_STEP_MS = 120_000;
/** §35.2 step 2, §42 U20: npm's install budget (setup.js re-exports it). */
export const CLI_STEP_MS = 180_000;

/**
 * Each step's timeout from the time left: a `claude plugin` step (and win32's `npm prefix -g`) ≤ 15 s, the fetch ≤ 120 s, npm
 * min(CLI_STEP_MS, what is left but VERSION_STEP_MS), the version step ≤ 30 s. ≤ 0 means skip. Pure (test/hardening.test.mjs).
 */
export function stepTimeout(step, remainingMs) {
  if (step === 'npm') return Math.max(0, Math.min(CLI_STEP_MS, remainingMs - VERSION_STEP_MS));
  if (step === 'version') return Math.max(0, Math.min(VERSION_STEP_MS, remainingMs));
  if (step === 'fetch') return Math.max(0, Math.min(FETCH_STEP_MS, remainingMs));
  return Math.max(0, Math.min(PLUGIN_STEP_MS, remainingMs));
}

/**
 * The marketplace checkouts the plugin manager keeps (where `orbit update` and `orbit setup` find the clone), first the
 * CLAUDE_CONFIG_DIR profile's, then the default ~/.claude: `<dir>/plugins/marketplaces/<mp>`.
 */
export function cloneDirs(mp = 'orbit') {
  const configDir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
  return [...new Set([join(configDir, 'plugins', 'marketplaces', mp), join(homedir(), '.claude', 'plugins', 'marketplaces', mp)])];
}

/**
 * §38 X9 (W15 step 4's order, from the CLI's side): the marketplace clone's uplink/cli, or null. First each plugins root's
 * known_marketplaces.json `installLocation` for `mp` (the CLAUDE_CONFIG_DIR profile's, then ~/.claude's), then cloneDirs(). A
 * candidate counts when its uplink/cli/package.json is there.
 */
export function cloneCli(mp = 'orbit') {
  return cloneSource(mp)?.cli ?? null;
}

/**
 * t-1765 (NIT-1, the manager's ruling 12-12): the env of `orbit update`'s two `claude plugin` steps, on top of this process's env.
 * The default folder (~/.claude): CLAUDE_CONFIG_DIR unset (as `env -u CLAUDE_CONFIG_DIR`; on win32 the key is dropped whatever
 * its case), so Claude Code keeps its ~/.claude.json, and CCS_SHIM_BYPASS=1, so a ccswitch shim doesn't reroute the step to its
 * profile. Any other folder: CLAUDE_CONFIG_DIR=<that folder>, as t-1720 set it.
 */
export function pluginEnv(configDir, c = {}, env = process.env, home = homedir()) {
  const norm = (p) => { const r = resolve(p); return c.win ? r.toLowerCase().replace(/[\\/]+$/, '') : r.replace(/\/+$/, ''); };
  const out = { ...env };
  // win32's env is case-insensitive: the key goes in whatever case it was spelt, so only one remains (or none)
  for (const k of Object.keys(out)) if (k === 'CLAUDE_CONFIG_DIR' || (c.win && k.toUpperCase() === 'CLAUDE_CONFIG_DIR')) delete out[k];
  if (norm(configDir) !== norm(join(home, '.claude'))) return { ...out, CLAUDE_CONFIG_DIR: configDir };
  return { ...out, CCS_SHIM_BYPASS: '1' };
}

/**
 * cloneCli's find, with the Claude config folder it was found under (t-1720): the folder whose plugins/known_marketplaces.json
 * named it, or whose plugins/marketplaces/<mp> it is. `orbit update` runs its `claude plugin` steps with CLAUDE_CONFIG_DIR set to
 * that folder, so behind a profile switcher (a `claude` wrapper that sets another CLAUDE_CONFIG_DIR when none is set) the steps
 * reach the plugin manager that holds this clone. → { cli, configDir } or null.
 */
export function cloneSource(mp = 'orbit') {
  const configDir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
  const configs = [...new Set([configDir, join(homedir(), '.claude')])];
  const located = configs.map((cfg) => {
    try {
      const loc = JSON.parse(readFileSync(join(cfg, 'plugins', 'known_marketplaces.json'), 'utf8'))?.[mp]?.installLocation;
      return typeof loc === 'string' && loc ? { dir: loc, configDir: cfg } : null;
    } catch { return null; }
  }).filter(Boolean);
  const cloned = configs.map((cfg) => ({ dir: join(cfg, 'plugins', 'marketplaces', mp), configDir: cfg }));
  const seen = new Set();
  for (const c of [...located, ...cloned]) {
    if (seen.has(c.dir)) continue;
    seen.add(c.dir);
    const cli = join(c.dir, 'uplink', 'cli');
    if (existsSync(join(cli, 'package.json'))) return { cli, configDir: c.configDir };
  }
  return null;
}

/**
 * X9: the version to install. `--to <version>` as given (it must be x.y.z); else the latestVersion of a heartbeat made now with the
 * seat key (a 426 names it too). Never from the tags. → { to } or { exit: 1, line } (no seat, Mission Control out of reach, a bad
 * --to, or no latestVersion in the answer).
 */
export async function targetVersion(args, { seat = readSeat(), timeoutMs = 10_000 } = {}) {
  if (args.to !== undefined) {
    const to = String(args.to);
    return args.to !== true && VERSION_RE.test(to) ? { to } : { exit: 1, line: `orbit update: --to takes a version like 1.2.3${args.to === true ? '' : ` (got "${to}")`}.` };
  }
  if (!seat) return { exit: 1, line: 'orbit update: this device has no seat yet, so Mission Control can\'t say which version is the latest. Run /orbit:orbit-setup in Claude Code (or `orbit setup`), or pass --to <version>.' };
  let latest;
  try {
    latest = (await seatClient(seat, { timeoutMs }).call('heartbeat', { uplinkVersion: UPLINK_VERSION, state: 'idle' }))?.latestVersion;
  } catch (e) {
    if (e instanceof McError && e.status === 426) { // below the minimum: the refusal names the latest version too
      const b = typeof e.body === 'object' ? e.body?.error ?? e.body : {};
      latest = (b?.details ?? b ?? {})?.latestVersion;
    } else {
      return { exit: 1, line: `orbit update: Mission Control can't be reached (${splitLines(String(e.message ?? e)).pop()}), so the latest version isn't known. Try again later, or pass --to <version>.` };
    }
  }
  return typeof latest === 'string' && VERSION_RE.test(latest) ? { to: latest } : { exit: 1, line: 'orbit update: Mission Control didn\'t name a latest version. Try again later, or pass --to <version>.' };
}

/**
 * §35.2 step 2 (V69, M31 call 16): the person's own folder, `$ORBIT_HOME/npm` (by default ~/.orbit/npm). Setup installs the CLI there
 * when Node's global folder (`npm prefix -g`) can't be written without admin rights, and `orbit update` reinstalls it there when the
 * running `orbit` lives there. An absolute path (ORBIT_HOME resolved), never npm's own config.
 */
export function ownPrefix(env = process.env) {
  return resolve(env.ORBIT_HOME || join(homedir(), '.orbit'), 'npm'); // ORBIT_HOME as store.js orbitHome() reads it
}

/** Is `p` inside folder `dir` (both by their real paths)? False when either doesn't exist. */
export function insideDir(dir, p) {
  let d, q;
  try { d = realpathSync(dir); q = realpathSync(p); } catch { return false; }
  const rel = relative(d, q);
  return !(rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel));
}

/** V69: does the running CLI (`cliRoot`, this copy's folder) live in the person's own folder? Then `orbit update` installs there. */
export function runsFromOwnFolder(cliRoot = CLI_ROOT) {
  return insideDir(ownPrefix(), cliRoot);
}

/**
 * §35.2 step 2 (M31 call 6; M32 call 15; V69): install the CLI at `dir` (an uplink/cli folder) AS A COPY, never a link: `npm pack
 * --ignore-scripts` it into a temporary folder (no package script runs while packing), then `npm install -g --no-audit --no-fund
 * [--prefix <prefix>] <the .tgz>`, so its dependencies land under that prefix (Node's global folder, or with `prefix` the person's
 * own folder) and a later `orbit watch` can load firebase. Never `sudo`, never `npm config set`. Both steps share `timeoutMs`.
 * ORBIT_SETUP_NPM_CMD replaces the pair (tests: a stub that records its call; it is run by the shell with ORBIT_SETUP_CLI_DIR set to
 * `dir`, and ORBIT_SETUP_PREFIX to `prefix` when one is given; W6e: it keeps `shell: true`, and no win32 run uses it).
 * → { ok, out, status, timedOut }. npm runs through platform.js runNpm (W6a: on win32 node + npm-cli.js, no shell); `o` is
 * platform.js's context (a test's fake platform, runner and fs) plus `readdir`.
 */
export function installCli(dir, timeoutMs, { prefix } = {}, o = {}) {
  const c = platformCtx(o);
  const readdir = o.readdir ?? readdirSync;
  const deadline = Date.now() + timeoutMs;
  const left = () => deadline - Date.now();
  if (process.env.ORBIT_SETUP_NPM_CMD) {
    const env = { ...process.env, ORBIT_SETUP_CLI_DIR: dir };
    if (prefix) env.ORBIT_SETUP_PREFIX = prefix; else delete env.ORBIT_SETUP_PREFIX;
    const r = spawnSync(process.env.ORBIT_SETUP_NPM_CMD, { shell: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: timeoutMs, env });
    const timedOut = r.error?.code === 'ETIMEDOUT';
    return { ok: r.status === 0 && !timedOut, out: timedOut ? `timed out after ${Math.round(timeoutMs / 1000)} s` : ((r.stdout ?? '') + (r.stderr ?? '')).trim(), status: r.status, timedOut };
  }
  const tmp = c.mkdtemp(c.path.join(tmpdir(), 'orbit-pack-'));
  try {
    const pack = npm(['pack', dir, '--ignore-scripts', '--pack-destination', tmp, '--silent'], left(), c);
    const tgz = readdir(tmp).find((f) => f.endsWith('.tgz'));
    if (!pack.ok || !tgz) return { ok: false, out: `npm pack failed: ${splitLines(pack.out).pop() || 'no .tgz'}`, status: pack.status, timedOut: /timed out/.test(pack.out) };
    const inst = npm(['install', '-g', '--no-audit', '--no-fund', ...(prefix ? ['--prefix', prefix] : []), c.path.join(tmp, tgz)], left(), c);
    return { ok: inst.ok, out: inst.out, status: inst.status, timedOut: /timed out/.test(inst.out) };
  } finally {
    c.rm(tmp, { recursive: true, force: true });
  }
}

/** W6a: npm with `args` and a timeout, through runNpm. → { ok, out, status, error }. */
function npm(args, timeoutMs, c) {
  if (timeoutMs < 1000) return { ok: false, skipped: true, out: 'skipped: no time left in the update budget', status: null, error: { code: 'skipped' } };
  const r = runNpm(args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: timeoutMs }, c);
  const timedOut = r.error?.code === 'ETIMEDOUT';
  const out = r.error?.code === 'no_npm' ? 'npm not found' : timedOut ? `timed out after ${Math.round(timeoutMs / 1000)} s` : ((r.stdout ?? '') + (r.stderr ?? '')).trim();
  return { ok: r.status === 0 && !timedOut, out, status: r.status, error: r.error };
}

function sh(cmd, args, timeoutMs, env) {
  if (timeoutMs < 1000) return { ok: false, skipped: true, out: 'skipped: no time left in the update budget', status: null, error: { code: 'skipped' } };
  const r = spawnSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: timeoutMs, ...(env && { env }) });
  const timedOut = r.error?.code === 'ETIMEDOUT';
  return { ok: r.status === 0 && !timedOut, out: timedOut ? `timed out after ${Math.round(timeoutMs / 1000)} s` : ((r.stdout ?? '') + (r.stderr ?? '')).trim(), status: r.status, error: r.error };
}

/** W6c: claude with `args` and a timeout, through runClaude (win32: the .exe by its path, a .cmd through cmd.exe). → as sh(). */
function claude(args, timeoutMs, c, env) {
  if (timeoutMs < 1000) return { ok: false, skipped: true, out: 'skipped: no time left in the update budget', status: null, error: { code: 'skipped' } };
  const r = runClaude(args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: timeoutMs, ...(env && { env }) }, c);
  const timedOut = r.error?.code === 'ETIMEDOUT';
  const out = r.error?.message && !timedOut ? r.error.message : timedOut ? `timed out after ${Math.round(timeoutMs / 1000)} s` : ((r.stdout ?? '') + (r.stderr ?? '')).trim();
  // "claude not found on PATH" (W6c) is the step's words, not a code
  return { ok: r.status === 0 && !timedOut, out, status: r.status, error: r.error?.code === 'no_claude' || r.error?.code === 'bad_arg' ? undefined : r.error };
}

/** A step's failure, as the last line of its output (W7), or its error code. */
const why = (r) => r.error?.code ?? splitLines(r.out).pop();

/**
 * `orbit update`. POSIX as 0.13.0. §37 W24, on win32: claude through runClaude (W6c; the marketplace name from config.json); npm
 * through runNpm (W6a, installCli); W10's folder, npm's global prefix (never --prefix, no own folder), asked once with `npm prefix
 * -g` before the install step, from the same budget; the version step runs that folder's orbit.js with Node (W6b), and says so when
 * the prefix couldn't be told. `o` is platform.js's context (a test's platform, runner and fs).
 */
export async function run(argv = [], o = {}) {
  if (process.env.ORBIT_UPDATE_CMD) {
    const r = spawnSync(process.env.ORBIT_UPDATE_CMD, { shell: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: UPDATE_BUDGET_MS });
    process.stdout.write(r.stdout ?? '');
    process.stderr.write(r.stderr ?? '');
    return r.status ?? 1;
  }
  // X9: the version first; nothing runs for a version that isn't above this one (never a downgrade)
  const target = await (o.targetVersion ?? targetVersion)(parseArgs(argv, {}));
  if (target.exit) { console.log(target.line); return target.exit; }
  const to = target.to;
  if (compareVersions(to, UPLINK_VERSION) <= 0) { console.log(`orbit update: up to date (Uplink ${UPLINK_VERSION}; the latest is ${to}).`); return 0; }
  const cfg = readConfig();
  const mp = cfg.marketplace || 'orbit';
  const plugin = `orbit@${mp}`;
  const steps = [`update to ${to}`];
  const deadline = Date.now() + (o.budgetMs ?? UPDATE_BUDGET_MS);
  const left = () => deadline - Date.now();
  const c = platformCtx(o);
  // §42 U17: on win32, the Claude app's own copies and which side this runs on, once, at the start (only with a package folder)
  const app = appCopies(c);
  const side = app.families.length ? storeSide(app.families, c) : null;
  const Fnpm = side?.side === 'app' ? appNpm(app.packages, side.family, c) : null;
  const found = (o.cloneSource ?? cloneSource)(mp);
  const clone = found?.cli ?? null;
  let mu = { ok: true }, pu = { ok: true }, fetched = null;
  if (clone) { // as before 0.13.2
    // t-1720: both steps reach the config folder the clone was found under, on top of this process's env (win32 too), so a
    // profile switcher's `claude` reaches the plugin manager that holds it. t-1765 (NIT-1, the manager's ruling): see pluginEnv
    const penv = pluginEnv(found.configDir, c);
    mu = c.win ? claude(['plugin', 'marketplace', 'update', mp], stepTimeout('plugin', left()), c, penv) : sh('claude', ['plugin', 'marketplace', 'update', mp], stepTimeout('plugin', left()), penv);
    steps.push(`marketplace ${mp}: ${mu.ok ? 'updated' : `failed (${why(mu)})`}`);
    pu = c.win ? claude(['plugin', 'update', plugin], stepTimeout('plugin', left()), c, penv) : sh('claude', ['plugin', 'update', plugin], stepTimeout('plugin', left()), penv);
    steps.push(`plugin ${plugin}: ${pu.ok ? 'updated (restart the session to load it)' : `failed (${why(pu)})`}`);
  } else { // X9: a synced plugin (no clone) updates through claude.ai
    steps.push(`plugin ${plugin}: no marketplace clone on this device (a plugin added in the Claude app updates through claude.ai)`);
  }
  // §42 U18: the clone is the CLI's source only at `to`; otherwise (and with no clone) the source copy at `to`
  const held = clone ? cloneVersion(clone) : null;
  const useClone = clone !== null && held === to;
  if (!useClone) {
    if (clone) steps.push(`clone ${clone}: holds ${held ?? 'no readable version'}, not ${to}, so the CLI comes from the copy of ${to}`);
    const ft = stepTimeout('fetch', left());
    fetched = ft < 1000 ? { ok: false, code: 'skipped', message: 'skipped: no time left in the update budget' } : (o.ensureCopy ?? fetchCopy)(to, { timeoutMs: ft }, o);
    steps.push(`copy ${to}: ${fetched.ok ? `${fetched.fetched ? 'fetched' : 'already there'} (${fetched.dir})` : `failed (${splitLines(fetched.message ?? '').pop() || fetched.code})`}`);
  }
  const cliDir = useClone ? clone : (fetched?.ok ? join(fetched.dir, 'uplink', 'cli') : null);
  // V69: where the running orbit lives: the person's own folder when it runs from there, else Node's global folder (no --prefix).
  // W10, W24: on win32 always npm's global folder, never --prefix; `npm prefix -g` says where it is, once, before the install.
  const prefix = !c.win && runsFromOwnFolder() ? ownPrefix() : undefined;
  let globalPrefix = null;
  let prefixFailed = null;
  if (c.win) {
    const t = stepTimeout('plugin', left()); // at most 15 s, from the same budget
    const pre = t < 1000 ? { status: null, error: { code: 'skipped' } } : runNpm(['prefix', '-g'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: t }, c);
    globalPrefix = pre.status === 0 ? splitLines((pre.stdout ?? '').trim()).filter(Boolean).pop() ?? null : null;
    if (!globalPrefix) {
      const code = pre.error?.code;
      prefixFailed = code === 'no_npm' ? 'npm not found' : code === 'ETIMEDOUT' ? `timed out after ${Math.round(t / 1000)} s` : code === 'skipped' ? 'skipped: no time left in the update budget'
        : splitLines((pre.stderr ?? '').trim()).filter(Boolean).pop() || `exit ${pre.status ?? code}`;
    }
  }
  let installed = false;
  const appDataKey = Object.keys(c.env).find((k) => k.toUpperCase() === 'APPDATA');
  const appDataNpm = c.win && appDataKey && c.env[appDataKey] ? c.path.join(c.env[appDataKey], 'npm') : null;
  const intoApp = !!(Fnpm && globalPrefix && appDataNpm && globalPrefix.toLowerCase() === appDataNpm.toLowerCase()); // U17
  let mkdirError = null;
  const made = (dir) => { try { c.mkdir(dir); return true; } catch (e) { mkdirError = e.code ?? e.message; return false; } };
  if (cliDir && Fnpm && !globalPrefix) { // U17: inside the app, an install with no prefix would write the real %APPDATA%\npm
    steps.push(`cli from ${cliDir}: not installed: npm prefix -g failed (${prefixFailed}), and inside the Claude app an install without it would write the real %APPDATA%\\npm. Fix: run /orbit:orbit-update in Claude Code`);
  } else if (cliDir && intoApp && !c.isDir(Fnpm) && !made(Fnpm)) { // U15: the app's own folder can't be made: no install, the steps go on
    // W11's words for that folder, with --cli-only's ending: /orbit:orbit-update would fail at the same mkdir
    steps.push(`cli from ${cliDir}: not installed: the Claude app's own copy of %APPDATA%\\npm, ${Fnpm}, couldn't be made (${mkdirError}). Fix: ${cliOnlyFix(globalNotWritableWords(Fnpm))}`);
  } else if (cliDir) {
    const budget = stepTimeout('npm', left());
    const ni = budget < 1000 ? { ok: false, out: 'skipped: no time left in the update budget' } : installCli(cliDir, budget, { prefix: intoApp ? Fnpm : prefix }, o); // a copy, from 0.13.0 (§35.2)
    installed = ni.ok;
    const where = intoApp ? `${Fnpm}, the Claude app's own copy of %APPDATA%\\npm` : prefix ?? globalPrefix;
    steps.push(`cli from ${cliDir}: ${ni.ok ? `installed (a copy)${where ? ` in ${where}` : ''}` : `failed (${splitLines(ni.out).pop()})`}`);
  } else { // the fetch didn't finish; no session start installs any more (§42 U7, U19)
    steps.push(`cli: not installed (no copy of ${to}). Fix: check the network and run /orbit:orbit-update in Claude Code`);
  }
  // §42 U19: the orbit a new session runs (ORBIT_SESSION_PATH when set, else PATH; then the fallback folder), with --check-deps
  let versionOk = false;
  if (c.win && !globalPrefix) steps.push(`orbit --version now: unknown, npm prefix -g failed (${prefixFailed}) (was ${UPLINK_VERSION})`);
  else {
    const s = sessionOrbit(c);
    const vt = stepTimeout('version', left());
    if (!s) steps.push('orbit --version now: none, no orbit where a new session looks');
    else {
      const p = vt < 1000 ? { ok: false, version: '', last: 'skipped: no time left in the update budget' } : probeOrbit(s.file, vt, c);
      versionOk = p.ok && compareVersions(p.version, to) >= 0;
      steps.push(versionOk ? `orbit --version now: ${p.version}` : `orbit --version now: ${p.ok ? p.version : 'none'}, not ${to} (${s.file}${p.ok ? '' : `: ${p.last}`})`);
    }
  }
  // §42 U17, U14, U16: the side, then (from outside or an unknown side only) a note for each app copy below `to` or unreadable
  if (side) {
    steps.push(sideWords(side));
    if (side.side !== 'app') for (const x of app.copies) if (!x.version || compareVersions(x.version, to) < 0) steps.push(`Note: ${appCopyNote(x)}`);
  }
  console.log(steps.join('\n'));
  // §42 U19: 0 only when every step that ran succeeded (the plugin steps, the fetch, the install) and the version step passed; then
  // X4's pruning after a fetched copy (never the exit code)
  const ok = mu.ok && pu.ok && (useClone || !!fetched?.ok) && installed && versionOk;
  if (ok && fetched?.ok) (o.pruneCopies ?? pruneCopies)(to, o);
  return ok ? 0 : 1;
}

/** §42 U18: the version in a clone's uplink/cli/package.json when its name is @airportels/orbit-cli, else null. */
function cloneVersion(cliDir) {
  try {
    const pkg = JSON.parse(readFileSync(join(cliDir, 'package.json'), 'utf8'));
    return pkg?.name === '@airportels/orbit-cli' && typeof pkg.version === 'string' ? pkg.version : null;
  } catch {
    return null;
  }
}
