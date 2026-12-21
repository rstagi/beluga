import type { CmRunner } from '../src/workspaces/plastic.js';

/** One cm call as a fake saw it. */
export interface CmCall {
  readonly cwd: string;
  readonly args: readonly string[];
  readonly input?: string;
}

/**
 * An in-process cm: `answer` gets each call and returns what cm would print (a thrown Error is cm
 * failing). Every call is kept in `calls`, in order.
 */
export function fakeCm(answer: (args: readonly string[], cwd: string) => string | undefined): { readonly cm: CmRunner; readonly calls: CmCall[] } {
  const calls: CmCall[] = [];
  const cm: CmRunner = async (cwd, args, input) => {
    calls.push({ cwd, args, ...(input !== undefined ? { input } : {}) });
    return answer(args, cwd) ?? '';
  };
  return { cm, calls };
}

/** "workspace create" → the words a call starts with, to tell calls apart in a test. */
export const verb = (c: CmCall, n = 2): string => c.args.slice(0, n).join(' ');
