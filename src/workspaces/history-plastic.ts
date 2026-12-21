import { type CommitDetail, type CommitFile, type CommitInfo, type HistoryFilters, type LogOptions, type LogPage, MAX_DIFF_BYTES, MAX_FILE_DIFF_BYTES, MAX_LOG_PAGE } from './history.js';
import type { CmRunner } from './plastic.js';
import { DIFF_STATE, patchFileOf, branchWithSpace, headOf, patchCounts, serverBranches, shareableBranch, withoutBinaries } from './plastic-tasks.js';

/**
 * History for a Plastic project or task, in the shapes the History tab reads (history.ts): a
 * changeset's number is its hash, its owner the author. A straight line per branch: no merge links.
 */

/** Where the history is read: the folder (a task's, or the main folder), and the project's set worked-on branch. */
export interface PlasticPlace {
  readonly dir: string;
  readonly root: string;
  readonly workedOn?: string;
}

// A comment can run over several lines: each record ends with a mark of its own.
const END = '~~cs-end~~';
const FORMAT = `--format={changesetid}#{date}#{owner}#{branch}#{parent}#{comment}${END}`;
const DATE = "--dateformat=yyyy-MM-dd'T'HH:mm:ss";

/** `cm find changeset` output in FORMAT → changesets, each branch's newest marked with a branch pill. */
export function parseChangesets(out: string): CommitInfo[] {
  const seen = new Set<string>();
  const commits: CommitInfo[] = [];
  for (const record of out.split(END)) {
    const m = /^(\d+)#([^#]*)#([^#]*)#([^#]*)#(-?\d*)#([\s\S]*)$/.exec(record.replace(/^[\r\n]+/, ''));
    if (!m) continue;
    const [, id = '', date = '', owner = '', branch = '', parent = '', comment = ''] = m;
    const lines = comment.replace(/\r\n/g, '\n').trim().split('\n');
    const body = lines.slice(1).join('\n').trim();
    const first = branch && !seen.has(branch);
    if (branch) seen.add(branch);
    commits.push({
      hash: id,
      short: `cs:${id}`,
      parents: Number(parent) >= 0 && parent !== '' && parent !== id ? [parent] : [],
      author: { name: owner, email: owner.includes('@') ? owner : '' },
      date: Date.parse(date) || 0,
      subject: lines[0] ?? '',
      ...(body ? { body } : {}),
      refs: first ? [{ name: branch, kind: 'branch' as const }] : [],
    });
  }
  return commits;
}

const noBranch = (branch: string): Error => new Error(`There’s no branch called ${branch}`);

/** The `where` for a branch choice: "all" none, "current" the folder's branch, "default" the worked-on one. */
async function whereBranch(cm: CmRunner, at: PlasticPlace, choice: string): Promise<string> {
  if (choice === 'all') return '';
  const branch = choice === 'current' ? (await headOf(cm, at.dir)).branch : choice === 'default' ? (at.workedOn ?? (await headOf(cm, at.root)).branch) : choice;
  // On a changeset with no branch: every branch, as git shows a detached HEAD's history.
  if (!branch) return '';
  // A branch name enters cm's query: only names that can't close the quote.
  if (!shareableBranch(branch)) throw noBranch(branch);
  return `where branch='${branch}' `;
}

/** The most changesets a path search looks through, newest first. */
export const PATH_CHANGESETS = 500;

/**
 * The changesets that touched a file or folder of the folder (`cm history`, a folder's lists what changed under it), newest first.
 * shortcut: only a path as it is in the folder now, never part of a name (cm can't search names); the newest PATH_CHANGESETS.
 */
async function changesetsOfPath(cm: CmRunner, dir: string, raw: string): Promise<number[]> {
  const rel = raw.trim().replace(/\\/g, '/').replace(/^\.?\/+/, '').replace(/\/+$/, '');
  // A path starting with "-" would be read as an option.
  if (!rel || rel.startsWith('-')) throw noPath(raw);
  const out = await cm(dir, ['history', rel, '--format={changesetid}']).catch(() => {
    throw noPath(raw);
  });
  const ids = [...new Set(out.split(/\r?\n/).map((l) => l.trim()).filter((l) => /^\d+$/.test(l)).map(Number))];
  return ids.sort((a, b) => b - a).slice(0, PATH_CHANGESETS);
}

const noPath = (raw: string): Error => new Error(`There’s no file or folder ${raw.trim()} here. Type its path from the project’s folder, like scripts/player.gd`);

/** A page of changesets, newest first. The author filter runs on the page (cm can't match part of an owner). */
export async function plasticLog(cm: CmRunner, at: PlasticPlace, opts: LogOptions = {}): Promise<LogPage> {
  const limit = Math.max(1, Math.min(MAX_LOG_PAGE, Math.floor(opts.limit ?? 100)));
  const skip = Math.max(0, Number.parseInt(opts.before ?? '0', 10) || 0);
  let where = await whereBranch(cm, at, opts.branch || 'all');
  if (opts.path?.trim()) {
    const ids = await changesetsOfPath(cm, at.dir, opts.path);
    if (!ids.length) return { commits: [] };
    const touched = `(${ids.map((id) => `changesetid=${id}`).join(' or ')})`;
    where = where ? where.replace(/^where /, `where ${touched} and `) : `where ${touched} `;
  }
  const out = await cm(at.dir, ['find', 'changeset', `${where}order by changesetid desc limit ${limit + 1} offset ${skip}`, FORMAT, DATE, '--nototal']);
  const all = parseChangesets(out);
  const author = opts.author?.trim().toLowerCase();
  const page = all.slice(0, limit).filter((c) => !author || c.author.name.toLowerCase().includes(author));
  return { commits: page, ...(all.length > limit ? { next: String(skip + limit) } : {}) };
}

/** One changeset → its header; undefined when the server has no such changeset. */
async function changeset(cm: CmRunner, dir: string, hash: string): Promise<CommitInfo | undefined> {
  if (!/^\d{1,10}$/.test(hash)) throw new Error(`There’s no changeset ${hash.slice(0, 12)} here`);
  return parseChangesets(await cm(dir, ['find', 'changeset', `where changesetid=${hash}`, FORMAT, DATE, '--nototal']))[0];
}

/** `cm patch` split per file, keyed by its path ("a/x" → "x"). */
function splitPatch(patch: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const part of patch.split(/^(?=diff -)/m)) {
    const file = patchFileOf(part.split(/\r?\n/, 1)[0] ?? '');
    if (file) out.set(file.trim(), part);
  }
  return out;
}

/** One changeset: its comment, files (`cm diff cs:N`) with +/− and diffs (`cm patch cs:N`, binaries cut out), against its parent. */
export async function plasticCommit(cm: CmRunner, dir: string, hash: string): Promise<CommitDetail> {
  const commit = await changeset(cm, dir, hash);
  if (!commit) throw new Error(`There’s no changeset ${hash} here`);
  // Never two specs or a path for cm diff: that opens its Diff window.
  const [listed, raw] = await Promise.all([cm(dir, ['diff', `cs:${hash}`, '--format={status}|{path}']), cm(dir, ['patch', `cs:${hash}`]).then((p) => p, () => undefined)]);
  const patch = raw === undefined ? '' : withoutBinaries(raw);
  const counts = patchCounts(patch);
  const parts = splitPatch(patch);
  let budget = MAX_DIFF_BYTES;
  // The patch couldn't be read (over CM_OUTPUT_CAP, where cm is stopped, raw binaries and all): the files still show.
  let truncated = raw === undefined;
  const files: CommitFile[] = [];
  for (const line of listed.split(/\r?\n/)) {
    const m = /^([ACDM])\|"?(.+?)"?$/.exec(line.trim());
    if (!m) continue;
    const file = m[2]!.replace(/\\/g, '/').replace(/^\//, '');
    const part = parts.get(file);
    const binary = part?.includes('(a binary file: not shown)') ?? false;
    const fits = part !== undefined && !binary && part.length <= MAX_FILE_DIFF_BYTES && part.length <= budget;
    if (part && !binary && !fits) truncated = true;
    if (fits) budget -= part.length;
    files.push({ path: file, ...(binary ? { added: 0, removed: 0, binary: true } : (counts.get(file) ?? { added: 0, removed: 0 })), state: DIFF_STATE[m[1]!] as CommitFile['state'],...(fits ? { diff: part } : {}) });
  }
  return { commit, files, ...(commit.parents[0] ? { against: commit.parents[0] } : {}), ...(truncated ? { truncated: true } : {}) };
}

/** History's filter choices on Plastic: the server's branches and recent owners; no tags. */
export async function plasticFilters(cm: CmRunner, dir: string): Promise<HistoryFilters> {
  const [head, branches, owners] = await Promise.all([
    headOf(cm, dir).catch(() => undefined),
    serverBranches(cm, dir),
    cm(dir, ['find', 'changeset', `order by changesetid desc limit ${MAX_LOG_PAGE}`, '--format={owner}', '--nototal']).catch(() => ''),
  ]);
  const count = new Map<string, number>();
  for (const o of owners.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) count.set(o, (count.get(o) ?? 0) + 1);
  const authors = [...count].sort((a, b) => b[1] - a[1]).map(([name, commits]) => ({ name, email: name.includes('@') ? name : '', commits }));
  return { ...(head?.branch ? { current: head.branch } : {}), branches, remotes: [], tags: [], authors, plastic: true };
}

/** The branch changeset `hash` is on, for a task started from it; refused for a name cm can't take back. */
export async function changesetBranch(cm: CmRunner, dir: string, hash: string): Promise<string> {
  const c = await changeset(cm, dir, hash);
  const branch = c?.refs[0]?.name;
  if (!branch) throw new Error(`There’s no changeset ${hash} here`);
  if (!shareableBranch(branch)) throw new Error(branchWithSpace(branch));
  return branch;
}
