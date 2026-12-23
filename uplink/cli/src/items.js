// The person's inbox items (CONTRACT §20, v0.8.0, M23): shared by `orbit inbox`, `orbit answer` and `orbit clear`.
// Items are person calls (`listItems`, `answerItem`, `clearItem`) with the ID token from `orbit login`; a seat key cannot read them.
// Nothing here answers anything on its own: `orbit answer` is the person's (§20.4, the plugin's guidance).
// §53.1, §53.4 (v0.16.0): a `stuck` item (a blocked report without an ask) shows the Orbiter's need with `orbit steer` and `orbit
// cancel`; a block's own item (`block: true`) never suggests `orbit clear` (Mission Control refuses it: task_stuck).
// §56.9 R19 (t-1742): a finished Formation run's result reaches its sender as an FYI (formation.kind "result", its taskId, the run's
// Console link); `orbit inbox` lists those in its default view as result rows (listRunResults, formatResults), --fyi or not.
// §73.4, §73.7 (Mission Control 0.21.15, t-1801): a run that lands (a merge of its PR, or a push to the default branch) puts a landing
// FYI in the sender's and the managers' inboxes (formation.kind "landed" and its `landed` block): `orbit inbox` lists those beside the
// results (listRunFyis, formatLandings) with the repo, the PR, the sha (12) and the method, and formatItem shows the same line.
// t-2066 (V955, Mission Control 0.21.15 after t-1895): `landed.method` is null for auto or a person's merge, and `landed.why` says who
// merged (orbitctl or a person): the line drops the method words when it is null (never "?") and ends with the why when there is one.
// An older Mission Control's FYI (a method always, no why) shows exactly as before.
import { McError, wordsOf } from './errors.js';

export const ITEM_KINDS = ['go', 'decision', 'action', 'wake', 'alert', 'fyi'];
/** §53.1: Mission Control 0.16.0's kind for a blocked report without an ask. Asked for by name only with a fallback (0.15.0 refuses it). */
export const STUCK = 'stuck';
const ID_RE = /^[a-z0-9-]+$/;

/** Hints for the §20 error codes (and the §17.1 gate), attached to an McError that has none. */
export const ITEM_HINTS = {
  not_registered: 'run: orbit login',
  not_in_station: 'run: orbit login, or name the station with --station',
  not_found: 'that id is not one of your items: see orbit inbox',
  already_answered: 'it was answered already (by you, in the Console, or by your seat\'s note): see orbit inbox',
  item_closed: 'it is no longer open (answered, cleared or expired): see orbit inbox',
  not_answerable: 'a wake, alert or fyi is cleared, not answered: orbit clear <itemId>',
  not_clearable: 'a go or a decision is answered, not cleared: orbit answer <itemId> <optionId | "text">',
  bad_answer: 'see the item\'s options in orbit inbox; a text answer only where it says "or answer in text"',
  use_unstick: 'a stuck item takes no answer: orbit steer <taskId> "<words>", or orbit cancel <taskId> (see orbit inbox)', // §53.1
};

export function withItemHints(e) {
  if (e instanceof McError && wordsOf(ITEM_HINTS, e.code) && !e.hint) e.hint = wordsOf(ITEM_HINTS, e.code);
  return e;
}

/** An item's options with the recommended one first (MC already requires that; kept here so the display never depends on it). */
export const orderedOptions = (item) => {
  const opts = item.options ?? [];
  return [...opts.filter((o) => o.recommended), ...opts.filter((o) => !o.recommended)];
};

const when = (iso) => (iso ? iso.replace('T', ' ').slice(0, 16) + 'Z' : '');
const fromOf = (item) => (item.from?.system ? 'Mission Control' : item.from?.seatId ?? item.from?.personUid ?? '?');

/** One item as lines: the header, then why / blocks / effect, then the options (recommended first, marked) or how to close it. */
export function formatItem(item) {
  const lines = [`${item.id}  ${item.kind.padEnd(8)}  ${item.taskId ?? '-'}  "${item.title}"  from ${fromOf(item)}  ${when(item.createdAt)}${item.state !== 'open' ? `  [${item.state}]` : ''}`];
  if (item.why) lines.push(`        why: ${item.why}`);
  if (item.blocks) lines.push(`        blocks: ${item.blocks}`);
  if (item.effect) lines.push(`        effect: ${item.effect}`);
  if (isLanding(item)) lines.push(`        landed: ${landedWords(item.landed)}`); // §73.7
  const opts = orderedOptions(item);
  if (opts.length) {
    const w = Math.max(...opts.map((o) => o.id.length));
    lines.push('        options:');
    for (const o of opts) lines.push(`          ${o.recommended ? '*' : ' '} ${o.id.padEnd(w)}  ${o.label}${o.recommended ? ' (recommended)' : ''}${o.effect ? ` · ${o.effect}` : ''}`);
  }
  if (item.state === 'open') {
    const unstick = item.taskId ? [`        steer: orbit steer ${item.taskId} "…"`, `        or cancel: orbit cancel ${item.taskId}`] : [];
    if (item.kind === STUCK) lines.push(...unstick); // §53.1: no answer, no clear: the sender steers or cancels
    else if (item.kind === 'go' || item.kind === 'decision') {
      const how = [opts.length ? '<optionId>' : null, item.allowText ? '"text"' : null].filter(Boolean).join(' | ');
      lines.push(`        answer: orbit answer ${item.id} ${how}${item.allowText && opts.length ? '   (or answer in text)' : ''}`);
      if (item.block) lines.push(...unstick);
    } else if (item.kind === 'action') {
      lines.push(`        when done: orbit answer ${item.id}${item.block ? '' : `   (or orbit clear ${item.id})`}`); // a block's item: no clear (§53.1)
      if (item.block) lines.push(...unstick);
    } else if (item.block) lines.push(...unstick);
    else lines.push(`        clear: orbit clear ${item.id}`);
  }
  return lines;
}

export function formatItems(items, { more = false, fyi = false, mark = () => '' } = {}) {
  if (!items.length) return [`no open items${fyi ? '' : ' (FYIs: orbit inbox --fyi)'}`];
  const lines = [`open items (${items.length}${more ? '+' : ''}), most urgent first${fyi ? ', FYIs last' : ''}:`];
  for (const it of items) { const [first, ...rest] = formatItem(it); lines.push(`${mark(it)}${first}`, ...rest); } // §52.7: another identity's, marked
  if (more) lines.push('… more open items than shown: orbit inbox --items-limit 100, or the Console\'s Inbox');
  return lines;
}

/**
 * One page of the caller's items (listItems: open, no FYI unless `fyi`). → { items, handles, next? }. With `fyi` it names every kind,
 * `stuck` too (§53.1); a Mission Control older than 0.16.0 refuses that kind (400), and then it asks again without it.
 */
export async function listMyItems(mc, stationId, { fyi = false, limit = 50, cursor } = {}) {
  const ask = (kinds) => mc.call('listItems', { stationId, ...(kinds && { kinds }), limit, ...(cursor && { cursor }) });
  if (!fyi) return ask(null);
  try {
    return await ask([...ITEM_KINDS, STUCK]);
  } catch (e) {
    if (e instanceof McError && e.status === 400) return ask(ITEM_KINDS);
    throw e;
  }
}

/** The caller's open item `itemId`, looked up through listItems (every kind, every page), or null. */
export async function findOpenItem(mc, stationId, itemId) {
  let cursor;
  for (let page = 0; page < 20; page++) {
    const r = await mc.call('listItems', { stationId, kinds: ITEM_KINDS, limit: 100, ...(cursor && { cursor }) });
    const hit = (r.items ?? []).find((i) => i.id === itemId);
    if (hit) return hit;
    if (!r.next) return null;
    cursor = r.next;
  }
  return null;
}

/**
 * What `orbit answer <itemId> [answer]` sends (answerItem's body without itemId), from the item when it is known (open), else from
 * the answer's shape (an id-like word is an optionId, anything else text; Mission Control then decides: 404, already_answered, …).
 * `force` = 'option' | 'text' from --option / --text. Throws { usage } for an answer the item cannot take.
 */
export function answerBody(item, answer, force) {
  const usage = (m) => Object.assign(new Error(m), { exitCode: 2 });
  if (force === 'option') return { optionId: answer };
  if (force === 'text') return { text: answer };
  if (!item) {
    if (answer === undefined) return {};
    return ID_RE.test(answer) && answer.length <= 40 ? { optionId: answer } : { text: answer };
  }
  const ids = (item.options ?? []).map((o) => o.id);
  if (item.kind === 'action') {
    if (answer === undefined || answer === 'done') return {};
    throw usage(`${item.id} is an action: it takes no answer. When it is done: orbit answer ${item.id}`);
  }
  if (item.kind !== 'go' && item.kind !== 'decision') throw usage(`${item.id} is a ${item.kind}: it is cleared, not answered. Run: orbit clear ${item.id}`);
  if (answer === undefined) throw usage(`${item.id} needs an answer: ${[ids.length ? `one of ${ids.join(', ')}` : null, item.allowText ? 'a "text" answer' : null].filter(Boolean).join(', or ')}`);
  if (ids.includes(answer)) return { optionId: answer };
  if (item.allowText) return { text: answer };
  throw usage(`"${answer}" is not an option of ${item.id}: one of ${ids.join(', ')}`);
}

/** §56.9 R19: the run-result FYI (an open fyi whose formation.kind is "result" and that names the result task). */
export const isRunResult = (it) => it?.kind === 'fyi' && it.formation?.kind === 'result' && typeof it.taskId === 'string' && it.taskId !== '';
/** §73.7: the landing FYI (a fyi whose formation.kind is "landed", with its `landed` block). */
export const isLanding = (it) => it?.kind === 'fyi' && it.formation?.kind === 'landed' && !!it.landed && typeof it.landed === 'object';
const METHOD_WORDS = { merge: 'merge commit', squash: 'squash', rebase: 'rebase', push_main: 'pushed to the default branch' };
/** One line of words from Mission Control's text: whitespace runs (newlines included) to one space, trimmed. */
const oneLine = (v) => String(v).replace(/\s+/g, ' ').trim();
/**
 * A landing's repo, PR, sha (12), method and who merged, in one line. t-2066 (V955): a null method (auto, or a person's merge) adds no
 * method words, never "?"; `why` (who merged) is added when there is one.
 */
export function landedWords(l) {
  const sha = typeof l?.sha === 'string' ? l.sha.slice(0, 12) : '?';
  const method = l?.method === null || l?.method === undefined ? null : wordsOf(METHOD_WORDS, l.method) ?? oneLine(l.method);
  const why = typeof l?.why === 'string' && oneLine(l.why) ? oneLine(l.why) : null;
  return `${l?.repo ?? '?'} · ${l?.prUrl ? `PR ${l.prUrl}` : 'no PR'} · ${sha}${method ? ` · ${method}` : ''}${why ? ` · ${why}` : ''}${l?.allowed === false ? " · the run's settings didn't allow it" : ''}`;
}

/**
 * §56.9 R19 (t-1742): the caller's open run-result FYIs, newest first: listItems' FYIs, every page (100 a page; at most RESULT_PAGES
 * pages), kept to the result ones (isRunResult, isLanding: the caller's filter stays, whatever the server answers).
 * §74.2 (Uplink 0.21.17): each page also asks `formationKinds: ["result", "landed"]`. Mission Control 0.21.16 answers the run rows
 * alone, newest first, usually in one page; an older one ignores the key and pages every FYI as before (oldest first, §20.4): the
 * rows are the same either way.
 * §74.4.2: a page that fails or passes the client's limit stops the read and keeps the FYIs read before it:
 * → { items, error } (error null, or { page (1-based), code (Mission Control's code, or "timeout"), cause (the error) }).
 * t-2910 (t-2896 NIT-4): RESULT_PAGES pages read with a `next` still to follow is said too: error { code: "cap", pages }.
 * → [{ itemId, taskId, runId, formation: { id, name }, title, why, link, createdAt }] (listRunResults; listRunFyis adds landings).
 */
export const RESULT_PAGES = 20;
export const RUN_FORMATION_KINDS = Object.freeze(['result', 'landed']);
async function openFyis(mc, stationId) {
  const all = [];
  let cursor;
  let error = null;
  for (let page = 0; page < RESULT_PAGES; page++) {
    let r;
    try {
      r = await mc.call('listItems', { stationId, kinds: ['fyi'], formationKinds: [...RUN_FORMATION_KINDS], limit: 100, ...(cursor && { cursor }) });
    } catch (e) {
      error = { page: page + 1, code: e?.timedOut ? 'timeout' : (e?.code ?? 'error'), cause: e };
      break;
    }
    all.push(...(r?.items ?? []));
    if (!r?.next) break;
    cursor = r.next;
    if (page === RESULT_PAGES - 1) error = { code: 'cap', pages: RESULT_PAGES }; // more pages than it reads
  }
  return { items: all.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0)), error };
}
const rowOf = (it) => ({ itemId: it.id, taskId: it.taskId ?? null, runId: it.formation.runId ?? null, formation: { id: it.formation.id ?? null, name: it.formation.name ?? null }, title: it.title, why: it.why ?? null, link: it.link ?? null, createdAt: it.createdAt ?? null });
/**
 * The result rows; a failed page throws its error, as before §74.4.2 (only the inbox shows a partial read: listRunFyis). The cap
 * throws nothing (the rows read, as before). t-2910 (t-2896 NIT-1): kept, with its rethrow pinned (test/inbox-reads.test.mjs).
 */
export async function listRunResults(mc, stationId) {
  const { items, error } = await openFyis(mc, stationId);
  if (error?.cause) throw error.cause;
  return items.filter(isRunResult).map(rowOf);
}
/**
 * §56.9 R19 and §73.7: the result FYIs and the landing FYIs (each newest first, + `landed`), from one read of the open FYIs.
 * §74.4.2: + `error` ({ page, code }) when a page failed: the rows are those read before it.
 */
export async function listRunFyis(mc, stationId) {
  const { items: all, error } = await openFyis(mc, stationId);
  return {
    results: all.filter(isRunResult).map(rowOf),
    landings: all.filter(isLanding).map((it) => ({ ...rowOf(it), landed: { ...it.landed } })),
    ...(error && { error: error.code === 'cap' ? { code: 'cap', pages: error.pages } : { page: error.page, code: error.code } }),
  };
}
/** §74.4.2: the line above a partial read's run rows (t-2910: the cap's own words). */
export const runsErrorLine = (e) => (e.code === 'cap' ? `run results: not all read (more than ${e.pages} pages)` : `run results: not all read (page ${e.page}: ${e.code})`);
/** §73.7: the landing rows: the run, its Formation, then the repo, the PR, the sha (12), the method and who merged (landedWords). */
export function formatLandings(landings) {
  if (!landings.length) return [];
  const lines = [`runs landed (${landings.length}): a Formation run merged its PR or pushed the default branch`];
  for (const l of landings) {
    lines.push(`${l.taskId ?? '-'}  landed  run ${l.runId ?? '?'}${l.formation.name ? ` of ${l.formation.name}` : ''}  "${l.title}"  ${when(l.createdAt)}`);
    lines.push(`        ${landedWords(l.landed)}${l.link ? `   the run: the Console's ${l.link}` : ''}`);
    lines.push(`        clear: orbit clear ${l.itemId}`);
  }
  return lines;
}

/** The result rows: the task, the run and its Formation, then how to bring it home (orbit pull), where to accept it, and the run's page. */
export function formatResults(results) {
  if (!results.length) return [];
  // t-1837 (R19 NIT-4): a run ends done or failed (56.4), and its title says which ("… finished …" or "… failed …"); never "finished"
  const lines = [`run results (${results.length}): a Formation run you sent has ended (its title says finished or failed)`];
  for (const r of results) {
    lines.push(`${r.taskId}  result  run ${r.runId ?? '?'}${r.formation.name ? ` of ${r.formation.name}` : ''}  "${r.title}"  ${when(r.createdAt)}`);
    lines.push(`        get the work: orbit pull ${r.taskId}   accept it on the Desk${r.link ? `   the run: the Console's ${r.link}` : ''}`);
    lines.push(`        clear: orbit clear ${r.itemId}`);
  }
  return lines;
}
