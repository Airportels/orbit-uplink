export class OrbitError extends Error {
  /** @param {string} message @param {{ code?: string, exitCode?: number, hint?: string }} [opts] */
  constructor(message, opts = {}) {
    super(message);
    this.name = 'OrbitError';
    this.code = opts.code ?? 'orbit_error';
    this.exitCode = opts.exitCode ?? 1;
    this.hint = opts.hint;
  }
}

/**
 * §27.1 (CONTRACT 0.11.0, M26): Mission Control's permission refusals, for every command. `not_allowed` (403, which replaces
 * `not_admin`) names the missing permission in `details.perm`; `target_not_admin` (409, transferOwnership) wants an admin. Older
 * servers' `not_admin` keeps the commands' own hints. → a hint, or undefined.
 */
export function permissionHint(code, body) {
  if (code === 'not_allowed') {
    const perm = body && typeof body === 'object' ? body.error?.details?.perm : undefined;
    return typeof perm === 'string' && perm ? `your role doesn't allow this (it needs ${perm}); ask someone who can change your role` : "your role doesn't allow this; ask someone who can change your role";
  }
  if (code === 'target_not_admin') return 'make them an admin first';
  return undefined;
}

/**
 * t-7564 (the UL-0223 review's NIT-6, as orbitctl's Object.hasOwn(FORMATION_WORDS, err.code)): a word table's entry for `key` (a
 * refusal code, a state, a method) by its own key only, so a key named as an Object.prototype name (constructor, toString) reads as
 * no entry, never as the prototype's function. → the entry, or undefined. Pure.
 */
export const wordsOf = (table, key) => ((typeof key === 'string' || typeof key === 'number') && Object.hasOwn(table, key) ? table[key] : undefined);

export class McError extends OrbitError {
  constructor(status, code, message, body) {
    super(message, { code: code ?? `http_${status}`, exitCode: 1, hint: permissionHint(code, body) });
    this.name = 'McError';
    this.status = status;
    this.body = body;
    // §75.5 (Uplink 0.21.18): the refusal's `details` (an object, else null), beside `status`, so a caller reads them without the body
    const d = body && typeof body === 'object' ? body.error?.details : undefined;
    this.details = d && typeof d === 'object' && !Array.isArray(d) ? d : null;
  }
}

/** `details.repos` of a §60 refusal (pick_repo, repo_only, orbiter_repo_only): the Owner/name strings, else []. */
export const reposOfDetails = (body) => {
  const r = body && typeof body === 'object' ? body.error?.details?.repos : undefined;
  return Array.isArray(r) ? r.filter((x) => typeof x === 'string' && x) : [];
};
/**
 * §60.3, §60.8 (Mission Control and Uplink 0.21.7): the hint for a send's refusal by where the Orbiter's work goes, for an Orbiter
 * send to the Factory (a no-repo send, --repo with --project) and for `--to-repo` alike. → a hint, or undefined for another code.
 */
export function workTargetHint(code, body, { orbiterId = 'the Orbiter', toRepo = false } = {}) {
  const repos = reposOfDetails(body);
  const named = repos.length ? repos.join(', ') : null;
  switch (code) {
    case 'repo_only': // a Factory pick to a repo_only Orbiter: this is the one the plan names
      return `${orbiterId} takes repo work only (Where work goes: repo only): send it to its repo with orbit send ${orbiterId} --to-repo${repos.length === 1 ? ` ${repos[0]}` : named ? ` <one of ${named}>` : ''}; nothing is uploaded`;
    case 'pick_repo':
      return `${orbiterId} has ${named ? `these repos you may use: ${named}` : 'several repos you may use'}: name one with --to-repo <Owner/name>`;
    case 'repo_only_no_repo':
      return `${orbiterId} takes repo work only and has no repo attached: ask for one on its Repos tab in the Console, or ask its holder to change Where work goes`;
    case 'factory_only':
      return toRepo ? `${orbiterId} sends all its work to the Factory (Where work goes: Factory only): send without --to-repo (a no-repo task), or with --repo <path> --project <name>, instead` : undefined;
    case 'repo_not_yours':
      return `only ${orbiterId}'s holder, the person who asked for that repo, or the owner may send work into it`;
    case 'repo_not_attached':
      return `that repo isn't attached to ${orbiterId}: ask for it on its Repos tab in the Console`;
    case 'after_not_same_repo':
      return '--after names one of your own repo tasks on the same repo';
    default:
      return undefined;
  }
}
