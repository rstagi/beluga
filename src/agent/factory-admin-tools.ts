import { z } from 'zod';
import { FACTORY_TOOLS } from '../shared/factory.js';
import { tool } from './tool-kit.js';

/**
 * An admin's own agent sets a factory up (BLG-1557): "Set build-box up for the api repo" from any
 * chat of theirs. Offered only in chats of someone who is an admin of a factory, and every call is
 * checked again on the factory by their role there (member-coverage.ts: admin), whatever this side
 * says. A variable's value never passes through here: factory_set_variable asks the admin to type it
 * into the Set Up page's secret field, and the agent hears only that it was asked.
 */

/** What these tools need from Beluga (core/agent-bridge.ts). */
export interface FactoryAdminBridge {
  /** The factories where you are an admin: id and name. */
  admins(): ReadonlyArray<{ readonly id: string; readonly name: string }>;
  /** A factory method, called as you (the factory checks your role). */
  call(method: 'factory.setup.status' | 'factory.setup.install' | 'factory.setup.addProject' | 'factory.runners.add' | 'factory.queue.limits' | 'factory.invite', args: readonly unknown[]): Promise<unknown>;
  /** Ask you to type a variable's value into the secret field (the Set Up page opens at it); what the agent is told. */
  askVariable(factory: string, project: string, name: string): string;
}

export const FACTORY_ADMIN_TOOL_NAMES = ['factory_setup_status', 'factory_install', 'factory_add_project', 'factory_sign_in', 'factory_set_variable', 'factory_set_limits', 'factory_invite'].map((n) => `mcp__beluga__${n}`);
/** The ones that only read. */
export const FACTORY_ADMIN_READ_TOOLS = ['mcp__beluga__factory_setup_status'];

type ToolResult = { content: Array<{ type: 'text'; text: string }>; isError?: boolean };

async function guarded(fn: () => Promise<unknown> | unknown): Promise<ToolResult> {
  try {
    const v = await fn();
    return { content: [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v, null, 2) }] };
  } catch (err) {
    return { content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }], isError: true };
  }
}

const factoryArg = z.string().min(1).max(80).describe('The factory’s id or name (factory_setup_status lists yours)');

export function createFactoryAdminToolDefs(bridge: { readonly factoryAdmin?: FactoryAdminBridge }) {
  const fa = (): FactoryAdminBridge => {
    if (!bridge.factoryAdmin) throw new Error('Setting a factory up needs the Beluga app.');
    return bridge.factoryAdmin;
  };
  /** A factory of yours by id or name. */
  const pick = (typed: string): string => {
    const all = fa().admins();
    const hit = all.find((f) => f.id === typed || f.name.toLowerCase() === typed.toLowerCase());
    if (!hit) throw new Error(`You aren’t an admin of a factory called "${typed}". Yours: ${all.map((f) => f.name).join(', ') || 'none'}.`);
    return hit.id;
  };
  return [
    tool(
      'factory_setup_status',
      'A factory’s Set Up checklist, as data: which tools are there or missing, its own sign-ins (GitHub, its agent), local models, projects with their variables’ names (never values), projects being added, and what admins changed. Start here when asked to set a factory up.',
      { factory: factoryArg },
      (a) => guarded(() => fa().call('factory.setup.status', [pick(a.factory)])),
    ),
    tool(
      'factory_install',
      `Install one tool on a factory, from the fixed list only: ${FACTORY_TOOLS.join(', ')}. Answers installed, already, needsAdmin (a command the admin runs in a terminal there, typing the password themself: tell them), noWay or failed. Anything else: tell the admin to Open a Terminal There.`,
      { factory: factoryArg, tool: z.enum(FACTORY_TOOLS) },
      (a) => guarded(() => fa().call('factory.setup.install', [pick(a.factory), a.tool])),
    ),
    tool(
      'factory_add_project',
      'Add a project to a factory by its git URL: cloned there with the factory’s or your GitHub sign-in, and made ready (the tools its files ask for are named). Then read factory_setup_status for how it goes and what is missing.',
      { factory: factoryArg, url: z.string().trim().min(4).max(500).regex(/^[^\s-]\S*$/).describe('git URL, like https://github.com/acme/api') },
      (a) => guarded(() => fa().call('factory.setup.addProject', [pick(a.factory), a.url])),
    ),
    tool(
      'factory_sign_in',
      'Start signing the factory’s own GitHub in: answers a link and a code for the admin to open and type (show them both). Its own Claude or Codex subscription is signed in at the factory with its own command.',
      { factory: factoryArg, what: z.literal('github') },
      (a) => guarded(() => fa().call('factory.runners.add', [pick(a.factory), { kind: 'github' }])),
    ),
    tool(
      'factory_set_variable',
      'Ask the admin to set one variable of a project on the factory: they type its value into Beluga’s secret field (the Set Up page opens at it). You never see the value, and never ask for it in the chat.',
      { factory: factoryArg, project: z.string().min(1).max(200).describe('The project’s id (from factory_setup_status)'), name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/).max(200) },
      (a) => guarded(() => fa().askVariable(pick(a.factory), a.project, a.name)),
    ),
    tool(
      'factory_set_limits',
      'How much a factory runs at once, in all and per member (64: no per-member ceiling).',
      { factory: factoryArg, running: z.number().int().min(1).max(64), per_member: z.number().int().min(1).max(64) },
      (a) => guarded(() => fa().call('factory.queue.limits', [pick(a.factory), { running: a.running, perMember: a.per_member, mode: 'pinned' }])),
    ),
    tool(
      'factory_invite',
      'A new invite to a factory: its link and code, for the admin to send to a teammate. It works once.',
      { factory: factoryArg },
      (a) => guarded(() => fa().call('factory.invite', [pick(a.factory)])),
    ),
  ];
}
