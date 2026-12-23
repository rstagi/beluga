import type { CopiedTool, GatewayRun, MountedGateway, OpenGateway, PassedCalls } from '../agent/mcp-gateway.js';
import type { Standing } from '../shared/capabilities.js';
import type { Relay } from './adapters/relay.js';
import type { ServerConnections } from './connections.js';
import type { KnownAccount } from './domain/catalog.js';
import { hasOwnKey, type McpServer, sameServer } from './domain/server.js';
import { compareTools, type Found, shapeOf, standingOf, type Verdict } from './domain/standing.js';
import { ServerError } from './ports/server-link.js';

/**
 * Your agents reach your MCP servers through Beluga: at the start of a run of yours, each server
 * that answers, and gives the tools its agent's own copy gives, is served under its own name. Any
 * other stays with the agent, as if Beluga weren't there.
 */

type Runtime = GatewayRun['runtime'];

export interface GatewayDeps {
  readonly connections: () => ServerConnections;
  readonly accounts: (url: string) => readonly KnownAccount[];
  /** The servers this run's agent would start itself, with its own limits on them. */
  readonly copiesFor: (run: GatewayRun) => Promise<readonly McpServer[]>;
  /** What the agent's own copies of these servers give, by name: one that isn't there couldn't be asked. */
  readonly ownTools: (runtime: Runtime, folder: string, names: readonly string[]) => Promise<Readonly<Record<string, readonly CopiedTool[]>>>;
  readonly relay: Pick<Relay, 'mount'>;
  /** Where servers that are yours everywhere are asked. */
  readonly home: string;
  readonly slowMs?: number;
  readonly now?: () => number;
}

/** A run waits this long for a server, all of them at once. */
const SLOW_MS = 5_000;
/** A comparison waits this long for servers that still start: the rest is compared then. */
const PREPARE_MS = 10_000;
/** An own copy that gave nothing, or couldn't be asked, is asked again after this. */
const AGAIN_MS = 10 * 60_000;

/** What decides for one copy: what the server is now, and how it compared. */
interface Looked {
  readonly copy: McpServer;
  /** As Beluga connects to it: with its sign-in. */
  readonly server: McpServer;
  readonly standing: Standing;
  /** Still on its way behind the run. */
  readonly later?: Promise<void>;
}

export class McpGateway {
  private readonly verdicts = new Map<string, { readonly verdict?: Verdict; readonly at: number }>();
  /** Comparisons on their way, one agent at a time: each starts its servers. */
  private readonly comparing = new Map<Runtime, Promise<void>>();
  private readonly slow = new Set<string>();
  /** Asked for while a comparison ran: each in its folder, next. */
  private readonly next = new Map<string, () => void>();
  private preparing = 0;

  constructor(private readonly deps: GatewayDeps) {}

  /** For a run of yours, before its agent starts. Undefined: the agent keeps all its servers. */
  readonly open: OpenGateway = async (run, calls) => {
    const connections = this.deps.connections();
    const copies = await this.deps.copiesFor(run);
    const looked = await Promise.all(copies.map((copy) => this.look(copy, connections)));
    // What isn't known yet is asked behind the run, and compared for the next one.
    this.preparing++;
    void soon(PREPARE_MS, Promise.all(looked.map((l) => l.later))).then(() => {
      this.preparing--;
      this.compare(run.cwd, copies);
    });
    return this.mount(run, looked, calls);
  };

  /** How an agent's copy of a server is used, as far as it's known now: nothing is asked. */
  standing(copy: McpServer): Standing {
    const { server, accounts } = this.asBeluga(copy);
    return standingOf(copy, accounts, this.known(server), this.verdictOn(copy, server));
  }

  /** Compare what isn't yet, for a screen: these are your copies for this folder. */
  compare(folder: string | undefined, copies: readonly McpServer[]): void {
    for (const runtime of ['claude', 'codex'] as const) this.compareSoon(runtime, folder ?? this.deps.home, copies.filter((c) => c.runtime === runtime).map((copy) => ({ copy, server: this.asBeluga(copy).server, standing: this.standing(copy) })));
  }

  get busy(): boolean {
    return this.comparing.size > 0 || this.preparing > 0;
  }

  private async mount(run: GatewayRun, looked: readonly Looked[], calls: PassedCalls): Promise<MountedGateway | undefined> {
    const served = looked.filter((l) => l.standing.served).map(({ copy, server }) => ({ name: copy.name, server: inRun(server, run) }));
    return served.length ? this.deps.relay.mount(served, calls) : undefined;
  }

  /** Whether it answers now, and what follows. */
  private async look(copy: McpServer, connections: ServerConnections): Promise<Looked> {
    const { server, accounts } = this.asBeluga(copy);
    if (copy.off || copy.reach.kind === 'unsupported' || accounts > 1) return { copy, server, standing: standingOf(copy, accounts, undefined, undefined) };
    const key = sameServer(server);
    const asked = connections.check(server).then((tools): Found => ({ tools }), foundIn);
    const verdict = this.verdictOn(copy, server);
    // Only a server that may be served is worth the wait, and one that was slow is not waited for twice. It goes on without the run, and a later one has it.
    if (this.slow.has(key) || !verdict || verdict.how === 'differs') {
      const later = asked.then((found) => void ('tools' in found && this.slow.delete(key)));
      return { copy, server, later, standing: standingOf(copy, accounts, this.slow.has(key) ? { problem: 'slow' } : undefined, undefined) };
    }
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<Found>((resolve) => (timer = setTimeout(() => resolve({ problem: 'slow' }), this.deps.slowMs ?? SLOW_MS)));
    const found = await Promise.race([asked, late]).finally(() => clearTimeout(timer));
    if ('problem' in found && found.problem === 'slow') {
      this.slow.add(key);
      void asked.then((then) => 'tools' in then && this.slow.delete(key));
    }
    return { copy, server, standing: standingOf(copy, accounts, found, this.verdictOn(copy, server)) };
  }

  private known(server: McpServer): Found | undefined {
    const connections = this.deps.connections();
    if (!connections || server.off) return undefined;
    const problem = connections.problem(server);
    if (problem) return foundIn(problem);
    if (this.slow.has(sameServer(server))) return { problem: 'slow' };
    const tools = connections.listed(server);
    return tools && { tools };
  }

  /** The copy with Beluga's own sign-in on it, when there is one. */
  private asBeluga(copy: McpServer): { readonly server: McpServer; readonly accounts: number } {
    const { reach } = copy;
    const accounts = reach.kind === 'http' || reach.kind === 'sse' ? this.deps.accounts(reach.url) : [];
    const [one] = accounts;
    return { server: one && !hasOwnKey(copy.reach) ? { ...copy, account: { id: one.id, name: one.name } } : copy, accounts: hasOwnKey(copy.reach) ? 0 : accounts.length };
  }

  private verdictKey(copy: McpServer, server: McpServer): string | undefined {
    const tools = this.deps.connections()?.listed(server);
    return tools && JSON.stringify([copy.runtime, copy.name, sameServer(copy), shapeOf(copy, tools)]);
  }

  private verdictOn(copy: McpServer, server: McpServer): Verdict | undefined {
    const key = this.verdictKey(copy, server);
    return key === undefined ? undefined : this.verdicts.get(key)?.verdict;
  }

  /** Ask the agent's own copies in the background. The run that asked goes on with those; the next one is served. */
  private compareSoon(runtime: Runtime, folder: string, looked: readonly Looked[]): void {
    if (!looked.length) return;
    if (this.comparing.has(runtime)) return void this.next.set(JSON.stringify([runtime, folder]), () => this.compareSoon(runtime, folder, looked));
    const now = this.now();
    const due = looked.flatMap(({ copy, server, standing }) => {
      if (!standing.served && standing.why !== 'checking') return [];
      const key = this.verdictKey(copy, server);
      const had = key === undefined ? undefined : this.verdicts.get(key);
      const settled = had && (had.verdict?.how === 'same' || had.verdict?.how === 'differs' || now - had.at < AGAIN_MS);
      return key === undefined || settled ? [] : [{ key, copy, ours: this.deps.connections()!.listed(server)! }];
    });
    if (!due.length) return;
    const work = this.deps
      .ownTools(runtime, folder, due.map((d) => d.copy.name))
      .catch((): Readonly<Record<string, readonly CopiedTool[]>> => ({}))
      .then((theirs) => {
        for (const { key, copy, ours } of due) {
          const own = theirs[copy.name];
          const before = this.verdicts.get(key)?.verdict;
          // It couldn't be asked: what was known stays.
          this.verdicts.set(key, { ...(own ? { verdict: compareTools(copy, ours, own) } : before ? { verdict: before } : {}), at: this.now() });
        }
      })
      .finally(() => {
        this.comparing.delete(runtime);
        const waiting = [...this.next.values()];
        this.next.clear();
        for (const go of waiting) go();
      });
    this.comparing.set(runtime, work);
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }
}

async function soon(ms: number, work: Promise<unknown>): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([work, new Promise((resolve) => (timer = setTimeout(resolve, ms)))]);
  clearTimeout(timer);
}

/** A program runs where its agent would start it, with what the agent would give it. */
function inRun(server: McpServer, run: GatewayRun): McpServer {
  const { reach } = server;
  if (reach.kind !== 'stdio') return server;
  const from = run.runtime === 'claude' ? { ...run.env, CLAUDE_PROJECT_DIR: run.cwd } : run.env;
  const given = Object.fromEntries(Object.entries(from).filter((e): e is [string, string] => e[1] !== undefined));
  const cwd = run.runtime === 'codex' ? (reach.cwd ?? run.cwd) : run.cwd;
  return { ...server, reach: { ...reach, cwd, given } };
}


function foundIn(err: unknown): Found {
  const problem = err instanceof ServerError ? err : new ServerError('failed', err instanceof Error ? err.message : String(err));
  if (problem.problem === 'needs-auth') return { problem: 'needs-auth' };
  return problem.problem === 'timeout' ? { problem: 'slow' } : { problem: 'failed', words: problem.message };
}
