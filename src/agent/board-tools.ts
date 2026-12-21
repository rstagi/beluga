import path from 'node:path';
import { type ToolDef, either, tool, toolSuite } from './tool-kit.js';
import { z } from 'zod';
import { DEFAULT_LABELS } from '../core/board/labels.js';
import type { BoardTools } from './types.js';

/**
 * The task board as Claude's tools (server `beluga_board`), in your own runs (and a trusted friend's,
 * on their project's board only: BLG-701): read tasks, keep the
 * one it's doing true (its brief, decisions, notes for the next agent, proof), split work into
 * sub-tasks and mark what waits on what. Every change shows in the task's activity as Claude's.
 * Your own runs also archive and delete tasks (BoardTools.archive, remove): a friend's run never has them.
 */

export const BOARD_TOOL_NAMES = ['task_define', 'task_get', 'task_list', 'task_create', 'task_start', 'board_create', 'task_update', 'task_brief_edit', 'task_note', 'task_relate', 'task_attach_proof', 'task_archive', 'task_delete'].map((n) => `mcp__beluga_board__${n}`);

const key = z.string().min(2).max(40).optional().describe('The task’s key, like BOB-12. Leave out for this conversation’s own task (including one task_define just opened); give it for any other, like one task_create made');
const STATUS = z.enum(['backlog', 'todo', 'in_progress', 'in_review', 'done', 'canceled']);
const PRIORITY = z.enum(['urgent', 'high', 'medium', 'low', 'none']);
const SECTION = z.enum(['goal', 'context', 'acceptance', 'decisions', 'questions', 'handoff']);
const PROOF_KIND = z.enum(['image', 'url', 'file', 'graph', 'text']);
const IMAGE_FILE = /\.(png|jpe?g|gif|webp)$/i;
/** A proof's kind when the agent left it out (Ratel B3): a page, an image, a file, else a result. */
const proofKindOf = (a: { readonly path?: string; readonly url?: string }): z.infer<typeof PROOF_KIND> => (a.url ? 'url' : a.path ? (IMAGE_FILE.test(a.path) ? 'image' : 'file') : 'text');
const ESTIMATE = z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(5), z.literal(8)]).describe('Points: 1 an hour or so, 2 half a day, 3 a day, 5 a few days, 8 a week (split it)');
/** Reads only: Claude Code may run it beside other reads, instead of queued behind the calls before it (BLG-1029). */
/** How a criterion is written, as criteria.ts reads it: the one rule for ticked, deferred and not done. */
const CRITERIA_RULE = 'A "- [ ]" checklist, one criterion per line; "- [x]" ticks one; one that can’t be true yet keeps "- [ ]" and gets its reason on its line: "— deferred: why" or "— not done: why"';
const READ_ONLY = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
/** Who a task is for: the user, no one, or a teammate on the project, by name. A task is for a person, never a Claude. */
const ASSIGN = z.string().min(1).max(80).describe('Who it’s for: "me" (the user), "nobody", or a teammate’s name as the board shows it (task_get and the app’s Assignee menu list them). A task is for a person, never a Claude. Assign someone else only when the user asks; a name that isn’t on the project’s team is refused with who is');
const DUE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe('Due date, YYYY-MM-DD');
const items = (max: number) => z.array(z.string().min(1).max(400)).max(max);

async function guarded(fn: () => string | Promise<string>): Promise<{ content: Array<{ type: 'text'; text: string }>; isError?: boolean }> {
  try {
    return { content: [{ type: 'text', text: await fn() }] };
  } catch (err) {
    return { content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }], isError: true };
  }
}

/** Labels come from the board's set: the built-in ones (named here) and any the project added (the brief lists them). */
const LABELS = (max: number) =>
  z
    .array(z.string().max(32))
    .max(max)
    .optional()
    .describe(`From the board's set only: ${DEFAULT_LABELS.map((l) => l.name).join(', ')}, and any the project added. Never make one up; "important" only when it matters most`);

export function createBoardToolDefs(board: BoardTools) {
  return [
    tool(
      'task_define',
      'Define the work this conversation is for, as a task: a short title and, in your own words (never the user’s message pasted in), its goal, the context someone new needs, acceptance criteria, the decisions made and why, open questions, an estimate and a priority. In plan mode it goes on the board when the user approves your plan; call it right before ExitPlanMode. Elsewhere, with no task yet, it opens this worktree’s task now: private and the user’s (tell them).',
      {
        title: z.string().min(1).max(120),
        goal: z.string().min(1).max(4000).describe('What it’s for and what done looks like, in a sentence or three'),
        context: z.string().max(8000).optional().describe('Where the code is and how it works today'),
        acceptance: items(15).optional().describe('Checkable statements: done means all are true. On the brief each becomes a "- [ ]" line; one that can’t be true yet later gets "— deferred: why" or "— not done: why"'),
        decisions: items(15).optional().describe('What was decided and why, one per line'),
        questions: items(10).optional().describe('What is still unclear'),
        estimate: ESTIMATE.optional(),
        priority: PRIORITY.optional(),
        labels: LABELS(6),
      },
      (a) =>
        guarded(() =>
          board.define({
            title: a.title,
            goal: a.goal,
            ...(a.context ? { context: a.context } : {}),
            ...(a.acceptance ? { acceptance: a.acceptance } : {}),
            ...(a.decisions ? { decisions: a.decisions } : {}),
            ...(a.questions ? { questions: a.questions } : {}),
            ...(a.estimate ? { estimate: a.estimate } : {}),
            ...(a.priority ? { priority: a.priority } : {}),
            ...(a.labels ? { labels: a.labels } : {}),
          }),
        ),
    ),
    tool('task_get', 'A task in full: status, priority, who it’s for, its parent, sub-tasks, blockers, pull request, its brief and recent activity.', { key }, (a) => guarded(() => board.get(a.key)), { annotations: READ_ONLY }),
    tool(
      'task_list',
      'Tasks, one per line (key · status · priority · title, and the repo when its board covers several). scope: open (default: every unfinished task), mine (yours and your Claude’s), all (recently finished too). Without project: this task’s board and this repo’s tasks.',
      { scope: z.enum(['open', 'mine', 'all']).optional(), project: z.string().max(80).optional().describe('A board’s or a repo’s name (or a board’s key prefix, like BOB)'), query: z.string().max(200).optional().describe('Words in the title, key, labels or brief') },
      (a) => guarded(() => board.list({ ...(a.scope ? { scope: a.scope } : {}), ...(a.project ? { project: a.project } : {}), ...(a.query ? { query: a.query } : {}) })),
      { annotations: READ_ONLY },
    ),
    tool(
      'task_create',
      'Create a task (a sub-task with parent). A task is on a board and runs in one repo (its worktree is made there); a board can cover several repos. It goes on this task’s board (a sub-task: its parent’s), running in this worktree’s repo, unless you name another: project for work in another repo, board for another board. Write its goal in your own words, with acceptance criteria as a "- [ ]" checklist, and an estimate.',
      {
        title: z.string().min(1).max(200),
        goal: z.string().max(4000).optional(),
        context: z.string().max(8000).optional(),
        acceptance: z.string().max(4000).optional().describe(CRITERIA_RULE),
        decisions: z.string().max(4000).optional(),
        questions: z.string().max(4000).optional(),
        estimate: ESTIMATE.optional(),
        project: z.string().max(80).optional().describe('The repo it runs in (a project’s name), when the work is in another repo than this one'),
        board: z.string().max(80).optional().describe('The board it goes on (its name or key prefix), when not this task’s board; board_create makes a new one'),
        parent: z.string().max(40).optional().describe('The parent task’s key'),
        blocked_by: z.array(z.string().max(40)).max(10).optional().describe('Keys of tasks that must be done first'),
        status: z.enum(['backlog', 'todo']).optional(),
        priority: PRIORITY.optional(),
        labels: LABELS(8),
        private: z.boolean().optional().describe('Only the user sees it: never sent to their teammates or to Linear or Jira. Only when the user asks for it ("just for me", "private"). A private task’s sub-tasks are private anyway'),
        assign: ASSIGN.optional(),
        due: DUE.optional(),
      },
      (a) =>
        guarded(() =>
          board.create({
            title: a.title,
            ...(a.goal ? { goal: a.goal } : {}),
            ...(a.context ? { context: a.context } : {}),
            ...(a.acceptance ? { acceptance: a.acceptance } : {}),
            ...(a.decisions ? { decisions: a.decisions } : {}),
            ...(a.questions ? { questions: a.questions } : {}),
            ...(a.estimate ? { estimate: a.estimate } : {}),
            ...(a.project ? { project: a.project } : {}),
            ...(a.board ? { board: a.board } : {}),
            ...(a.parent ? { parent: a.parent } : {}),
            ...(a.blocked_by ? { blockedBy: a.blocked_by } : {}),
            ...(a.status ? { status: a.status } : {}),
            ...(a.priority ? { priority: a.priority } : {}),
            ...(a.labels ? { labels: a.labels } : {}),
            ...(a.private ? { private: true } : {}),
            ...(a.assign ? { assign: a.assign } : {}),
            ...(a.due ? { due: a.due } : {}),
          }),
        ),
    ),
    tool(
      'task_start',
      'Start a task, as the user’s Start does: a worktree of its own in the repo it runs in (this project or another), with an agent working it from its brief right away. task_create first when it isn’t on the board. Only when the user asks you to start, kick off or hand off work. Name both in your answer as the result says (`task:KEY`, `worktree:<id>`).',
      { key: z.string().min(2).max(40).describe('The task’s key, like BOB-12') },
      (a) => guarded(() => board.start(a.key)),
    ),
    tool(
      'board_create',
      'Make a board for work across a few repos (a launch, a feature that touches the API and the app): each task on it runs in one of its repos. No need for the user to make it first. Then put tasks on it with task_create (board: its name). When a board already covers those repos, use it instead.',
      {
        name: z.string().min(1).max(60).describe('Short, what the work is ("Launch", "Payments")'),
        repos: z.array(z.string().min(1).max(80)).min(1).max(20).describe('The repos it covers (projects’ names)'),
        prefix: z.string().min(2).max(6).optional().describe('What its task keys start with ("LNCH"); left out: made from the name'),
      },
      (a) => guarded(() => board.createBoard({ name: a.name, repos: a.repos, ...(a.prefix ? { prefix: a.prefix } : {}) })),
    ),
    tool(
      'task_update',
      'Change a task: its title, status, priority, estimate, labels (the full list), the repo it runs in (project), who it’s for (assign: me, nobody, or a teammate’s name, to assign or reassign it), its due date (due; "none" takes it off), its parent (parent: a key; "none": a task of its own again), or private (true: only the user sees it; false: Share with Team, which also sends it to Linear or Jira when the board syncs: only when the user asks). To tell the person, message_person them after. A task is for a person, never a Claude. Mark a task done or canceled only when the user asked or said its work shipped (its sub-tasks still open go Done with it). Before in_review, settle its acceptance criteria with one task_brief_edit (section acceptance): tick each one that is true ("- [x]"), give each other one its reason on its line ("- [ ] … — not done: why" or "— deferred: why"); in_review is refused while one is neither.',
      { key, title: z.string().min(1).max(200).optional(), status: STATUS.optional(), priority: PRIORITY.optional(), estimate: ESTIMATE.optional(), labels: LABELS(12), assign: ASSIGN.optional(),
        project: z.string().max(80).optional().describe('The repo it runs in from now on (a project’s name): it stays on its board'),
        due: z.union([DUE, z.literal('none')]).optional(),
        parent: z.string().min(2).max(40).optional().describe('The parent task’s key, or "none"'),
        private: z.boolean().optional(),
      },
      (a) =>
        guarded(() =>
          board.update(a.key, {
            ...(a.title ? { title: a.title } : {}),
            ...(a.status ? { status: a.status } : {}),
            ...(a.priority ? { priority: a.priority } : {}),
            ...(a.labels ? { labels: a.labels } : {}),
            ...(a.estimate ? { estimate: a.estimate } : {}),
            ...(a.assign ? { assign: a.assign } : {}),
            ...(a.project ? { project: a.project } : {}),
            ...(a.due ? { due: a.due === 'none' ? null : a.due } : {}),
            ...(a.parent ? { parent: a.parent.toLowerCase() === 'none' ? null : a.parent } : {}),
            ...(a.private !== undefined ? { private: a.private } : {}),
          }),
        ),
    ),
    tool(
      'task_brief_edit',
      `Write one section of a task’s brief (Markdown). Sections: goal, context, acceptance (${CRITERIA_RULE}), decisions (what was decided and why), questions (still open), handoff (notes for the next agent). mode "append" adds a line (decisions); "replace" (default) rewrites the section. Say why in reason: it shows in the history.`,
      { key, section: z.union([SECTION, z.literal('acceptance_criteria')]), content: z.string().max(20_000).optional(), text: z.string().max(20_000).optional(), reason: z.string().max(200).optional(), mode: z.enum(['replace', 'append']).optional() },
      (a) => guarded(() => board.editBrief(a.key, a.section === 'acceptance_criteria' ? 'acceptance' : a.section, either('content', a.content, a.text), a.reason, a.mode)),
    ),
    tool('task_note', 'Leave a note on a task’s activity: what you did, found or tried. Short.', { key, text: z.string().min(1).max(8000).optional(), note: z.string().min(1).max(8000).optional() }, (a) => guarded(() => board.note(a.key, either('text', a.text, a.note)))),
    tool(
      'task_relate',
      'Mark what waits on what: blocked_by (this task waits on other), blocks (other waits on this), related. remove: true takes it back.',
      { key, relation: z.enum(['blocked_by', 'blocks', 'related']), other: z.string().min(2).max(40), remove: z.boolean().optional() },
      (a) => guarded(() => board.relate(a.key, a.relation, a.other, a.remove)),
    ),
    tool(
      'task_attach_proof',
      'Attach proof to a task: a screenshot (kind image, path: its absolute path, e.g. in the scratch folder), a page (url), a file (path), a graph (body: beluga-graph JSON) or a result (text, body). kind left out: read from what you give.',
      { key, kind: PROOF_KIND.optional(), title: z.string().min(1).max(120).optional(), label: z.string().min(1).max(120).optional(), path: z.string().max(4096).optional(), url: z.string().url().max(2000).optional(), body: z.string().max(60_000).optional() },
      (a) =>
        guarded(() => {
          const title = either('title', a.title, a.label, a.path ? path.basename(a.path) : undefined, a.url);
          return board.attachProof(a.key, { kind: a.kind ?? proofKindOf(a), title, ...(a.path ? { path: a.path } : {}), ...(a.url ? { url: a.url } : {}), ...(a.body ? { body: a.body } : {}) });
        }),
    ),
    ...removingDefs(board),
  ];
}

/** task_archive and task_delete: only for a board that has them (your own runs). */
function removingDefs(board: BoardTools) {
  const { archive, remove } = board;
  const needKey = z.string().min(2).max(40).describe('The task’s key, like BOB-12');
  return [
    ...(archive ? [tool('task_archive', 'Put a Done or Canceled task in the Archive, as the board’s Archive does, with its finished sub-tasks. An open task is refused: task_update it to done or canceled first. Only when the user asks.', { key: needKey }, (a) => guarded(() => archive(a.key)))] : []),
    ...(remove ? [tool('task_delete', 'Delete a task for good, as the board’s Delete does: its brief, activity and proof go; its sub-tasks stay, on their own. Its worktree stays. Only when the user asks.', { key: needKey }, (a) => guarded(() => remove(a.key)))] : []),
  ];
}

/** What a milestone's checker gets of the board: it reads the tasks and ticks the criteria it checked, and changes nothing else. */
export const CHECK_TOOLS: ReadonlySet<string> = new Set(['task_get', 'task_list', 'task_brief_edit', 'task_attach_proof']);

export function createBoardTools(board: BoardTools, opts: { readonly checkOnly?: boolean } = {}) {
  const defs = createBoardToolDefs(board);
  return toolSuite({ name: 'beluga_board', version: '0.1.0', tools: opts.checkOnly ? defs.filter((t) => CHECK_TOOLS.has(t.name)) : defs });
}

/**
 * The board in a lean run on a local endpoint (agent/lean-run.ts, BLG-1628): the tools a member needs to
 * pick up and work a task (read, claim, note, settle its criteria, prove, open one), each with a short
 * description and only its everyday fields. A local model reads every token of every tool on each message.
 */
const LEAN_BOARD: Readonly<Record<string, { readonly description: string; readonly fields?: readonly string[] }>> = {
  task_get: { description: 'A task in full: status, who it’s for, its brief and recent activity. No key: this conversation’s task.' },
  task_list: { description: 'Tasks, one per line (key · status · priority · title). scope: open (default), mine, all.', fields: ['scope', 'query'] },
  task_update: { description: 'Change a task: status, priority, title, or assign ("me" claims it). in_review only after task_brief_edit settled its acceptance criteria; done only when the user says it shipped.', fields: ['key', 'title', 'status', 'priority', 'assign'] },
  task_brief_edit: { description: 'Write one section of a task’s brief (goal, context, acceptance, decisions, questions, handoff). acceptance: one "- [ ]" line each; "- [x]" ticks one; else add "— not done: why".', fields: ['key', 'section', 'content', 'mode'] },
  task_note: { description: 'Leave a short note on a task: what you did, found or tried.', fields: ['key', 'text'] },
  task_attach_proof: { description: 'Attach proof to a task: a screenshot or file (path), a page (url) or a result (body, kind text).', fields: ['key', 'kind', 'title', 'path', 'url', 'body'] },
  task_create: { description: 'Create a task (a sub-task with parent) on this task’s board: a title, its goal in your own words, acceptance criteria as a "- [ ]" checklist.', fields: ['title', 'goal', 'acceptance', 'parent', 'priority'] },
};

/** The lean board's tool names, as the agent calls them. */
export const LEAN_BOARD_TOOL_NAMES: readonly string[] = Object.keys(LEAN_BOARD).map((n) => `mcp__beluga_board__${n}`);

const pick = (shape: z.ZodRawShape, fields: readonly string[] | undefined): z.ZodRawShape => (fields ? Object.fromEntries(Object.entries(shape).filter(([k]) => fields.includes(k))) : shape);

export function createLeanBoardTools(board: BoardTools, opts: { readonly checkOnly?: boolean } = {}) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a suite mixes tools of every input shape
  const all: ReadonlyArray<ToolDef<any>> = createBoardToolDefs(board);
  const defs = all.flatMap((t) => {
    const lean = LEAN_BOARD[t.name];
    if (!lean || (opts.checkOnly && !CHECK_TOOLS.has(t.name))) return [];
    return [{ ...t, description: lean.description, inputSchema: pick(t.inputSchema, lean.fields) }];
  });
  return toolSuite({ name: 'beluga_board', version: '0.1.0', tools: defs });
}
