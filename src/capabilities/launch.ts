import path from 'node:path';
import os from 'node:os';
import { belugaHome } from '../core/home.js';
import type { Session } from '../core/session.js';
import type { Store } from '../core/store.js';
import type { OpenGateway } from '../agent/mcp-gateway.js';
import { selfServeCommand } from '../agent/tool-host.js';
import { claudeServers, underYourClaudeRules } from './adapters/claude-servers.js';
import { codexServers } from './adapters/codex-servers.js';
import { type McpLinkOptions, mcpLinks, wayTo } from './adapters/mcp-link.js';
import { ownerSources } from './adapters/owner-sources.js';
import { Relay } from './adapters/relay.js';
import { SIGN_IN_FILE, SignInFile } from './adapters/sign-in-file.js';
import type { CatalogSources } from './catalog.js';
import { DEMO_SERVERS, demoLinks, demoOwnTools } from './demo-connections.js';
import type { McpServer } from './domain/server.js';
import { type GatewayDeps, McpGateway } from './gateway.js';
import { OwnConnections } from './own-connections.js';
import type { OpenLink } from './ports/server-link.js';
import { SignIns } from './sign-ins.js';

/** Beluga's own connections to your MCP servers, held by the daemon. */

interface Running {
  readonly own: OwnConnections;
  readonly gateway: McpGateway;
  readonly close: () => void;
}
const running = new WeakMap<object, Running>();

/** Beluga's own connections to your MCP servers (Settings › Agent › MCP servers through Beluga). */
export function ownConnectionsOf(session: object): OwnConnections {
  const here = running.get(session);
  if (!here) throw new Error('Beluga’s own connections live in the Beluga desktop app (its daemon).');
  return here.own;
}

/** The way to your MCP servers for a run of yours; undefined where no daemon runs it. */
export function mcpGatewayOf(session: object): OpenGateway | undefined {
  return running.get(session)?.gateway.open;
}

interface Host {
  readonly session: Pick<Session, 'backend' | 'env'>;
  readonly store: Store;
  readonly demo: boolean;
}

export function launchCapabilities(host: Host): () => void {
  const here = host.demo ? demoConnections(host) : yourConnections(host);
  running.set(host.session, here);
  return () => {
    here.close();
    running.delete(host.session);
  };
}

function yourConnections(host: Host): Running {
  const signIns = new SignIns(new SignInFile(path.join(belugaHome(), SIGN_IN_FILE)));
  const vars = (folder: string): NodeJS.ProcessEnv => ({ ...process.env, ...host.session.env.envFor({ dir: folder }, { claude: true }) });
  const home = os.homedir();
  const agent = (): Host['session']['backend'] => host.session.backend;
  return start(host, signIns, ownerSources({ agent, vars, home, accounts: (url) => signIns.accounts(url) }), {
    links: { vars, home, fetchFor: (s) => signIns.fetchFor(s), secretsFor: (s) => signIns.secretsFor(s) },
    // With the same rules as in Settings: what they refuse in Claude Code stays with Codex.
    copiesFor: async (run) => {
      const places = { vars: run.vars, home };
      return run.runtime === 'claude' ? claudeServers(run.cwd, places) : underYourClaudeRules(codexServers(run.entries ?? [], run.vars, home), places);
    },
    ownTools: async (runtime, folder, names) => (await agent()?.mcpCopiedTools?.(folder, names, runtime)) ?? {},
  });
}

/** Beside the made-up servers, those a test writes in a home of the demo's own. Never yours. */
function demoConnections(host: Host): Running {
  const home = path.join(belugaHome(), 'demo-agents');
  const signIns = new SignIns(new SignInFile(path.join(home, SIGN_IN_FILE)));
  const servers = async (): Promise<McpServer[]> => [...DEMO_SERVERS, ...claudeServers(undefined, { vars: {}, home, managed: path.join(home, 'managed.json') })];
  return start(host, signIns, { servers, accounts: (url) => signIns.accounts(url) }, {
    links: { vars: () => process.env, home, fetchFor: (s) => signIns.fetchFor(s), secretsFor: (s) => signIns.secretsFor(s) },
    // The demo's agents reach no server.
    copiesFor: async () => [],
    ownTools: async (runtime, _folder, names) => demoOwnTools(runtime, names),
    open: demoLinks,
  });
}

const PREPARE_AFTER_MS = 10_000;

interface Reached {
  readonly links: McpLinkOptions;
  readonly copiesFor: GatewayDeps['copiesFor'];
  readonly ownTools: GatewayDeps['ownTools'];
  readonly open?: (real: OpenLink) => OpenLink;
}

function start(host: Host, signIns: SignIns, sources: CatalogSources, { links, copiesFor, ownTools, open = (real) => real }: Reached): Running {
  const relay = new Relay({ wayTo: (s, lost) => wayTo(s, links, lost), serve: selfServeCommand(), keys: path.join(belugaHome(), 'run-keys'), failed: (s, problem) => own.connections.found(s, problem) });
  const gateway = new McpGateway({ connections: () => own.connections, accounts: sources.accounts, copiesFor, ownTools, relay, home: links.home });
  const own: OwnConnections = new OwnConnections({
    folders: () => host.store.getState().projects.filter((p) => p.root).map((p) => p.root),
    signIns,
    sources,
    open: open(mcpLinks(links)),
    gateway,
  });
  // Not while Beluga itself starts.
  const prepare = setTimeout(() => void own.prepare(), PREPARE_AFTER_MS);
  prepare.unref();
  return {
    own,
    gateway,
    close: () => {
      clearTimeout(prepare);
      own.close();
      relay.kill();
    },
  };
}
