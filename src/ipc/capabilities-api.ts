import { z } from 'zod';

const Id = z.string().min(1).max(64);

/** Beluga's own connections to your MCP servers (Settings › Agent; src/capabilities). Browser-safe: zod only. */
export const CAPABILITIES_API = {
  // Each server once, with how it is → ConnectionsView. Connects to those not known yet. `fresh`: look at your agents' settings and try each again.
  'capabilities.connections': { args: z.tuple([z.object({ fresh: z.boolean().optional() }).strict()]) },
  // Sign in to the server of that row → McpSignIn: the page for your browser. `account`: that one again; unset: another account.
  'capabilities.signIn': { args: z.tuple([z.object({ id: Id, account: Id.optional() }).strict()]) },
  'capabilities.cancelSignIn': { args: z.tuple([z.object({ id: Id }).strict()]) },
  'capabilities.renameAccount': { args: z.tuple([z.object({ account: Id, name: z.string().trim().min(1).max(60) }).strict()]) },
  // Forget one account of Beluga's, and its tokens.
  'capabilities.removeAccount': { args: z.tuple([z.object({ account: Id }).strict()]) },
  // Forget every one.
  'capabilities.removeSignIns': { args: z.tuple([]) },
} as const;
