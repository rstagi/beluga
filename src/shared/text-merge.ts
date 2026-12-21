/**
 * A small line differ and three-way merge, for Plastic projects (no git to ask): a file's diff
 * against its task's base in git's unified form, and conflict markers written into a file when a
 * task's branch and the branch it merges into both changed it. Pure and browser-safe.
 */

/** Lines with their endings kept ("a\r\n", "b\n", "c"). */
export const linesOf = (text: string): string[] => (text ? text.split(/(?<=\n)/) : []);

/** Past this many compared pairs, the middle of two files counts as replaced whole (keeps a huge file fast). */
const MAX_CELLS = 4_000_000;

/** For each line of `a`, the line of `b` it matches (-1: none), by longest common subsequence. */
export function matchLines(a: readonly string[], b: readonly string[]): number[] {
  const out = new Array<number>(a.length).fill(-1);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) out[start] = start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) out[--endA] = --endB;
  const n = endA - start;
  const m = endB - start;
  if (!n || !m || n * m > MAX_CELLS) return out;
  // lcs[i][j]: the longest common run of a[start+i..] and b[start+j..].
  const lcs = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i]![j] = a[start + i] === b[start + j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (a[start + i] === b[start + j]) {
      out[start + i] = start + j;
      i++;
      j++;
    } else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) i++;
    else j++;
  }
  return out;
}

const CONTEXT = 3;
const bare = (line: string): string => line.replace(/\r?\n$/, '');

/**
 * `file`'s change from `before` to `after` as git prints it (a header, then @@ hunks with three
 * lines around each change). Empty: no change. `before` undefined: a new file; `after` undefined: deleted.
 */
export function unifiedDiff(file: string, before: string | undefined, after: string | undefined): string {
  if (before === after) return '';
  const head = `diff --git a/${file} b/${file}\n${before === undefined ? 'new file mode 100644\n' : after === undefined ? 'deleted file mode 100644\n' : ''}--- ${before === undefined ? '/dev/null' : `a/${file}`}\n+++ ${after === undefined ? '/dev/null' : `b/${file}`}\n`;
  if ((before ?? '').includes('\0') || (after ?? '').includes('\0')) return `diff --git a/${file} b/${file}\nBinary files differ\n`;
  const a = linesOf(before ?? '');
  const b = linesOf(after ?? '');
  const match = matchLines(a, b);
  // One row per line, in order: ' ' kept, '-' only in a, '+' only in b.
  const rows: { readonly op: ' ' | '-' | '+'; readonly text: string }[] = [];
  let j = 0;
  for (let i = 0; i < a.length; i++) {
    const to = match[i]!;
    if (to < 0) {
      rows.push({ op: '-', text: a[i]! });
      continue;
    }
    while (j < to) rows.push({ op: '+', text: b[j++]! });
    rows.push({ op: ' ', text: a[i]! });
    j++;
  }
  while (j < b.length) rows.push({ op: '+', text: b[j++]! });
  let out = '';
  for (let r = 0; r < rows.length; ) {
    if (rows[r]!.op === ' ') {
      r++;
      continue;
    }
    // A hunk: from CONTEXT lines before this change to CONTEXT after the last change within reach.
    const from = Math.max(0, r - CONTEXT);
    let end = r;
    for (let k = r; k < rows.length && k <= end + 2 * CONTEXT; k++) if (rows[k]!.op !== ' ') end = k;
    const to = Math.min(rows.length, end + CONTEXT + 1);
    const hunk = rows.slice(from, to);
    const aStart = rows.slice(0, from).filter((x) => x.op !== '+').length;
    const bStart = rows.slice(0, from).filter((x) => x.op !== '-').length;
    const aLen = hunk.filter((x) => x.op !== '+').length;
    const bLen = hunk.filter((x) => x.op !== '-').length;
    out += `@@ -${aLen ? aStart + 1 : aStart},${aLen} +${bLen ? bStart + 1 : bStart},${bLen} @@\n`;
    for (const x of hunk) out += `${x.op}${bare(x.text)}\n${x.text.endsWith('\n') ? '' : '\\ No newline at end of file\n'}`;
    r = to;
  }
  return head + out;
}

/**
 * Three-way merge of `ours` and `theirs` from their common `base`, line by line. Where only one
 * side changed a part, that side's lines win; where both changed it differently, conflict markers
 * hold both (`labels`: what each side is called on its marker line).
 */
export function mergeThree(base: string, ours: string, theirs: string, labels: { readonly ours: string; readonly theirs: string }): { readonly text: string; readonly conflicts: number } {
  const b = linesOf(base);
  const o = linesOf(ours);
  const t = linesOf(theirs);
  const mo = matchLines(b, o);
  const mt = matchLines(b, t);
  const eol = /\r\n/.test(ours || theirs || base) ? '\r\n' : '\n';
  const same = (x: readonly string[], y: readonly string[]): boolean => x.length === y.length && x.every((l, n) => l === y[n]);
  const out: string[] = [];
  let conflicts = 0;
  let bi = 0;
  let oi = 0;
  let ti = 0;
  const unstable = (bEnd: number, oEnd: number, tEnd: number): void => {
    const bs = b.slice(bi, bEnd);
    const os = o.slice(oi, oEnd);
    const ts = t.slice(ti, tEnd);
    if (same(os, bs)) out.push(...ts);
    else if (same(ts, bs) || same(os, ts)) out.push(...os);
    else {
      conflicts++;
      // A last line with no ending still gets its own line before the next marker.
      const ended = (xs: readonly string[]): string[] => xs.map((l, n) => (n === xs.length - 1 && !l.endsWith('\n') ? l + eol : l));
      out.push(`<<<<<<< ${labels.ours}${eol}`, ...ended(os), `=======${eol}`, ...ended(ts), `>>>>>>> ${labels.theirs}${eol}`);
    }
    bi = bEnd;
    oi = oEnd;
    ti = tEnd;
  };
  while (bi < b.length || oi < o.length || ti < t.length) {
    let run = 0;
    while (bi + run < b.length && mo[bi + run] === oi + run && mt[bi + run] === ti + run) run++;
    if (run) {
      out.push(...b.slice(bi, bi + run));
      bi += run;
      oi += run;
      ti += run;
      continue;
    }
    let next = bi;
    while (next < b.length && (mo[next]! < 0 || mt[next]! < 0)) next++;
    if (next === b.length) {
      unstable(b.length, o.length, t.length);
      break;
    }
    unstable(next, mo[next]!, mt[next]!);
  }
  return { text: out.join(''), conflicts };
}
