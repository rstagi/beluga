/**
 * The prompts you can edit in Settings › Agent › Prompts (BLG-1509): what Beluga sends your agent
 * for one button, and your own text added to every run. Each has a built-in text with
 * {{placeholders}} that Beluga fills in; your copy lives in ~/.beluga/prompts/<id>.md
 * (workspaces/prompts.ts) and Reset deletes it. Browser-safe: the screens list these.
 */

export const EDITABLE_PROMPT_IDS = ['own-instructions', 'pull-request', 'fix-checks', 'resolve-conflicts', 'catch-up', 'address-comments', 'address-comment', 'fix-failed'] as const;
export type EditablePromptId = (typeof EDITABLE_PROMPT_IDS)[number];

export interface EditablePrompt {
  readonly id: EditablePromptId;
  /** Its row in Settings. */
  readonly name: string;
  /** When Beluga sends it. */
  readonly detail: string;
  /** What Beluga fills in, written {{name}} in the text. */
  readonly placeholders: readonly string[];
  /** The built-in text. */
  readonly text: string;
}

/** What your Claude does when you click PR (also a board task's pull request). */
export const DEFAULT_PR_PROMPT = `Open a pull request for the work in this workspace.

1. Look at everything that changed compared to {{base}} (git log {{base}}..HEAD and git diff {{base}}).
2. If there are uncommitted changes that belong to this work, commit them with a clear conventional-commit
   message. Never commit secrets, .env files or unrelated changes.
3. Push {{branch}} to origin (set the upstream). If git rejects it as non-fast-forward because the
   branch's last pull request was already merged and GitHub's copy is exactly that pull request's head
   (gh pr view {{branch}} --json state,headRefOid), push with --force-with-lease={{branch}}:<that sha>.
   Never force-push otherwise: say what's on GitHub that isn't here instead.
4. Write the pull request so a reviewer understands it in 30 seconds:
   - Title: short and imperative, under 70 characters (for example "Add session auth to the payments API").
   - Description, short and easy to read:
     ## What
     2 to 4 bullets on what changed.
     ## Why
     One or two sentences on the problem it solves.
     ## How to test
     The commands or steps to check it.
     Mention anything risky, unfinished or worth a closer look.
5. Create it with: gh pr create --base {{baseBranch}} --head {{branch}} --title "<title>" --body-file <file>
   (write the body to a temporary file first). If an open pull request for {{branch}} already exists,
   push the new commits and update its title and description with gh pr edit instead.
6. Reply with the pull request URL and a one-paragraph explanation of the change.`;

/** The comment your own-instructions file starts with: never sent (comments are left out). */
export const OWN_INSTRUCTIONS_HINT = '<!-- Write here what every agent run should know or do. Beluga adds it to the end of its instructions. Leave it empty for nothing. -->';

export const EDITABLE_PROMPTS: readonly EditablePrompt[] = [
  {
    id: 'own-instructions',
    name: 'Your own instructions',
    detail: 'Added to every agent run, after Beluga’s own instructions.',
    placeholders: [],
    text: '',
  },
  {
    id: 'pull-request',
    name: 'Pull request',
    detail: 'When you click PR, or a task opens its pull request.',
    placeholders: ['branch', 'base', 'baseBranch', 'project'],
    text: DEFAULT_PR_PROMPT,
  },
  {
    id: 'fix-checks',
    name: 'Fix failing checks',
    detail: 'When you ask your agent to fix a pull request’s failing checks.',
    placeholders: ['number', 'url'],
    text: 'The checks on pull request #{{number}} ({{url}}) are failing. Use gh pr checks {{number}} and gh run view --log-failed to find out why, fix it, run the tests, commit and push. Then say what was wrong.',
  },
  {
    id: 'resolve-conflicts',
    name: 'Resolve conflicts',
    detail: 'When a pull request conflicts with its base and you ask your agent to resolve it.',
    placeholders: ['number', 'url', 'against', 'bringIn'],
    text: [
      "Pull request #{{number}} ({{url}}) has merge conflicts with {{against}}, so GitHub can't merge it. Resolve them on this branch:",
      "1. Commit anything uncommitted first. Then {{bringIn}} (a merge, not a rebase: never rewrite what's pushed).",
      "2. For each conflicted file, read both sides and the commits behind them, and keep both intents; don't just pick one side. Remove every conflict marker.",
      '3. Run the typecheck and the tests that cover what changed, and fix what the merge broke.',
      '4. Commit the merge and `git push` (never force-push). Then say in a few lines which files conflicted and how you resolved each.',
    ].join('\n'),
  },
  {
    id: 'catch-up',
    name: 'Catch up after a merge',
    detail: 'When a pull request merged and the branch goes on: your agent brings it up to date.',
    placeholders: ['number', 'base'],
    text: [
      'Pull request #{{number}} was merged into {{base}}, and this branch has carried on since. Bring it up to date so the next pull request only has the new work:',
      "`git fetch origin`, then `git merge origin/{{base}}`. Resolve any conflicts keeping both intents, run the tests that cover what changed, and commit the merge. Don't push or open a pull request.",
      'Then say in one or two lines what is on this branch now that is not in the base yet.',
    ].join('\n'),
  },
  {
    id: 'address-comments',
    name: 'Address all review comments',
    detail: 'Address All With Claude on a pull request’s page.',
    placeholders: ['number', 'url', 'comments', 'host'],
    text: [
      'Pull request #{{number}} ({{url}}) has review comments.',
      '',
      '{{comments}}',
      '',
      'Address each one that is still open: change the code where they are right, or say why not. Run the tests that cover what changed and commit. Don’t push or reply on {{host}}.',
      'Then list each comment and what you did about it, showing the lines you changed in ```beluga-code blocks.',
    ].join('\n'),
  },
  {
    id: 'address-comment',
    name: 'Address one review comment',
    detail: 'Ask Claude on one comment thread of a pull request.',
    placeholders: ['where', 'number', 'url', 'comments', 'host'],
    text: [
      'A reviewer commented on {{where}} in pull request #{{number}} ({{url}}):',
      '',
      '{{comments}}',
      '',
      'Read the code there and address it: change the code if they are right, or explain why not. Run the tests that cover it and commit. Don’t push or reply on {{host}}; say in a few lines what you did, and show the lines you changed in a ```beluga-code block.',
    ].join('\n'),
  },
  {
    id: 'fix-failed',
    name: 'Fix a failed setup or Run',
    detail: 'When a worktree’s setup or Run command fails and you say yes to fixing it.',
    placeholders: ['what', 'command', 'code', 'output'],
    text: [
      "{{what}} didn't work: `{{command}}` stopped with exit code {{code}}.",
      '',
      '{{output}}',
      '',
      "Find out why and fix it, so `{{command}}` works here. If the command itself is wrong, say which one is right: it can be set in the project's ⋯ menu (Project Settings…), or in its beluga.json under \"scripts\" for everyone.",
    ].join('\n'),
  },
];

export const editablePrompt = (id: EditablePromptId): EditablePrompt => EDITABLE_PROMPTS.find((p) => p.id === id) ?? EDITABLE_PROMPTS[0]!;

/** Where your copy of one prompt stands: built-in, or yours (stale: the built-in text changed since you last opened it). */
export interface PromptState {
  readonly id: EditablePromptId;
  readonly custom: boolean;
  readonly stale: boolean;
}

/** Leave out <!-- comments --> (notes to yourself in the file). */
export const withoutComments = (text: string): string => text.replace(/<!--[\s\S]*?-->/g, '').trim();

/**
 * Fill {{name}} in one pass, so a filled-in value is never filled again (a command's output may
 * say {{command}}). An unknown name stays as it is. A paragraph that was only empty placeholders
 * goes away (no output: no "end of its output" block).
 */
export function fillPrompt(text: string, vars: Readonly<Record<string, string>>): string {
  const fill = (part: string): string => part.replace(/\{\{(\w+)\}\}/g, (all, key: string) => (Object.hasOwn(vars, key) ? vars[key]! : all));
  return text
    .split(/\n{2,}/)
    .map((part) => ({ part, filled: fill(part) }))
    .filter(({ part, filled }) => filled.trim() || !part.trim())
    .map(({ filled }) => filled)
    .join('\n\n');
}
