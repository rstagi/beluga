import { StreamableHTTPClientTransport, StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';

/** After the client closes its end, how long its last requests may still take (a card waits 50 s). */
const DRAIN_MS = 70_000;

/**
 * `beluga mcp stdio`: for a client with no OAuth (a local model, a small tool). It only pipes to the
 * listener: the grant, its rules and its audit are the same as for any agent. The token comes from
 * the environment, as the MCP spec says for stdio, and never from the command line.
 */
export async function bridgeStdio(url: string, token: string, clientClosed: Promise<void>): Promise<void> {
  const stdio = new StdioServerTransport();
  const remote = new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { authorization: `Bearer ${token}` } } });
  // Requests still owed an answer: a script that writes its requests and closes stdin still gets them.
  const open = new Set<string | number>();
  let drained: () => void = () => undefined;
  const answered = (id: string | number): void => {
    open.delete(id);
    if (!open.size) drained();
  };
  stdio.onmessage = (msg: JSONRPCMessage) => {
    const request = 'id' in msg && 'method' in msg;
    if (request) open.add(msg.id);
    remote.send(msg).catch((err: unknown) => {
      // A request must still get an answer, or the client waits on it forever.
      if (request) void stdio.send({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: bridgeError(err, url) } }).finally(() => answered(msg.id));
    });
  };
  remote.onmessage = (msg) => {
    void stdio.send(msg);
    if ('id' in msg && msg.id !== undefined && !('method' in msg)) answered(msg.id);
  };
  await remote.start();
  await stdio.start();
  await clientClosed;
  if (open.size) await new Promise<void>((resolve) => {
    drained = resolve;
    setTimeout(resolve, DRAIN_MS).unref();
  });
  await remote.close().catch(() => undefined);
}

/** Why a request got no answer, and what to do: the HTTP status says which. */
export function bridgeError(err: unknown, url: string): string {
  const status = err instanceof StreamableHTTPError ? err.code : undefined;
  if (status === 401) return 'Beluga refused the token (401): it is wrong, revoked or expired, or it was made for another address. Make a new one with beluga mcp token --name <agent>, and set it as BELUGA_MCP_TOKEN.';
  const why = err instanceof Error ? err.message : String(err);
  // The listener's turn-away body: {"error":"paused","message":"…"}.
  const said = /"error":"(\w+)","message":"([^"]+)"/.exec(why);
  if (said && status !== undefined) return `Beluga refused this call (${status} ${said[1]}): ${said[2]}`;
  if (status === undefined && /fetch failed|ECONNREFUSED/i.test(why)) return `Beluga can't be reached at ${url}. Start Beluga (the app, or beluga up), turn external agents on with beluga mcp on, and check BELUGA_MCP_URL.`;
  return `Beluga refused or can't be reached: ${why}`;
}
