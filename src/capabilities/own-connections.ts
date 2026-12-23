import type { ConnectionRow, ConnectionsView } from '../shared/capabilities.js';
import type { McpSignIn } from '../shared/mcp.js';
import { ServerCatalog, type CatalogSources, type Connection } from './catalog.js';
import { type ConnectionTimes, ServerConnections } from './connections.js';
import { type McpServer, webAddress } from './domain/server.js';
import type { McpGateway } from './gateway.js';
import type { OpenLink } from './ports/server-link.js';
import type { SignIns } from './sign-ins.js';

/**
 * Beluga's own connections to your MCP servers, as Settings shows them, and the sign-ins they use.
 */
export interface OwnConnectionsDeps {
  /** Your projects' folders. */
  readonly folders: () => readonly string[];
  readonly signIns: SignIns;
  readonly sources: CatalogSources;
  readonly open: OpenLink;
  readonly times?: Partial<ConnectionTimes>;
  /** How your agents reach your servers through these connections. */
  readonly gateway?: Pick<McpGateway, 'standing' | 'compare' | 'busy'>;
}

interface Running {
  readonly connections: ServerConnections;
  readonly catalog: ServerCatalog;
  /** The servers as last listed: what a row's id stands for. */
  list: readonly Connection[];
}

export class OwnConnections {
  private readonly running: Running;
  private readonly stop: () => void;
  private closed = false;

  constructor(private readonly deps: OwnConnectionsDeps) {
    const connections = new ServerConnections(deps.open, deps.times ? { times: deps.times } : {});
    this.running = { connections, catalog: new ServerCatalog(deps.sources, connections), list: [] };
    this.stop = deps.signIns.onChange((url) => this.again(url));
  }

  /** What your agents' servers are reached through. */
  get connections(): ServerConnections {
    return this.running.connections;
  }

  async view(fresh?: boolean): Promise<ConnectionsView> {
    const { signIns } = this.deps;
    const now = this.running;
    const list = await now.catalog.servers(this.deps.folders(), fresh);
    if (this.closed) return { rows: [], signIns: signIns.count, busy: false };
    now.list = list;
    if (fresh) for (const c of list) if (c.state.error) now.connections.reset(c.server);
    void now.catalog.warm(list.filter((c) => !c.server.off));
    this.compare(list);
    const rows = list.map((c) => this.row({ ...c, state: now.connections.state(c.server) }));
    return { rows, signIns: signIns.count, busy: rows.some((r) => r.status === 'starting' || r.signingIn) || Boolean(this.deps.gateway?.busy) };
  }

  /** Know your servers and compare them before a chat needs them. */
  async prepare(): Promise<void> {
    const now = this.running;
    if (!this.deps.gateway) return;
    const list = await now.catalog.servers(this.deps.folders()).catch(() => []);
    if (this.closed) return;
    now.list = list;
    await now.catalog.warm(list.filter((c) => !c.server.off));
    if (!this.closed) this.compare(list);
  }

  async signIn(id: string, account?: string): Promise<McpSignIn> {
    const found = this.find(id);
    if (!found) return { error: 'That server isn’t in the list any more. Check again.' };
    return this.deps.signIns.start(found.server, account);
  }

  cancelSignIn(id: string): void {
    const url = addressOf(this.find(id));
    if (url) this.deps.signIns.cancel(url);
  }

  rename(account: string, name: string): boolean {
    return this.deps.signIns.rename(account, name);
  }

  remove(account: string): boolean {
    return this.deps.signIns.remove(account);
  }

  removeAll(): void {
    this.deps.signIns.removeAll();
  }

  /** Beluga is going away. */
  close(): void {
    this.closed = true;
    this.stop();
    this.deps.signIns.close();
    this.running.connections.closeAll();
  }

  /** A sign-in there came, went or was refused: what was open with the old one closes. */
  private again(url: string): void {
    for (const c of this.running.list) if (addressOf(c) && webAddress(addressOf(c)!) === url) this.running.connections.reset(c.server);
  }

  /** Each agent's own copies are asked where that agent would start them: a project's in its folder. */
  private compare(list: readonly Connection[]): void {
    const byFolder = new Map<string | undefined, McpServer[]>();
    for (const copy of list.flatMap((c) => c.copies)) byFolder.set(copy.project, [...(byFolder.get(copy.project) ?? []), copy]);
    for (const [folder, copies] of byFolder) this.deps.gateway?.compare(folder, copies);
  }

  private find(id: string): Connection | undefined {
    return this.running.list.find((c) => c.id === id);
  }

  private row(c: Connection): ConnectionRow {
    const { state } = c;
    const url = addressOf(c);
    const signingIn = url !== undefined && this.deps.signIns.isWaiting(url);
    const signInError = url === undefined ? undefined : this.deps.signIns.lastError(url);
    return {
      id: c.id,
      name: c.name,
      sources: c.sources.map(({ runtime, from, where, off }) => ({ runtime, from, ...(where ? { where } : {}), ...(off ? { off } : {}) })),
      ...(c.server.account ? { account: c.server.account } : {}),
      agents: this.deps.gateway ? agentsOf(c, this.deps.gateway) : [],
      status: state.status === 'idle' ? (state.tools ? 'ready' : 'starting') : state.status,
      ...(c.server.denied ? { denied: true as const } : {}),
      ...(state.status === 'failed' && state.error ? { error: state.error } : {}),
      ...(state.tools && state.status !== 'needs-auth' ? { tools: state.tools.length } : {}),
      canSignIn: url !== undefined && !c.server.off && (state.status === 'needs-auth' || Boolean(c.server.account)),
      ...(signingIn ? { signingIn: true as const } : {}),
      ...(signInError ? { signInError } : {}),
    };
  }
}

/** Once for each name an agent has it under: yours everywhere comes again with each project. */
function agentsOf(c: Connection, gateway: Pick<McpGateway, 'standing'>): ConnectionRow['agents'] {
  const on = c.copies.filter((copy, n) => !copy.off && c.copies.findIndex((o) => o.runtime === copy.runtime && o.name === copy.name && o.project === copy.project) === n);
  return on.map((copy) => ({ runtime: copy.runtime, ...(c.server.denied ? { served: false, why: 'off' as const } : gateway.standing(copy)) }));
}

function addressOf(c: Connection | undefined): string | undefined {
  const reach = c?.server.reach;
  return reach?.kind === 'http' || reach?.kind === 'sse' ? reach.url : undefined;
}
