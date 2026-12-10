// Synchronous git plumbing helpers. Every call is `git -C <cwd> ...` with prompts off; nothing here pushes to a user's origin.
// §37 (v0.13.1): git runs by the absolute path PATH gives (W6d: platform.gitBin, never a bare `git`, so a git.exe in a repo's root
// never runs on Windows); its output splits on \r?\n (W7); a fetch or ls-remote also sets GCM_INTERACTIVE=0 (W26: Git Credential
// Manager never opens a window).
import { execFileSync } from 'node:child_process';
import { OrbitError } from './errors.js';
import { gitBin, splitLines } from './platform.js';

/** W26: the calls that may reach a remote, which Git Credential Manager must never answer with a window. */
const NO_GCM = new Set(['fetch', 'ls-remote']);

export const ORBIT_GIT_IDENTITY = {
  GIT_AUTHOR_NAME: 'Orbit Uplink',
  GIT_AUTHOR_EMAIL: 'uplink@orbit.invalid',
  GIT_COMMITTER_NAME: 'Orbit Uplink',
  GIT_COMMITTER_EMAIL: 'uplink@orbit.invalid',
};

export function git(cwd, args, { input, env, allowFail = false, maxBuffer = 256 * 1024 * 1024, timeout, platform } = {}) {
  // W6d: git's absolute path first, outside the try, so a missing git is no_git for every caller (allowFail ones too), with nothing
  // spawned; `platform` is platform.js's context (tests)
  const bin = gitBin(platform);
  try {
    const out = execFileSync(bin, args, {
      cwd,
      input,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...(NO_GCM.has(args[0]) && { GCM_INTERACTIVE: '0' }), ...env },
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      maxBuffer,
      ...(timeout && { timeout }),
    });
    return out.replace(/\r?\n$/, '');
  } catch (e) {
    if (allowFail) return null;
    const full = (e.stderr || e.stdout || e.message || '').toString().trim();
    const msg = splitLines(full).filter((l) => !/^hint:/.test(l)).slice(-3).join(' ') || splitLines(full).slice(-3).join(' ');
    const err = new OrbitError(`git ${args.slice(0, 2).join(' ')} failed: ${msg}`, { code: 'git_failed' });
    err.stderr = full;
    throw err;
  }
}

export function isGitRepo(dir) {
  return git(dir, ['rev-parse', '--is-inside-work-tree'], { allowFail: true }) === 'true';
}

export function repoRoot(dir) {
  return git(dir, ['rev-parse', '--show-toplevel']);
}

export function currentBranch(dir) {
  return git(dir, ['symbolic-ref', '--short', '-q', 'HEAD'], { allowFail: true });
}

export function isClean(dir) {
  return (git(dir, ['status', '--porcelain', '--untracked-files=no']) ?? '') === '';
}

// §60.8 (Uplink 0.21.7): `orbit send --to-repo` inside a clone of the target repo, and `orbit pull` on a repo task.
const GH_PART = '[A-Za-z0-9._-]{1,100}';
const GH_REMOTE_RES = [
  new RegExp(`^https://(?:[^@/]+@)?github\\.com/(${GH_PART})/(${GH_PART}?)(?:\\.git)?/?$`, 'i'), // HTTPS, user info dropped
  new RegExp(`^(?:ssh://)?git@github\\.com[:/](${GH_PART})/(${GH_PART}?)(?:\\.git)?/?$`, 'i'), // SSH: git@github.com:Owner/name.git, ssh://git@github.com/Owner/name
];
/** A GitHub remote URL (HTTPS or SSH) → "Owner/name" as written there; any other URL (another host, a local path) → null. */
export function githubRepoOf(url) {
  const s = typeof url === 'string' ? url.trim() : '';
  for (const re of GH_REMOTE_RES) {
    const m = re.exec(s);
    const name = m?.[2]?.replace(/\.git$/i, '');
    if (m && name && name !== '.' && name !== '..' && m[1] !== '.' && m[1] !== '..') return `${m[1]}/${name}`;
  }
  return null;
}
/** Two Owner/name repos are the same without regard to case (§51.1). */
export const sameRepo = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
/**
 * The GitHub repo `origin` names in the clone at `dir` ("Owner/name"), else null (no origin, or not GitHub). t-1256 (S1): read as
 * written in the config, never through `git remote get-url`, which applies url.<base>.insteadOf: a mirror or proxy rewrite of
 * github.com would hide which repo the clone is, and the clone checks would fail open. Fetches still go through `origin`. Its first
 * URL, the one `git remote` uses; GIT_CONFIG (git config's own --file) is dropped so it never stands in for the clone's config.
 */
export function originRepo(dir) {
  const urls = git(dir, ['config', '--get-all', 'remote.origin.url'], { allowFail: true, env: { GIT_CONFIG: undefined } });
  // t-1262 (S1): the written URL decides when it names GitHub (a mirror rewrite stays caught); a shorthand that isn't a GitHub URL
  // (gh:Owner/name under url.https://github.com/.insteadOf gh:) falls back to git's own expansion of it
  return githubRepoOf(splitLines(urls ?? '')[0]) ?? githubRepoOf(git(dir, ['remote', 'get-url', 'origin'], { allowFail: true }));
}
/**
 * The commits on HEAD that no `origin/*` ref holds (§60.8): read from this clone's own refs, never fetched. A detached HEAD is
 * read the same way. → { count, detached }; count 0 on an unborn HEAD.
 */
export function unpushedOnHead(dir) {
  if (git(dir, ['rev-parse', '--verify', '-q', 'HEAD^{commit}'], { allowFail: true }) === null) return { count: 0, detached: false };
  const count = Number(git(dir, ['rev-list', '--count', 'HEAD', '--not', '--remotes=origin']) || 0);
  return { count, detached: currentBranch(dir) === null };
}
