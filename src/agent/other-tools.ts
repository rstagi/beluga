import type { OtherTools } from '../core/other-worktrees.js';
import { readConductorWorkspaces } from '../workspaces/conductor.js';
import { conversationsUnder, listConversations } from './runtime/claude/claude-sessions.js';
import { codexConversationsUnder, readCodexConversation } from './imports/codex.js';
import { geminiConversationsUnder, geminiDataDir, readGeminiConversation } from './imports/gemini-cli.js';
import { codexDataDir } from './runtime/codex/codex-sessions.js';
import { belugaEnv } from '../core/beluga-env.js';
import { findCreators } from './runtime/claude/worktree-creators.js';

/** The real readers of other tools' data on this Mac (read-only): Claude Code's, Codex's and Gemini CLI's conversations, and Conductor's database. */
export const otherTools: OtherTools = {
  conversations: (dir) => listConversations(dir),
  conversationsUnder: (dir) => conversationsUnder(dir),
  conductor: () => readConductorWorkspaces(),
  creators: (paths, since) => findCreators(paths, { since }),
};

/**
 * The readers for this daemon. Codex's and Gemini CLI's conversations (BLG-1597) are read from
 * their homes; the demo reads them only from pretend ones (BELUGA_CODEX_HOME, BELUGA_GEMINI_HOME,
 * the e2e's), never yours.
 */
export function otherToolsFor(demo: boolean): OtherTools {
  const codex = demo ? belugaEnv('CODEX_HOME') : codexDataDir();
  const gemini = demo ? belugaEnv('GEMINI_HOME') : geminiDataDir();
  return {
    ...otherTools,
    appConversationsUnder: async (app, dir) => (app === 'codex' ? (codex ? codexConversationsUnder(dir, codex) : []) : gemini ? geminiConversationsUnder(dir, gemini) : []),
    readAppConversation: (app, file) => (app === 'codex' ? readCodexConversation(file) : readGeminiConversation(file)),
  };
}
